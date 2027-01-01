// The MT5 side of the service. The Expert Advisor polls; this class hands it jobs and collects results.
//
// Request body and reply are lines of tab-separated fields, because MQL5 has no JSON parser.
// The format is documented in README.md under "Bridge protocol".
import { isTimeframe, type Bar, type BookLevel, type Deal, type DealsReply, type PeriodOpen, type RawTick, type Status, type SymbolInfo, type Tick, type Timeframe } from '../shared/protocol.ts';

export const PROTOCOL_VERSION = '1';

export interface BarsQuery {
  symbol: string;
  tf: Timeframe;
  /** last: newest bars. before: bars that opened at or before `time`. since: bars from `time` onward. */
  mode: 'last' | 'before' | 'since';
  time: number;
  count: number;
  opens: boolean;
  tick: boolean;
}
export interface BarsResult {
  digits: number;
  synced: boolean;
  bars: Bar[];
  tick: Tick | null;
  opens: { W1?: PeriodOpen; MN1?: PeriodOpen };
}
/** What the web API needs from a data source. The live bridge and the demo both implement it. */
export interface MarketData {
  status(): Status;
  symbols(signal?: AbortSignal): Promise<SymbolInfo[]>;
  bars(query: BarsQuery, signal?: AbortSignal): Promise<BarsResult>;
  quotes(symbols: string[], signal?: AbortSignal): Promise<Tick[]>;
  book(symbol: string, signal?: AbortSignal): Promise<{ levels: BookLevel[]; tick: Tick | null }>;
  /** Ticks from one moment up to another, in milliseconds of the broker clock. */
  ticks(symbol: string, from: number, until: number, signal?: AbortSignal): Promise<{ ticks: RawTick[]; complete: boolean }>;
  /** Past deals, times in seconds of the broker clock. */
  deals(from: number, until: number, signal?: AbortSignal): Promise<Pick<DealsReply, 'account' | 'deals'>>;
}

export class BridgeError extends Error {
  readonly kind: 'offline' | 'timeout' | 'mt5' | 'old-ea';
  constructor(kind: BridgeError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

interface Block {
  rows: string[][];
}
interface Job {
  id: number;
  command: string;
  urgent: boolean;
  /** Fresh history, which can take MT5 many seconds. Updates and quotes never should. */
  slow: boolean;
  tries: number;
  sent: boolean;
  waiters: number;
  timer: NodeJS.Timeout;
  promise: Promise<Block>;
  resolve(block: Block): void;
  reject(error: Error): void;
}

const num = (v: string | undefined) => {
  const n = Number(v);
  if (v === undefined || v === '' || !Number.isFinite(n)) throw new Error(`bad number: ${v}`);
  return n;
};

export class Bridge implements MarketData {
  private jobs = new Map<string, Job>();
  private nextId = 1;
  private session: string | null = null;
  private lastSeen = 0;
  private lastSent = 0;
  private historyLimit = 2;
  private sentHistory = false;
  private release: (() => void) | null = null;
  private broker: Status['broker'] = null;
  private ea = '';
  private clock: { server: number; at: number } | null = null;
  private readonly holdMs: number;
  private readonly lostMs: number;
  private readonly jobMs: number;

  constructor({ holdMs = 900, lostMs = 4000, jobMs = 50_000 } = {}) {
    this.holdMs = holdMs;
    this.lostMs = lostMs;
    this.jobMs = jobMs;
  }

  status(): Status {
    const now = Date.now();
    let bridge: Status['bridge'] = 'lost';
    if (!this.session) bridge = 'waiting';
    else if (this.release || now - this.lastSeen < this.lostMs) bridge = 'connected';
    // CopyRates can block the EA while MT5 downloads history. That is slow, not disconnected.
    else if (this.isLoading() && now - this.lastSent < this.jobMs) bridge = 'busy';
    const serverTime = this.clock ? this.clock.server + (now - this.clock.at) / 1000 : null;
    return {
      source: 'live',
      bridge,
      broker: this.broker,
      serverTime: serverTime === null ? null : Math.floor(serverTime),
      offset: serverTime === null ? null : Math.round((serverTime - now / 1000) / 900) * 900,
      ea: this.ea,
    };
  }

  async symbols(signal?: AbortSignal): Promise<SymbolInfo[]> {
    const { rows } = await this.run('SYMBOLS', { slow: true }, signal);
    return rows.filter((r) => r[0] === 'S').map((r) => ({
      name: r[1] ?? '', base: r[2] ?? '', profit: r[3] ?? '',
      calcMode: num(r[4]), tradeMode: num(r[5]), digits: num(r[6]),
      description: r[7] ?? '', path: r[8] ?? '', contract: num(r[9] ?? '0'), lotStep: num(r[10] ?? '0.01'),
    }));
  }

  async bars(q: BarsQuery, signal?: AbortSignal): Promise<BarsResult> {
    const command = ['BARS', q.symbol, q.tf, q.mode, q.time, q.count, q.tick ? 1 : 0, q.opens ? 1 : 0].join('\t');
    const { rows } = await this.run(command, { urgent: true, slow: q.mode !== 'since' }, signal);
    const result: BarsResult = { digits: 5, synced: true, bars: [], tick: null, opens: {} };
    for (const r of rows) {
      if (r[0] === 'I') {
        result.digits = num(r[1]);
        result.synced = r[2] === '1';
      } else if (r[0] === 'B') {
        const bar: Bar = [num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5]), num(r[6])];
        const last = result.bars.at(-1);
        if (last && bar[0] <= last[0]) throw new BridgeError('mt5', 'MT5 returned candles out of order.');
        result.bars.push(bar);
      } else if (r[0] === 'T') result.tick = parseTick(r);
      else if (r[0] === 'O' && isTimeframe(r[1])) result.opens[r[1] as 'W1' | 'MN1'] = { time: num(r[2]), open: num(r[3]) };
    }
    return result;
  }

