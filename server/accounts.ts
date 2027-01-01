// The accounts that PulseCopier.mq5 reports from their MT5 terminals, and the copier between them. This side keeps the
// settings and passes the leading account's positions on. The decisions about a single trade are made in the EA.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { COPY, SETTINGS, type Account, type AccountsReply, type CopySettings, type Live, type Terminal } from '../shared/accounts.ts';

const PROTOCOL = '2';
const LOGIN = /^\d{1,20}$/;

interface Report extends Live { session: string; at: number; day: number; /** Version of the leading positions this account has seen. */ seen: number; rows: string; rowsAt: number }
interface Saved { accounts: Account[]; settings: CopySettings; /** Equity at the start of a broker day, for accounts that were running then. */ days: Record<string, { day: number; equity: number }> }

export class AccountError extends Error {}
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\t\r\n]/g, ' ').trim().slice(0, max);
const within = (v: unknown, min: number, max: number, name: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new AccountError(`${name} must be between ${min} and ${max}.`);
  return n;
};

export class Accounts {
  private readonly file: string;
  private readonly holdMs: number;
  private readonly lostMs: number;
  private saved: Saved = { accounts: [], settings: { ...SETTINGS }, days: {} };
  private readonly reports = new Map<string, Report>();
  private readonly waiting = new Set<() => void>();
  /** Counts up whenever the leading positions or the settings change. */
  private version = 1;

