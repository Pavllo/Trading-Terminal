// Candles of the timeframes that Lazy Levels reads, loaded once per symbol and shared by all charts of it.
import { LADDER, closedCount, findSwings, type LazyOptions, type Rung, type Swings } from '../shared/lazy.ts';
import type { Bar, Source, Timeframe } from '../shared/protocol.ts';
import type { Request } from './api.ts';
import { ChartFeed } from './feed.ts';

/** Large timeframes change slowly, and the newest price comes from the chart itself. */
const INTERVAL = 5000;

interface Entry {
  symbol: string;
  tf: Timeframe;
  feed: ChartFeed;
  running: boolean;
  bars: readonly Bar[];
  /** Counts changes that can alter swings: new candles and corrected ones. */
  version: number;
  found: { key: string; swings: Swings } | null;
}

export class Ladders {
  private readonly entries = new Map<string, Entry>();
  private readonly request: Request;
  private readonly changed: (symbol: string) => void;
  private readonly hidden: () => boolean;
  constructor(request: Request, changed: (symbol: string) => void, hidden: () => boolean) {
    this.request = request;
    this.changed = changed;
    this.hidden = hidden;
  }

  /** Loads what these charts need and stops everything else. */
  want(source: Source, charts: { symbol: string; tfs: Timeframe[] }[], lookback: number): void {
    const wanted = new Set<string>();
    for (const { symbol, tfs } of charts) {
      for (const tf of tfs) {
        const id = `${source}|${symbol}|${tf}|${lookback}`;
        wanted.add(id);
        let entry = this.entries.get(id);
        if (!entry) this.entries.set(id, (entry = this.create(symbol, tf, lookback)));
        if (!entry.running) {
          entry.running = true;
          entry.feed.open({ source, symbol, tf });
        }
      }
    }
    for (const [id, entry] of this.entries) {
      if (wanted.has(id)) continue;
      entry.feed.stop();
      entry.running = false;
      if (this.entries.size > 80) this.entries.delete(id);
    }
  }
  clear(): void {
    for (const e of this.entries.values()) e.feed.stop();
    this.entries.clear();
  }

  private create(symbol: string, tf: Timeframe, lookback: number): Entry {
    const feed = new ChartFeed(this.request, {
      bars: (bars, change, n) => {
        entry.bars = bars;
        if (change !== 'update' || n < bars.length - 1) entry.version++;
        this.changed(symbol);
      },
      reply() {}, status() {}, problem() {}, // the chart of this symbol already reports these
    }, this.hidden, { first: lookback + 12, interval: INTERVAL });
    const entry: Entry = { symbol, tf, feed, running: false, bars: [], version: 0, found: null };
    return entry;
  }

  /** One timeframe with its swings. Null while it is loading. */
  rung(source: Source, symbol: string, tf: Timeframe, price: number, now: number, o: LazyOptions): Rung | null {
    const entry = this.entries.get(`${source}|${symbol}|${tf}|${o.lookback}`);
    const last = entry?.bars.at(-1);
    if (!entry || !last) return null;
    const { n } = o.ladder[LADDER.indexOf(tf as (typeof LADDER)[number])]!;
    const key = [entry.version, closedCount(entry.bars, tf, now), n, o.snapPct, o.swingCap].join();
    if (entry.found?.key !== key) entry.found = { key, swings: findSwings(entry.bars, tf, now, n, o) };
    const newest: Bar = [last[0], last[1], Math.max(last[2], price), Math.min(last[3], price), price, last[5]];
    return { tf, n, bars: [...entry.bars.slice(0, -1), newest], swings: entry.found.swings };
  }
}
