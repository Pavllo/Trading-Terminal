// Candles of the timeframes that Lazy Levels reads, loaded once per symbol and shared by all charts of it.
import { LADDER, closedCount, findSwings, type LazyOptions, type Rung, type Swings } from '../shared/lazy.ts';
import { mergeUpdate } from '../shared/bars.ts';
import type { Bar, Timeframe } from '../shared/protocol.ts';
import { app } from './app.ts';

/** Large timeframes change slowly, and the newest price comes from the chart itself. */
const INTERVAL = 5000;

class Entry {
  bars: Bar[] = [];
  /** Counts changes that can alter swings: new candles and corrected ones. */
  private version = 0;
  private found: { key: string; swings: Swings } | null = null;
  private stop: (() => void) | null = null;
  readonly users = new Set<() => void>();
  readonly tf: Timeframe;

  constructor(symbol: string, tf: Timeframe, lookback: number) {
    this.tf = tf;
    void this.load(symbol, lookback);
  }
  private async load(symbol: string, lookback: number): Promise<void> {
    const name = app.market.find(symbol)?.info.name;
    if (!name) return;
    while (!this.stopped) {
      try { this.bars = await app.market.candles(symbol, this.tf, { limit: lookback + 12 }); } catch { /* asked again below */ }
      if (this.bars.length) break;
      await new Promise((r) => setTimeout(r, 3000));
    }
    if (this.stopped) return;
    this.changed();
    this.stop = app.market.follow(name, this.tf, (bars) => {
      const from = mergeUpdate(this.bars, [...this.bars.filter((b) => b[0] >= bars[0]![0] && !bars.some((n) => n[0] === b[0])), ...bars].sort((a, b) => a[0] - b[0]), bars[0]![0]);
      if (from === null) this.bars.push(...bars.filter((b) => b[0] > (this.bars.at(-1)?.[0] ?? 0)));
      if (from === null || (from >= 0 && from < this.bars.length - 1)) this.changed();
    }, INTERVAL);
  }
  private changed(): void {
    this.version++;
    this.users.forEach((f) => f());
  }
  private stopped = false;
  end(): void {
    this.stopped = true;
    this.stop?.();
  }

  rung(price: number, now: number, o: LazyOptions): Rung | null {
    const last = this.bars.at(-1);
    if (!last) return null;
    const { n } = o.ladder[LADDER.indexOf(this.tf as (typeof LADDER)[number])]!;
    const key = [this.version, closedCount(this.bars, this.tf, now), n, o.snapPct, o.swingCap].join();
    if (this.found?.key !== key) this.found = { key, swings: findSwings(this.bars, this.tf, now, n, o) };
    const newest: Bar = [last[0], last[1], Math.max(last[2], price), Math.min(last[3], price), price, last[5]];
    return { tf: this.tf, n, bars: [...this.bars.slice(0, -1), newest], swings: this.found.swings };
  }
}

const entries = new Map<string, Entry>();
/** Keeps these timeframes current until the returned function is called. */
export function wantLadder(symbol: string, tfs: readonly Timeframe[], lookback: number, changed: () => void): { rung(tf: Timeframe, price: number, now: number, o: LazyOptions): Rung | null; end(): void } {
  const mine = new Map<Timeframe, string>();
  for (const tf of tfs) {
    const id = `${symbol}|${tf}|${lookback}`;
    let e = entries.get(id);
    if (!e) entries.set(id, (e = new Entry(symbol, tf, lookback)));
    e.users.add(changed);
    mine.set(tf, id);
  }
  return {
    rung: (tf, price, now, o) => entries.get(mine.get(tf) ?? '')?.rung(price, now, o) ?? null,
    end: () => {
      for (const id of mine.values()) {
        const e = entries.get(id);
        e?.users.delete(changed);
        // Another chart, or this one after a small change, may want it again in a moment.
        setTimeout(() => { if (e && !e.users.size && entries.get(id) === e) { e.end(); entries.delete(id); } }, 5000);
      }
    },
  };
}