  constructor({ folder = process.env.PULSE_HOME ?? join(homedir(), '.pulse-charts'), holdMs = 400, lostMs = 4000 } = {}) {
    this.file = join(folder, 'accounts.json');
    this.holdMs = holdMs;
    this.lostMs = lostMs;
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Saved>;
      this.saved = { accounts: (s.accounts ?? []).filter((a) => LOGIN.test(a.login)).map((a) => ({ ...a, copy: { ...COPY, ...a.copy } })), settings: { ...SETTINGS, ...s.settings }, days: s.days ?? {} };
    } catch { /* nothing saved yet */ }
  }
  private save(): void {
    const folder = join(this.file, '..');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(`${this.file}.new`, JSON.stringify(this.saved, null, 1), { mode: 0o600 });
    chmodSync(`${this.file}.new`, 0o600);
    renameSync(`${this.file}.new`, this.file);
  }
  private wake(): void {
    this.version++;
    for (const go of [...this.waiting]) go();
  }
  private find = (login: string) => this.saved.accounts.find((a) => a.login === login);

  /** One report from PulseCopier. The answer says what the account should do. See README.md, "Copier protocol". */
  async report(body: string, closed?: AbortSignal): Promise<string> {
    const lines = body.replace(/\0+$/, '').trimEnd().split('\n');
    const [magic, protocol, session = '', login = '', server = '', company = '', connected, balance, equity, currency = '', trade = '', hedging, clock, today, ea = '', copies, note = ''] = (lines[0] ?? '').split('\t');
    if (magic !== 'ACCOUNT' || !LOGIN.test(login)) return 'ERROR\tNot a Pulse Copier request\n';
    if (protocol !== PROTOCOL) return 'ERROR\tUpdate PulseCopier.mq5\n';
    const old = this.reports.get(login), now = Date.now();
    if (old && old.session !== session && now - old.at < this.lostMs) return 'WAIT\n';

    let account = this.find(login), dirty = false;
    if (!account) {
      account = { login, name: '', size: 0, phase: '', program: '', server: text(server, 80), copy: { ...COPY } };
      this.saved.accounts.push(account);
      dirty = true;
    }
    if (connected === '1' && account.server !== server) { account.server = text(server, 80); dirty = true; }
    const online = connected === '1', day = Math.floor(Number(clock) / 86_400), worth = Number(equity) || 0;
    // The equity at midnight is only known when this account was watched through midnight.
    if (online && old && old.day === day - 1 && now - old.at < 60_000) { this.saved.days[login] = { day, equity: worth }; dirty = true; }
    const midnight = this.saved.days[login], opening = (Number(balance) || 0) - (Number(today) || 0);
    const rows = online ? lines.slice(1).join('\n') : old?.rows ?? '';
    const me: Report = {
      session, at: now, day: online ? day : old?.day ?? 0, seen: old?.seen ?? 0, rows, rowsAt: online ? now : old?.rowsAt ?? 0,
      server, company, connected: online, balance: Number(balance) || 0, equity: worth, currency, trade: [trade[0] === '1', trade[1] === '1', trade[2] === '1'], hedging: hedging === '1',
      positions: lines.filter((l) => l.startsWith('P\t')).length, copies: Number(copies) || 0, note, ea, dayStart: Math.max(opening, midnight?.day === day ? midnight.equity : 0),
    };
    this.reports.set(login, me);
    if (dirty) this.save();

    // The age at the end of a row grows all the time and is no news.
    const core = (r: string) => r.split('\n').map((l) => (l.startsWith('P\t') ? l.slice(0, l.lastIndexOf('\t')) : l)).join('\n');
    if (login === this.saved.settings.lead) {
      if (!old || core(old.rows) !== core(rows)) this.wake();
      return 'OK\tlead\n';
    }
    if (!this.follows(account)) return 'OK\tnone\n';
    // Answer at once if something changed while this account was busy, otherwise wait a moment for news.
    if (this.version === me.seen) await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); this.waiting.delete(done); closed?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, this.holdMs);
      this.waiting.add(done);
      closed?.addEventListener('abort', done);
    });
    me.at = Date.now();
    me.seen = this.version;
    return this.follows(account) ? this.order(account, me) : 'OK\tnone\n';
  }
  private follows = (a: Account) => a.copy.mode !== 'off' && this.saved.settings.lead !== '' && this.saved.settings.lead !== a.login && this.saved.accounts.includes(a);
  private order(a: Account, me: Report): string {
    const { lead, maxGap, maxAge, symbols } = this.saved.settings, { copy } = a, from = this.reports.get(lead);
    const loss = me.dayStart ? (1 - me.equity / me.dayStart) * 100 : 0;
    const pause = copy.dailyStop > 0 && loss >= copy.dailyStop ? `today's loss is ${loss.toFixed(1)}%, your limit is ${copy.dailyStop}%` : '';
    const head = ['OK', 'follow', copy.mode === 'live' ? 1 : 0, copy.sizing, copy.multiplier, copy.maxLots, maxGap, maxAge, lead, pause, symbols].join('\t');
    return `${head}\n${from?.rowsAt ? `LEAD\t${Date.now() - from.rowsAt}\t${from.balance}\t${from.equity}\n${from.rows}` : 'NONE'}\n`;
  }

  status(terminal: (login: string) => Terminal = () => 'none'): Pick<AccountsReply, 'accounts' | 'settings'> {
    const now = Date.now();
    return {
      settings: this.saved.settings,
      accounts: this.saved.accounts.map((a) => {
        const r = this.reports.get(a.login);
        if (!r || now - r.at > this.lostMs) return { ...a, live: null, terminal: terminal(a.login) };
        const { session: _s, at: _a, day: _d, seen: _n, rows: _r, rowsAt: _t, ...live } = r;
        return { ...a, live, terminal: 'running' as const };
      }),
    };
  }

  /** Adds accounts or changes the fields that are given. */
  put(list: unknown): void {
    if (!Array.isArray(list) || !list.length || list.length > 100) throw new AccountError('Nothing to save.');
    const next = structuredClone(this.saved.accounts);
    for (const v of list as Partial<Account>[]) {
      const login = text(v?.login, 20).replace(/^#/, '');
      if (!LOGIN.test(login)) throw new AccountError('An account number has digits only.');
      let a = next.find((x) => x.login === login);
      if (!a) next.push((a = { login, name: '', size: 0, phase: '', program: '', server: '', copy: { ...COPY } }));
      if (v.name !== undefined) a.name = text(v.name, 40);
      if (v.size !== undefined) a.size = within(v.size || 0, 0, 1e9, 'The account size');
      if (v.phase !== undefined) a.phase = text(v.phase, 20);
      if (v.program !== undefined) a.program = text(v.program, 20);
      if (v.server !== undefined) a.server = text(v.server, 80);
      if (v.copy) {
        const c = { ...a.copy, ...v.copy };
        if (!['off', 'test', 'live'].includes(c.mode) || !['balance', 'equity', 'lead'].includes(c.sizing)) throw new AccountError('Unknown copy setting.');
        a.copy = { mode: c.mode, sizing: c.sizing, multiplier: within(c.multiplier, 0.01, 100, 'The multiplier'), maxLots: within(c.maxLots, 0.01, 1000, 'The largest lot size'), dailyStop: within(c.dailyStop, 0, 100, 'The daily loss limit') };
      }
    }
    this.saved.accounts = next;
    this.save();
    this.wake();
  }
  remove(login: string): void {
    this.saved.accounts = this.saved.accounts.filter((a) => a.login !== login);
    if (this.saved.settings.lead === login) this.lead('');
    delete this.saved.days[login];
    this.reports.delete(login);
    this.save();
    this.wake();
  }
  /** A new leading account puts every follower back to "test", because nobody has looked at its trades yet. */
  private lead(login: string): void {
    this.saved.settings.lead = login;
    for (const a of this.saved.accounts) if (a.copy.mode === 'live') a.copy.mode = a.login === login ? 'off' : 'test';
  }
  set(v: Partial<CopySettings>): void {
    const s = this.saved.settings, maxGap = v.maxGap === undefined ? s.maxGap : within(v.maxGap, 0.001, 5, 'The price gap'), maxAge = v.maxAge === undefined ? s.maxAge : Math.round(within(v.maxAge, 1, 600, 'The age'));
    const symbols = v.symbols === undefined ? s.symbols : text(v.symbols, 2000);
    if (v.lead !== undefined && v.lead !== s.lead) {
      if (v.lead && !this.find(v.lead)) throw new AccountError('That account is not in the list.');
      this.lead(v.lead);
    }
    Object.assign(s, { maxGap, maxAge, symbols });
    this.save();
    this.wake();
  }
}
