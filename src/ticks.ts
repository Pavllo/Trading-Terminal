// Detail behind the candles: every price change of the hours on screen, and finer candles for longer stretches.
import { newFlow, addAt, merge, rowOf, tickReader, type Flow } from '../shared/flow.ts';
import { TF_SECONDS, isDateBased, type Bar, type TicksReply, type Timeframe } from '../shared/protocol.ts';
import { brokerToUtc } from '../shared/time.ts';
import { ApiFailure } from './api.ts';
import { app, plain } from './app.ts';

const HOUR = 3600;
let queued = false;
/** Repaints every chart once, however many answers arrive together. */
export function repaintSoon(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; app.ws?.cells().forEach((c) => c.chart.resize()); });
}

interface Hour { minutes: Map<number, Flow>; read: ReturnType<typeof tickReader>; next: number; state: 'waiting' | 'loading' | 'done' | 'open' | 'failed'; version: number; at: number }

/** Ticks of one broker symbol, by hour. Prices are kept in single points, so any row height can be made from them. */
class TickStore {
  readonly hours = new Map<number, Hour>();
  problem = '';
  private busy = false;
  private wanted = 0;
  private readonly symbol: string;
  private readonly point: number;
  constructor(symbol: string, digits: number) { this.symbol = symbol; this.point = 10 ** -digits; }

  /** Everything between two moments of the broker clock, in seconds, or null while it is loading. */
  between(from: number, to: number, step: number): { flow: Flow; version: string } | null {
    const flow = newFlow(), factor = Math.max(1, Math.round(step / this.point)), now = app.market.brokerNow();
    let version = '', missing = false;
    for (let h = Math.floor(from / HOUR) * HOUR; h < to && h <= now; h += HOUR) {
      let hour = this.hours.get(h);
      if (!hour) this.hours.set(h, (hour = { minutes: new Map(), read: tickReader(), next: h * 1000, state: 'waiting', version: 0, at: 0 }));
      hour.at = Date.now();
      if (hour.state === 'waiting' || hour.state === 'loading') missing = true;
      version += `${hour.version},`;
      for (const [m, f] of hour.minutes) if (m >= from && m < to) merge(flow, f, factor);
    }
    this.wanted = Date.now();
    void this.run();
    return missing && !flow.rows.size ? null : { flow, version };
  }
  private async run(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (Date.now() - this.wanted < 5000) {
        const now = app.market.brokerNow(), seen = [...this.hours].filter(([, h]) => Date.now() - h.at < 5000);
        // The newest hour first, then the rest from right to left.
        const job = seen.filter(([, h]) => h.state === 'waiting' || h.state === 'loading').sort((a, b) => b[0] - a[0])[0] ?? seen.find(([, h]) => h.state === 'open');
        if (!job) { await new Promise((r) => setTimeout(r, 500)); continue; }
        const [start, hour] = job, live = hour.state === 'open';
        if (live) await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000)));
        try {
          const until = (start + HOUR) * 1000, reply = await app.market.request<TicksReply>('ticks', app.market.source, { symbol: this.symbol, from: hour.next, until });
          this.problem = '';
          for (const t of reply.ticks) {
            const trade = hour.read(t);
            hour.next = Math.max(hour.next, t[0] + 1);
            if (!trade) continue;
            const minute = Math.floor(trade.time / 60_000) * 60;
            let f = hour.minutes.get(minute);
            if (!f) hour.minutes.set(minute, (f = newFlow()));
            addAt(f, rowOf(trade.price, this.point), trade.up ? trade.amount : 0, trade.up ? 0 : trade.amount);
          }
          hour.state = !reply.complete ? 'loading' : start + HOUR > now ? 'open' : 'done';
          if (reply.ticks.length || !live) { hour.version++; repaintSoon(); }
        } catch (e) {
          this.problem = e instanceof ApiFailure ? e.message : 'Ticks could not be loaded.';
          if (!live) hour.state = 'failed';
          repaintSoon();
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    } finally { this.busy = false; }
    // Kept small: a day of a busy pair is easily 100,000 ticks.
    if (this.hours.size > 240) for (const [h] of [...this.hours].sort((a, b) => a[1].at - b[1].at).slice(0, 80)) this.hours.delete(h);
  }
}
const stores = new Map<string, TickStore>();
export function ticksOf(symbol: string): TickStore | null {
  const i = app.market.find(symbol);
  if (!i) return null;
  let s = stores.get(i.info.name);
  if (!s) stores.set(i.info.name, (s = new TickStore(i.info.name, i.info.digits)));
  return s;
}

class Fine {
  bars: Bar[] = [];
  readonly users = new Set<() => void>();
  private stop: (() => void) | null = null;
  private ended = false;
  constructor(symbol: string, tf: Timeframe, count: number) { void this.load(symbol, tf, count); }
  private async load(symbol: string, tf: Timeframe, count: number): Promise<void> {
    const name = app.market.find(symbol)?.info.name;
    if (!name) return;
    while (!this.ended && !this.bars.length) {
      try { this.bars = await app.market.candles(symbol, tf, { limit: count }); } catch { /* asked again below */ }
      if (!this.bars.length) await new Promise((r) => setTimeout(r, 3000));
    }
    if (this.ended) return;
    const tell = () => this.users.forEach((f) => f());
    tell();
    this.stop = app.market.follow(name, tf, (changed) => {
      for (const b of changed) {
        let i = this.bars.length - 1;
        while (i >= 0 && this.bars[i]![0] > b[0]) i--;
        if (this.bars[i]?.[0] === b[0]) this.bars[i] = b; else this.bars.splice(i + 1, 0, b);
      }
      tell();
    });
  }
  end(): void { this.ended = true; this.stop?.(); }
}
const fine = new Map<string, Fine>();
const LADDER: Timeframe[] = ['M1', 'M2', 'M3', 'M5', 'M10', 'M15', 'M30', 'H1', 'H2', 'H4', 'D1'];
/** The finest timeframe that covers this many candles without loading more than about 15,000 of its own. */
export const finerThan = (tf: Timeframe, count: number): Timeframe => LADDER.find((t) => TF_SECONDS[t] < TF_SECONDS[tf] && (TF_SECONDS[tf] / TF_SECONDS[t]) * count <= 15_000) ?? tf;
/** Candles of another timeframe, kept current until ended. Charts of one market share them. */
export function fineCandles(symbol: string, tf: Timeframe, count: number, changed: () => void): { bars(): readonly Bar[]; end(): void } {
  const id = `${plain(symbol)}|${tf}|${Math.ceil(count / 2000) * 2000}`;
  let f = fine.get(id);
  if (!f) fine.set(id, (f = new Fine(plain(symbol), tf, Math.ceil(count / 2000) * 2000)));
  const mine = f;
  mine.users.add(changed);
  return {
    bars: () => mine.bars,
    end: () => { mine.users.delete(changed); setTimeout(() => { if (!mine.users.size && fine.get(id) === mine) { mine.end(); fine.delete(id); } }, 5000); },
  };
}
/** Broker time on the time axis of a chart: a date on daily and larger charts, a moment on the others. */
export const axisTime = (t: number, tf: Timeframe) => (isDateBased(tf) ? t : brokerToUtc(app.market.rule, t)) * 1000;
