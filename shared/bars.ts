// Applies candle updates to candles that are already there.
import type { Bar } from './protocol.ts';

/** Index of the last bar that opened at or before t, or -1. */
export function indexAt(bars: readonly Bar[], t: number): number {
  let lo = 0, hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]![0] <= t) lo = mid + 1; else hi = mid;
  }
  return lo - 1;
}

/**
 * Applies an update that starts at a bar we already have. Returns the first changed index,
 * -1 when nothing changed, or null when the update does not connect and a reload is needed.
 */
export function mergeUpdate(bars: Bar[], update: readonly Bar[], since: number): number | null {
  if (!update.length || update[0]![0] !== since) return null;
  const start = indexAt(bars, since);
  if (start < 0 || bars[start]![0] !== since) return null;
  const same = (a: Bar | undefined, b: Bar) => !!a && a.every((v, i) => v === b[i]);
  let changed = 0;
  while (changed < update.length && same(bars[start + changed], update[changed]!)) changed++;
  if (changed === update.length && bars.length === start + update.length) return -1;
  bars.splice(start + changed, Infinity, ...update.slice(changed));
  return start + changed;
}
