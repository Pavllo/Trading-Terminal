// Keeps the candles of one chart current. No DOM in here, so the tests drive it directly.
import { indexAt, mergeUpdate, prepend } from '../shared/bars.ts';
import type { Bar, BarsReply, Source, Status, Timeframe } from '../shared/protocol.ts';
import { ApiFailure, type Request } from './api.ts';

export interface ChartKey {
  source: Source;
  symbol: string;
  tf: Timeframe;
}
export interface FeedEvents {
  /**
   * load: a different chart. replace: same chart, new data. older: `n` bars were added in front.
   * update: bars from index `n` changed.
   */
  bars(bars: readonly Bar[], change: 'load' | 'replace' | 'older' | 'update', n: number, digits: number): void;
  /** Tick and period opens from every successful reply. */
  reply(reply: BarsReply): void;
  /** Null when the local service is unreachable. */
  status(status: Status | null): void;
  /** Why the chart is empty or stale, or null when all is well. */
  problem(message: string | null): void;
}

export const FIRST_LOAD = 500;
const OVERLAP = 10;
const HEAL_EVERY = 30_000;
const CACHE_SIZE = 12;

interface Chart {
  key: ChartKey;
  bars: Bar[];
  digits: number;
  /** MT5 has nothing older than what we hold. */
  complete: boolean;
}
const id = (k: ChartKey) => `${k.source}|${k.symbol}|${k.tf}`;

export class ChartFeed {
  /** Ask MT5 for the current W1 and MN1 opens too. */
  wantOpens = false;
  readonly interval: number;
  private readonly first: number;
  private chart: Chart | null = null;
  private cache = new Map<string, Chart>();
  private stopper = new AbortController();
  private wakeUp: (() => void) | null = null;
  private loadingOlder = false;
  private readonly request: Request;
  private readonly events: FeedEvents;
  private readonly hidden: () => boolean;

  /** `first` is how many candles to load at once, `interval` the time between updates. */
  constructor(request: Request, events: FeedEvents, hidden: () => boolean = () => false, { first = FIRST_LOAD, interval = 1000 } = {}) {
    this.first = first;
    this.interval = interval;
    this.request = request;
    this.events = events;
    this.hidden = hidden;
  }

  get active(): boolean { return this.chart !== null; }
  get bars(): readonly Bar[] { return this.chart?.bars ?? []; }

  /** Switches chart. Anything still in flight for the previous chart is cancelled and ignored. */
  open(key: ChartKey): void {
    this.stop();
    const chart = this.cache.get(id(key)) ?? { key, bars: [], digits: 5, complete: false };
    this.cache.delete(id(key));
    this.cache.set(id(key), chart);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    this.chart = chart;
    this.loadingOlder = false;
    this.events.bars(chart.bars, 'load', 0, chart.digits);
    this.events.problem(chart.bars.length ? null : 'Loading candles…');
    void this.run(chart, this.stopper.signal);
  }
  stop(): void {
    this.stopper.abort();
    this.stopper = new AbortController();
    this.chart = null;
  }
  forget(): void { this.cache.clear(); }
  /** Poll now instead of waiting for the next second. */
  wake(): void { this.wakeUp?.(); }

  private async run(chart: Chart, signal: AbortSignal): Promise<void> {
    let heal = chart.bars.length > 0; // a chart from the cache may have gone stale
    let healedAt = Date.now();
    let reload = false;
    let unsyncedTries = 0;
    let brokerOnline = true;
    while (!signal.aborted) {
      const started = Date.now();
      try {
        const { symbol, tf, source } = chart.key;
        const opens = this.wantOpens ? 1 : 0;
        const full: boolean = reload || !chart.bars.length;
        const overlap = heal || started - healedAt > HEAL_EVERY ? OVERLAP : 1;
        const since = full ? 0 : chart.bars[Math.max(0, chart.bars.length - overlap)]![0];
        const reply: BarsReply = await this.request<BarsReply>('bars', source,
          full ? { symbol, tf, count: Math.max(this.first, Math.min(5000, chart.bars.length)), opens } : { symbol, tf, since, opens }, signal);
        if (signal.aborted || reply.symbol !== symbol || reply.tf !== tf) return;

        chart.digits = reply.digits;
        const online = reply.status.broker?.connected ?? true;
        if (full) {
          this.applyFull(chart, reply);
          // MT5 can answer with part of the history while it is still downloading the rest.
          reload = !reply.synced && reply.bars.length < this.first && ++unsyncedTries <= 15;
        } else {
          const from = mergeUpdate(chart.bars, reply.bars, since);
          if (from === null) { reload = true; continue; }
          if (from >= 0) this.events.bars(chart.bars, 'update', from, chart.digits);
        }
        if (overlap > 1) healedAt = started;
        heal = online && !brokerOnline;
        brokerOnline = online;
        this.events.status(reply.status);
        this.events.reply(reply);
        this.events.problem(null);
      } catch (e) {
        if (signal.aborted) return;
        heal = true; // bars may have been missed or revised, so overlap the next request
        if (e instanceof ApiFailure) this.events.status(e.status);
        this.events.problem(e instanceof Error ? e.message : String(e));
      }
      // All charts ask at the same moment, so their updates can travel in one request.
      const now = Date.now();
      const next = Math.max(50, this.interval - (now % this.interval));
      const pause = this.hidden() ? 5000 : next;
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, pause);
        signal.addEventListener('abort', done);
        this.wakeUp = done;
      });
    }
  }

  private applyFull(chart: Chart, reply: BarsReply): void {
    const first = !chart.bars.length;
    // Keep older history the user already loaded if the new block connects to it.
    const start = reply.bars[0]?.[0];
    const joins = start === undefined ? -1 : indexAt(chart.bars, start);
    const keep = joins >= 0 && chart.bars[joins]![0] === start ? chart.bars.slice(0, joins) : [];
    if (!keep.length && !first) chart.complete = false;
    chart.bars = [...keep, ...reply.bars];
    this.events.bars(chart.bars, first ? 'load' : 'replace', 0, chart.digits);
  }

  /** Fetches bars that end just before the oldest one we hold. */
  async loadOlder(count = FIRST_LOAD): Promise<void> {
    const chart = this.chart;
    const signal = this.stopper.signal;
    if (!chart?.bars.length || chart.complete || this.loadingOlder) return;
    this.loadingOlder = true;
    try {
      // The first answer can be empty while MT5 downloads, so ask a few times before calling it the end.
      for (let attempt = 0; attempt < 4; attempt++) {
        const { symbol, tf, source } = chart.key;
        const reply = await this.request<BarsReply>('bars', source, { symbol, tf, before: chart.bars[0]![0] - 1, count }, signal);
        if (signal.aborted) return;
        const added = prepend(chart.bars, reply.bars);
        if (added) return this.events.bars(chart.bars, 'older', added, chart.digits);
        await new Promise((r) => setTimeout(r, this.interval));
        if (signal.aborted) return;
      }
      chart.complete = true;
    } catch {
      // The live loop reports connection problems. Scrolling again retries.
    } finally {
      if (this.chart === chart) this.loadingOlder = false;
    }
  }
}
