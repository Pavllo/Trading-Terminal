// Pure candle maths: merging updates, EMA, and mapping times to bar positions.
import { TF_SECONDS, type Bar, type Timeframe } from './protocol.ts';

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

/** Puts older bars in front, ignoring any overlap. Returns how many were added. */
export function prepend(bars: Bar[], older: readonly Bar[]): number {
  const first = bars[0]?.[0] ?? Infinity;
  const fresh = older.filter((b) => b[0] < first);
  bars.unshift(...fresh);
  return fresh.length;
}

/** Recomputes the EMA from index `from`, reusing earlier values. Seeded with the first close. */
export function updateEma(ema: number[], bars: readonly Bar[], period: number, from = 0): void {
  const k = 2 / (period + 1);
  ema.length = Math.min(from, ema.length);
  for (let i = ema.length; i < bars.length; i++) {
    const close = bars[i]![4];
    ema.push(i === 0 ? close : ema[i - 1]! + k * (close - ema[i - 1]!));
  }
}

const DAY = 86400;
const WEEK = 7 * DAY;
const MONDAY = 4 * DAY; // 1970-01-05

/** Trading seconds since a fixed Monday, counting weekends as zero. */
function tradingSeconds(t: number): number {
  const s = t - MONDAY;
  const week = Math.floor(s / WEEK);
  return week * 5 * DAY + Math.min(s - week * WEEK, 5 * DAY);
}
function fromTradingSeconds(s: number): number {
  const week = Math.floor(s / (5 * DAY));
  return MONDAY + week * WEEK + (s - week * 5 * DAY);
}
const months = (t: number) => {
  const d = new Date(t * 1000);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};

/** Bars between two times that are not both loaded: exact for W1 and MN1, weekends skipped otherwise. */
function barsBetween(from: number, to: number, tf: Timeframe): number {
  if (tf === 'MN1') return months(to) - months(from);
  if (tf === 'W1') return (to - from) / WEEK;
  return (tradingSeconds(to) - tradingSeconds(from)) / TF_SECONDS[tf];
}

/**
 * Position of the candle that contains time t. Drawings use this, so an anchor placed on M15 lands on
 * the H4 candle that covers it. Outside the loaded range the position is estimated.
 */
export function timeToIndex(bars: readonly Bar[], tf: Timeframe, t: number): number {
  if (!bars.length) return 0;
  const last = bars.length - 1;
  const i = indexAt(bars, t);
  if (i < 0) return Math.floor(-barsBetween(t, bars[0]![0], tf) + 1e-9);
  if (i < last) return i;
  return last + Math.max(0, Math.floor(barsBetween(bars[last]![0], t, tf) + 1e-9));
}

export function indexToTime(bars: readonly Bar[], tf: Timeframe, index: number): number {
  const i = Math.round(index);
  const last = bars.length - 1;
  if (last < 0) return 0;
  if (i >= 0 && i <= last) return bars[i]![0];
  const edge = i < 0 ? bars[0]![0] : bars[last]![0];
  const steps = i < 0 ? i : i - last;
  if (tf === 'MN1') {
    const m = months(edge) + steps;
    return Date.UTC(Math.floor(m / 12), ((m % 12) + 12) % 12, 1) / 1000;
  }
  if (tf === 'W1') return edge + steps * WEEK;
  return fromTradingSeconds(tradingSeconds(edge) + steps * TF_SECONDS[tf]);
}