  async quotes(symbols: string[], signal?: AbortSignal): Promise<Tick[]> {
    const { rows } = await this.run(['QUOTES', ...symbols].join('\t'), {}, signal);
    return rows.filter((r) => r[0] === 'T').map(parseTick);
  }

  async book(symbol: string, signal?: AbortSignal) {
    this.requireNew();
    const { rows } = await this.run(`BOOK\t${symbol}`, { urgent: true }, signal);
    const tick = rows.find((r) => r[0] === 'T');
    const levels = rows.filter((r) => r[0] === 'K').map((r): BookLevel => ({ side: r[1] === 'sell' ? 'sell' : 'buy', price: num(r[2]), volume: num(r[3]) }));
    return { levels: levels.sort((a, b) => b.price - a.price), tick: tick ? parseTick(tick) : null };
  }
  async ticks(symbol: string, from: number, until: number, signal?: AbortSignal) {
    this.requireNew();
    const { rows } = await this.run(['TICKS', symbol, from, until].join('\t'), { slow: true }, signal);
    return {
      complete: rows.find((r) => r[0] === 'I')?.[1] !== '0',
      ticks: rows.filter((r) => r[0] === 'X').map((r): RawTick => [num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5]), num(r[6])]),
    };
  }
  async deals(from: number, until: number, signal?: AbortSignal) {
    this.requireNew();
    const { rows } = await this.run(['DEALS', from, until].join('\t'), { slow: true }, signal);
    const a = rows.find((r) => r[0] === 'A');
    return {
      account: a ? { login: a[1] ?? '', currency: a[2] ?? '', balance: num(a[3]), equity: num(a[4]) } : null,
      deals: rows.filter((r) => r[0] === 'D').map((r): Deal => ({
        ticket: r[1] ?? '', position: r[2] ?? '', time: num(r[3]), type: num(r[4]), entry: num(r[5]), symbol: r[6] ?? '', volume: num(r[7]), price: num(r[8]),
        commission: num(r[9]), swap: num(r[10]), profit: num(r[11]), sl: num(r[12]), tp: num(r[13]), comment: r[14] ?? '',
      })),
    };
  }
  /** The candles of an older EA keep working; only what it cannot do is refused. */
  private requireNew(): void {
    if (/^1\.[01]/.test(this.ea)) throw new BridgeError('old-ea', `This needs a newer PulseBridge.mq5. MT5 is running version ${this.ea}. Copy the new file into MQL5/Experts and compile it again.`);
  }

  /** Handles one poll from the EA and resolves with the reply text. */
  async poll(body: string, closed?: AbortSignal): Promise<string> {
    const lines = body.replace(/\0+$/, '').split('\n');
    const [magic, version, session, server, company, connected, serverTime, ea] = (lines[0] ?? '').split('\t');
    if (magic !== 'PULSE' || !session) return 'ERROR\tNot a Pulse Bridge request\n';
    if (version !== PROTOCOL_VERSION) return `ERROR\tUpdate PulseBridge.mq5: the service expects protocol ${PROTOCOL_VERSION}\n`;

    const alive = this.release !== null || Date.now() - this.lastSeen < this.lostMs;
    if (this.session && this.session !== session && alive) return 'WAIT\n';
    this.session = session;
    this.lastSeen = Date.now();
    this.ea = ea ?? '';
    this.broker = { server: server ?? '', company: company ?? '', connected: connected === '1' };
    const clock = Number(serverTime);
    if (clock > 0) this.clock = { server: clock, at: Date.now() };

    // The EA is single-threaded: it answers everything it was given before it polls again.
    this.settle(lines);
    if (this.sentHistory) this.historyLimit = Date.now() - this.lastSent < 700 ? Math.min(16, this.historyLimit * 2) : 1;
    this.sentHistory = false;
    for (const [key, job] of this.jobs) {
      if (!job.sent) continue;
      if (job.tries >= 2) this.finish(key, job, new BridgeError('mt5', 'MT5 did not answer the request.'));
      else job.sent = false;
    }

    this.release?.();
    if (!this.queued().length) await this.hold(closed);
    if (closed?.aborted) return '';
    this.lastSeen = Date.now();

    // Updates are cheap. History can make MT5 download for a while and holds up everything sent with it, so
    // how much of it goes out at once depends on how quickly the last lot came back.
    const queued = this.queued(), slow = queued.filter((j) => j.slow);
    const batch = [...queued.filter((j) => !j.slow).slice(0, 24), ...slow.slice(0, this.historyLimit)];
    this.sentHistory = batch.some((j) => j.slow);
    for (const job of batch) {
      job.sent = true;
      job.tries++;
      this.lastSent = Date.now();
    }
    return ['OK', ...batch.map((j) => `${j.id}\t${j.command}`), ''].join('\n');
  }

  private queued(): Job[] {
    return [...this.jobs.values()].filter((j) => !j.sent).sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.id - b.id);
  }
  private isLoading(): boolean {
    for (const job of this.jobs.values()) if (job.sent && job.slow) return true;
    return false;
  }

  /** Keeps the poll open for a moment so a new job reaches MT5 without waiting for the next timer. */
  private hold(closed?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        closed?.removeEventListener('abort', done);
        if (this.release === done) this.release = null;
        this.lastSeen = Date.now();
        resolve();
      };
      const timer = setTimeout(done, this.holdMs);
      closed?.addEventListener('abort', done);
      this.release = done;
    });
  }

  private settle(lines: string[]): void {
    let open: { id: number; rows: string[][] } | null = null;
    for (let i = 1; i < lines.length; i++) {
      const f = lines[i]!.replace(/\r$/, '').split('\t');
      if (f[0] === 'BEGIN') open = { id: Number(f[1]), rows: [] };
      else if (f[0] === 'END') {
        if (open && open.id === Number(f[1])) this.answer(open.id, { rows: open.rows });
        open = null;
      } else if (f[0] === 'FAIL') this.answer(Number(f[1]), new BridgeError('mt5', describeFailure(f[2] ?? '', f[3] ?? '')));
      else open?.rows.push(f);
    }
  }
  private answer(id: number, outcome: Block | Error): void {
    for (const [key, job] of this.jobs) if (job.id === id && job.sent) return this.finish(key, job, outcome);
  }
  private finish(key: string, job: Job, outcome: Block | Error): void {
    clearTimeout(job.timer);
    this.jobs.delete(key);
    if (outcome instanceof Error) job.reject(outcome);
    else job.resolve(outcome);
  }

  private run(command: string, { urgent = false, slow = false }, signal?: AbortSignal): Promise<Block> {
    const { bridge } = this.status();
    if (bridge === 'waiting' || bridge === 'lost') {
      return Promise.reject(new BridgeError('offline', 'MT5 is not connected to Pulse Charts.'));
    }
    let job = this.jobs.get(command); // identical requests, for example from two tabs, share one job
    if (!job) {
      let resolve!: Job['resolve'], reject!: Job['reject'];
      const promise = new Promise<Block>((a, b) => { resolve = a; reject = b; });
      promise.catch(() => {});
      const created: Job = {
        id: this.nextId++, command, urgent, slow, tries: 0, sent: false, waiters: 0, promise, resolve, reject,
        timer: setTimeout(() => this.finish(command, created, new BridgeError('timeout', 'MT5 took too long to answer.')), slow ? this.jobMs : this.lostMs + 1000),
      };
      job = created;
      this.jobs.set(command, job);
    }
    const mine = job;
    mine.waiters++;
    this.release?.();
    return new Promise((resolve, reject) => {
      const abort = () => {
        // Nobody wants it any more and MT5 has not seen it, so it never needs to run.
        if (--mine.waiters === 0 && !mine.sent && this.jobs.get(command) === mine) {
          this.finish(command, mine, new BridgeError('timeout', 'Cancelled'));
        }
        reject(new BridgeError('timeout', 'Cancelled'));
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      mine.promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort));
    });
  }
}

function parseTick(r: string[]): Tick {
  return { symbol: r[1] ?? '', bid: num(r[2]), ask: num(r[3]), timeMsc: num(r[4]), digits: num(r[5]) };
}

function describeFailure(code: string, detail: string): string {
  if (code === 'OFFLINE') return `MT5 is not signed in to your broker, and ${detail === 'ticks' ? 'ticks need that' : 'these candles are not on this computer'}.`;
  if (code === '4401' || code === '4403') return 'MT5 has no history for this chart yet. It is probably still downloading.';
  if (code === 'SYMBOL') return `Your broker does not provide ${detail}.`;
  if (detail === 'ticks') return `MT5 has no ticks for this time (error ${code}).`;
  if (detail === 'history') return `MT5 could not read the account history (error ${code}).`;
  if (code === '0') return 'MT5 returned no candles for this chart yet.';
  return `MT5 could not read this chart (error ${code}${detail ? `, ${detail}` : ''}).`;
}
