// Runs the actual .mq5 sources, compiled as C++ against a small stand-in for the MQL5 runtime
// (test/ea-shim), against the real service. Skipped when there is no C++ compiler.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { Accounts } from '../server/accounts.ts';
import { createApp } from '../server/app.ts';
import { Bridge } from '../server/bridge.ts';
import { Mailbox } from '../server/mailbox.ts';
import { createRequest, type Request } from '../src/api.ts';
import type { Copy, CopySettings } from '../shared/accounts.ts';
import type { BarsReply, BookReply, DealsReply, Status, SymbolsReply, TicksReply } from '../shared/protocol.ts';

const shim = new URL('./ea-shim/', import.meta.url).pathname;
const compiler = spawnSync('c++', ['--version']).status === 0;

interface Pos { id: number; symbol: string; side: string; volume: number; sl: number; tp: number }
interface State { note: string; orders: number; positions: Pos[] }

class Terminal {
  private child: ChildProcess;
  private waiting: ((line: string) => void)[] = [];
  log = '';
  constructor(ea: string, url: string, env: Record<string, string | number> = {}) {
    this.child = spawn(`${shim}build/${ea}`, { env: { InpAddress: url, ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)])) }, stdio: ['pipe', 'pipe', 'pipe'] });
    createInterface({ input: this.child.stdout! }).on('line', (l) => this.waiting.shift()?.(l));
    this.child.stderr!.on('data', (d) => { this.log += d; });
    this.child.on('exit', (code, signal) => {
      if (signal !== 'SIGKILL') this.log += `\n${ea} exited: ${code ?? signal}`;
      for (const w of this.waiting.splice(0)) w('{"note":"exited","orders":-1,"positions":[]}');
    });
  }
  send(command: string) { this.child.stdin!.write(command + '\n'); }
  state(): Promise<State> {
    return new Promise((resolve) => { this.waiting.push((l) => resolve(JSON.parse(l))); this.send('state'); });
  }
  async until(check: (s: State) => boolean, what: string, ms = 5000): Promise<State> {
    const end = Date.now() + ms;
    for (;;) {
      const s = await this.state();
      if (check(s)) return s;
      if (Date.now() > end) assert.fail(`Timed out: ${what}\n${JSON.stringify(s)}\n${this.log}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  kill() { this.child.kill('SIGKILL'); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Expert Advisor sources', { skip: !compiler && 'no C++ compiler', concurrency: 6 }, () => {
  before(() => { execFileSync(`${shim}build.sh`); });

  async function service(): Promise<{ url: string; request: Request; end: () => Promise<void>; server: Server }> {
    const server = createApp();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { url, server, request: createRequest(url), end: async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); } };
  }

  test('PulseBridge serves any symbol and timeframe from one chart', async () => {
    const s = await service();
    const ea = new Terminal('PulseBridge', s.url, { SUFFIX: '.a' });
    try {
      await ea.until((x) => x.note.startsWith('connected'), 'connect');
      const status = await s.request<Status>('status', 'live', {});
      assert.equal(status.broker!.server, 'FundingPips2-SIM');
      assert.equal(status.offset, 7200);
      const { symbols } = await s.request<SymbolsReply>('symbols', 'live', {});
      assert.deepEqual(symbols.map((x) => x.name), ['EURUSD.a', 'USDJPY', 'XAUUSD', 'NDX100', 'AAPL']); // everything but the custom symbol
      assert.deepEqual([symbols[2]!.contract, symbols[3]!.lotStep], [100, 0.1]);
      assert.equal(symbols[0]!.description, 'Euro vs US Dollar'); // a tab in the description does no harm
      for (const [symbol, tf, digits] of [['EURUSD.a', 'M15', 5], ['USDJPY', 'H4', 3], ['XAUUSD', 'D1', 2]] as const) {
        const r = await s.request<BarsReply>('bars', 'live', { symbol, tf, count: 500, opens: 1 });
        assert.equal(r.bars.length, 500);
        assert.equal(r.digits, digits);
        assert.equal(r.tick!.symbol, symbol);
        assert.ok(r.opens.W1 && r.opens.MN1);
        const last = r.bars.at(-1)!;
        const live = await s.request<BarsReply>('bars', 'live', { symbol, tf, since: last[0] });
        assert.equal(live.bars[0]![0], last[0]);
        assert.ok(live.bars.length <= 2);
        const older = await s.request<BarsReply>('bars', 'live', { symbol, tf, before: r.bars[0]![0] - 1, count: 500 });
        assert.equal(older.bars.length, 500);
        assert.ok(older.bars.at(-1)![0] < r.bars[0]![0]);
        const end = await s.request<BarsReply>('bars', 'live', { symbol, tf, before: 1000, count: 500 });
        assert.equal(end.bars.length, 0); // past the oldest candle is an empty page, not an error
      }
      await assert.rejects(s.request('bars', 'live', { symbol: 'NOPE', tf: 'M1' }), /does not provide NOPE/);
      for (const tf of ['M2', 'M10', 'H3', 'H12']) assert.equal((await s.request<BarsReply>('bars', 'live', { symbol: 'USDJPY', tf, count: 5 })).bars.length, 5, tf);
    } finally { ea.kill(); await s.end(); }
  });

  test('PulseBridge works through files, with no address, and survives a restart of the app', async () => {
    const files = mkdtempSync(join(tmpdir(), 'pulse-mt5-')), folder = join(files, 'PulseCharts');
    mkdirSync(folder);
    const ea = new Terminal('PulseBridge', '', { MT5_FILES: files });
    let box: Mailbox | null = null;
    try {
      await ea.until((x) => x.note === 'waiting for Pulse Charts. Open the app.', 'says that the app is closed');
      for (let round = 0; round < 2; round++) {
        const bridge = new Bridge();
        box = new Mailbox((body, closed) => bridge.poll(body, closed), () => [folder]);
        await ea.until((x) => x.note.startsWith('connected') && bridge.status().bridge === 'connected', `connect ${round}`, 10_000);
        const page = { symbol: 'EURUSD', tf: 'M15', mode: 'last', time: 0, count: 500, opens: true, tick: true } as const;
        assert.equal((await bridge.bars(page)).bars.length, 500);
        const times: number[] = [];
        for (let i = 0; i < 40; i++) {
          const at = performance.now();
          assert.equal((await bridge.bars({ ...page, count: 2 })).tick!.symbol, 'EURUSD');
          times.push(performance.now() - at);
        }
        times.sort((a, b) => a - b);
        assert.ok(times[20]! < 100, `an update took ${times[20]} ms`);
        box.close();
        box = null;
      }
      await ea.until((x) => x.note.startsWith('waiting'), 'notices that the app closed', 8000);
      await sleep(50);
      assert.ok(readdirSync(folder).length <= 1, 'leaves nothing behind');
    } finally { box?.close(); ea.kill(); rmSync(files, { recursive: true, force: true }); }
  });

  test('signed out, PulseBridge reads what is stored and never waits for the broker', async () => {
    const s = await service();
    const ea = new Terminal('PulseBridge', s.url);
    try {
      await ea.until((x) => x.note.startsWith('connected'), 'connect');
      const page = { symbol: 'EURUSD', tf: 'M15', count: 500, opens: 1 }, newest = Math.floor((Date.now() / 1000 + 7200) / 900) * 900;
      ea.send('online 0');
      ea.send('stored EURUSD 259200 700'); // the last 700 candles until three days ago
      await ea.state();
      const at = performance.now();
      const last = await s.request<BarsReply>('bars', 'live', page), end = last.bars.at(-1)![0], start = last.bars[0]![0];
      assert.equal(last.status.broker!.connected, false);
      assert.equal(last.bars.length, 500);
      assert.ok(end <= newest - 259_200);
      assert.deepEqual((await s.request<BarsReply>('bars', 'live', { ...page, since: end })).bars.map((b) => b[0]), [end]);
      assert.equal((await s.request<BarsReply>('bars', 'live', { ...page, since: end - 9 * 900 })).bars.length, 10);
      assert.equal((await s.request<BarsReply>('bars', 'live', { ...page, since: newest })).bars.length, 0); // newer than anything stored
      assert.equal((await s.request<BarsReply>('bars', 'live', { ...page, before: newest })).bars.at(-1)![0], end);
      const older = await s.request<BarsReply>('bars', 'live', { ...page, before: start - 1 });
      assert.deepEqual([older.bars.length, older.synced], [200, false]);
      await assert.rejects(s.request('bars', 'live', { ...page, before: older.bars[0]![0] - 1 }), /not signed in/);
      await assert.rejects(s.request('ticks', 'live', { symbol: 'EURUSD', from: 1, until: 2 }), /not signed in/);
      assert.ok(performance.now() - at < 2000, 'nothing waited');
      await assert.rejects(s.request('bars', 'live', { ...page, symbol: 'USDJPY' }), /not signed in/); // finding that out takes a while
      const again = performance.now();
      await assert.rejects(s.request('bars', 'live', { ...page, symbol: 'USDJPY' }), /not signed in/);
      assert.ok(performance.now() - again < 1000, 'asked only once');

      // Signed in again: the gap comes with the next update, however long it is.
      ea.send('stored EURUSD 0 1200'); ea.send('online 1');
      await ea.state();
      const gap = (await s.request<BarsReply>('bars', 'live', { ...page, since: end })).bars;
      assert.equal(gap[0]![0], end);
      assert.ok(gap.length >= 289 && gap.length <= 290);
      assert.ok(gap.every((b, i) => !i || b[0] - gap[i - 1]![0] === 900));
    } finally { ea.kill(); await s.end(); }
  });

  test('PulseBridge sends depth, ticks and past deals', async () => {
    const s = await service();
    const ea = new Terminal('PulseBridge', s.url);
    try {
      await ea.until((x) => x.note.startsWith('connected'), 'connect');
      const book = await s.request<BookReply>('book', 'live', { symbol: 'EURUSD' });
      assert.deepEqual(book.levels.map((l) => [l.side, l.price, l.volume]), [['sell', 1.08441, 7], ['sell', 1.0844, 2.5], ['buy', 1.0843, 4], ['buy', 1.08429, 9]]);
      assert.deepEqual((await s.request<BookReply>('book', 'live', { symbol: 'XAUUSD' })).levels, []); // no depth is not an error
      const now = book.status.serverTime!, from = (now - 60) * 1000;
      const { ticks, complete } = await s.request<TicksReply>('ticks', 'live', { symbol: 'EURUSD', from, until: from + 30_000 });
      assert.equal(complete, true);
      assert.equal(ticks.length, 30);
      assert.equal(ticks[0]![0], from);
      ea.send('open 501 BUY EURUSD 1.0 1.0844 0 0');
      ea.send('close 501');
      await ea.state();
      const past = await s.request<DealsReply>('deals', 'live', {});
      assert.deepEqual(past.account, { login: '111', currency: 'USD', balance: 100000, equity: 100000 });
      assert.deepEqual(past.deals.map((d) => [d.position, d.entry, d.commission, d.comment]), [['501', 0, -2.5, 'a note'], ['501', 1, -2.5, 'a note']]);
    } finally { ea.kill(); await s.end(); }
  });

  /** A leading account with 100,000 and one with 50,000 that copies it, each in its own terminal. */
  async function pair(lead: Record<string, string | number> = {}, follower: Record<string, string | number> = {}, copy: Partial<Copy> = {}, settings: Partial<CopySettings> = {}) {
    const home = mkdtempSync(join(tmpdir(), 'pulse-copier-')), folders = ['a', 'b'].map((n) => join(home, n, 'PulseCharts'));
    for (const f of folders) mkdirSync(f, { recursive: true });
    const accounts = new Accounts({ folder: home }), box = new Mailbox((body, closed) => accounts.report(body, closed), () => folders);
    accounts.put([{ login: '111' }, { login: '222' }]);
    accounts.set({ lead: '111', maxAge: 3, ...settings });
    accounts.put([{ login: '222', copy: { mode: 'live', maxLots: 5, ...copy } }]);
    const a = new Terminal('PulseCopier', '', { MT5_FILES: join(home, 'a'), LOGIN: 111, BALANCE: 100000, ...lead });
    const b = new Terminal('PulseCopier', '', { MT5_FILES: join(home, 'b'), LOGIN: 222, BALANCE: 50000, ...follower });
    const row = (login: string) => accounts.status().accounts.find((x) => x.login === login)!;
    return { accounts, row, a, b, end: async () => { a.kill(); b.kill(); box.close(); await sleep(20); rmSync(home, { recursive: true, force: true }); } };
  }

  test('copies open, stops, partial close and close in proportion', async () => {
    const { row, a, b, end } = await pair();
    try {
      await b.until((x) => x.note.startsWith('LIVE'), 'live');
      a.send('open 501 BUY EURUSD 1.0 1.0844 1.0800 1.0900');
      let st = await b.until((x) => x.positions.length === 1, 'copy');
      assert.deepEqual({ ...st.positions[0], id: 0 }, { id: 0, symbol: 'EURUSD', side: 'BUY', volume: 0.5, sl: 1.08, tp: 1.09 });
      a.send('stops 501 1.0820 0');
      await b.until((x) => x.positions[0]!.sl === 1.082 && x.positions[0]!.tp === 0, 'new stops');
      a.send('close 501 0.4');
      await b.until((x) => x.positions[0]!.volume === 0.3, 'partial close');
      a.send('open 502 SELL XAUUSD 0.5 2650.10 0 0');
      await b.until((x) => x.positions.length === 2, 'second copy');
      a.send('close 501');
      st = await b.until((x) => x.positions.length === 1, 'close');
      assert.equal(st.positions[0]!.symbol, 'XAUUSD');
      await sleep(600);
      assert.equal((await b.state()).orders, 5, 'open, stops, partial, open, close and nothing else');
      const [lead, follower] = [row('111').live!, row('222').live!];
      assert.deepEqual([lead.balance, lead.positions, lead.copies, lead.hedging, lead.trade], [100000, 1, 0, true, [true, true, true]]);
      assert.deepEqual([follower.balance, follower.positions, follower.copies, follower.note], [50000, 1, 1, 'LIVE, copying from 111']);
      assert.equal(row('222').server, 'FundingPips2-SIM');
    } finally { await end(); }
  });

  test('"test" places no orders, "off" does not even look, and a new leading account ends "live"', async () => {
    const { accounts, row, a, b, end } = await pair({}, {}, { mode: 'test' });
    try {
      await b.until((x) => x.note.startsWith('test, watching 111'), 'test');
      a.send('open 501 BUY EURUSD 1.0 1.0844 0 0');
      await sleep(900);
      assert.match(b.log, /TEST, would open 0\.50 lots, BUY EURUSD/);
      accounts.put([{ login: '222', copy: { mode: 'off' } as Copy }]);
      await b.until((x) => x.note === 'connected, not copying', 'off');
      accounts.put([{ login: '222', copy: { mode: 'live' } as Copy }]);
      await b.until((x) => x.note.startsWith('LIVE'), 'live');
      await sleep(500);
      assert.equal((await b.state()).orders, 0, 'a trade that was only tested is not opened later');
      accounts.set({ lead: '222' });
      assert.deepEqual([row('111').copy.mode, row('222').copy.mode], ['off', 'off']);
      await b.until((x) => x.note === 'this account leads', 'leads');
      assert.equal((await b.state()).orders + (await a.state()).orders, 0);
    } finally { await end(); }
  });

  test('says why a live account cannot trade, and stops at its daily loss', async () => {
    const { a, b, end } = await pair({}, {}, { dailyStop: 2 });
    try {
      b.send('trading 0');
      await b.until((x) => /Algo Trading is off/.test(x.note), 'algo trading');
      b.send('trading 1');
      b.send('equity 48900'); // 2.2% below the start of the day
      await b.until((x) => /^no new copies: today's loss is 2\.2%, your limit is 2%/.test(x.note), 'daily loss');
      a.send('open 501 BUY EURUSD 1.0 1.0844 0 0');
      await sleep(700);
      assert.equal((await b.state()).orders, 0);
      b.send('equity 49500');
      a.send('open 502 BUY EURUSD 1.0 1.0844 0 0');
      await b.until((x) => x.positions.length >= 1, 'copies again');
    } finally { await end(); }
  });

  test('copies between brokers and finds suffixed symbols', async () => {
    const other = { SERVER: 'ICMarkets-Live', COMPANY: 'IC Markets' };
    await Promise.all(([[{ ...other, SUFFIX: '.a' }, {}], [{}, { ...other, SUFFIX: '.pro' }]] as const).map(async ([lead, follower]) => {
      const { a, b, end } = await pair(lead, follower);
      try {
        await b.until((x) => x.note.startsWith('LIVE'), 'live');
        a.send(`open 501 SELL EURUSD${'SUFFIX' in lead ? lead.SUFFIX : ''} 1.0 1.0843 0 0`);
        const st = await b.until((x) => x.positions.length === 1, 'copy');
        assert.equal(st.positions[0]!.symbol, 'SUFFIX' in follower ? 'EURUSD.pro' : 'EURUSD');
      } finally { await end(); }
    }));
  });

  test('ignores trades that were already open, opened offline, or moved too far', async () => {
    const { a, b, end } = await pair();
    try {
      a.send('open 400 BUY EURUSD 1.0 1.0844 0 0'); // before the Lead EA's first pass
      await b.until((x) => x.note.startsWith('LIVE'), 'live');
      a.send('open 401 BUY EURUSD 1.0 1.0844 0 0 600'); // ten minutes old when it first shows up
      a.send('open 402 BUY EURUSD 1.0 1.0700 0 0'); // the market is far from its entry
      await sleep(1500);
      // 400 can race the first pass. If it was seen as new, one copy is correct behaviour.
      const st = await b.state();
      assert.ok(st.positions.length <= 1, JSON.stringify(st));
      assert.match(b.log, /skipped BUY EURUSD, Lead position 401/);
    } finally { await end(); }
  });

  test('a silent or empty Lead never closes copies', async () => {
    const { a, b, end } = await pair();
    try {
      await b.until((x) => x.note.startsWith('LIVE'), 'live');
      a.send('open 501 BUY EURUSD 1.0 1.0844 1.08 0');
      await b.until((x) => x.positions.length === 1, 'copy');
      a.send('vanish'); // positions disappear without a closing deal, as during a resync
      await sleep(900);
      assert.equal((await b.state()).positions.length, 1);
      a.kill();
      await b.until((x) => /stopped reporting/.test(x.note), 'stale', 6000);
      assert.equal((await b.state()).positions.length, 1);
    } finally { await end(); }
  });

  test('no duplicates: local close, refused order, requote, restart', async () => {
    const { a, b, end } = await pair();
    try {
      b.send('own 77 499 BUY EURUSD 0.5'); // a copy from before a restart
      await b.until((x) => x.note.startsWith('LIVE'), 'live');
      a.send('open 499 BUY EURUSD 1.0 1.0844 0 0');
      a.send('open 501 BUY EURUSD 1.0 1.0844 0 0');
      const st = await b.until((x) => x.positions.length === 2, 'one new copy');
      b.send(`close ${st.positions.find((p) => p.id !== 77)!.id}`); // its own stop loss was hit
      await sleep(700);
      assert.equal((await b.state()).positions.length, 1);
      b.send('reject 10006');
      a.send('open 502 BUY EURUSD 1.0 1.0844 0 0');
      await sleep(700);
      assert.equal((await b.state()).positions.length, 1, 'a rejected order is not repeated');
      b.send('reject 10004');
      a.send('open 503 BUY EURUSD 1.0 1.0844 0 0');
      await b.until((x) => x.positions.length === 2, 'a requote is tried again');
      await sleep(500);
      assert.equal((await b.state()).positions.length, 2);
    } finally { await end(); }
  });

  test('lot limits, smallest lot, and symbol pairs', async () => {
    const { a, b, end } = await pair({}, {}, { maxLots: 0.8 }, { symbols: 'GER40=NOPE; NDX100 = XAUUSD' });
    try {
      await b.until((x) => x.note.startsWith('LIVE'), 'live');
      a.send('open 501 BUY EURUSD 10 1.0844 0 0');
      await b.until((x) => x.positions[0]?.volume === 0.8, 'capped');
      a.send('open 502 BUY EURUSD 0.01 1.0844 0 0');
      await sleep(600);
      assert.match(b.log, /smaller than the smallest lot/);
      assert.equal((await b.state()).positions.length, 1);
      a.send('price NDX100 2650.1 2650.3');
      a.send('open 503 BUY NDX100 10 2650.3 0 0');
      const st = await b.until((x) => x.positions.length === 2, 'mapped');
      assert.equal(st.positions[1]!.symbol, 'XAUUSD');
      assert.equal(st.positions[1]!.volume, 0.05); // 10 lots of 1 unit at half the balance = 0.05 lots of 100
    } finally { await end(); }
  });
});
