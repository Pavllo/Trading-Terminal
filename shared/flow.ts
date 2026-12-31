// Who was more active inside a candle, buyers or sellers, and at which prices. Pure maths.
//
// Spot forex has no central exchange, so nobody knows its real volume. MT5 counts price changes ("ticks").
// Here a tick that moves the price up counts as buying, and one that moves it down as selling.
// Where a broker does send real trades (shares, futures), their volume is used instead.
import type { Bar, RawTick } from './protocol.ts';

/** Row number (price divided by the row height, rounded down), then activity up and down. */
export type Rows = Map<number, [up: number, down: number]>;
export interface Flow { up: number; down: number; rows: Rows }
export const newFlow = (): Flow => ({ up: 0, down: 0, rows: new Map() });
export const rowOf = (price: number, step: number) => Math.floor(price / step + 1e-7);

export function addAt(f: Flow, row: number, up: number, down: number): void {
  const r = f.rows.get(row);
  if (r) { r[0] += up; r[1] += down; } else f.rows.set(row, [up, down]);
  f.up += up;
  f.down += down;
}
export function merge(into: Flow, from: Flow, factor = 1): void {
  for (const [row, [up, down]] of from.rows) addAt(into, Math.floor(row / factor + 1e-9), up, down);
}

/**
 * A small candle standing in for its ticks: all of its volume goes to the side it closed on,
 * spread evenly over the prices it covered.
 */
export function addCandle(f: Flow, b: Bar, step: number, previousClose: number): void {
  const up = b[4] > b[1] || (b[4] === b[1] && b[4] >= previousClose), low = rowOf(b[3], step), high = rowOf(b[2], step), share = b[5] / (high - low + 1);
  for (let row = low; row <= high; row++) addAt(f, row, up ? share : 0, up ? 0 : share);
}
/** Volume of the candle, positive when it closed up and negative when it closed down. */
export const candleDelta = (b: Bar, previousClose: number) => (b[4] > b[1] || (b[4] === b[1] && b[4] >= previousClose) ? b[5] : -b[5]);

const BUY = 32, SELL = 64;
export interface Trade { time: number; price: number; amount: number; up: boolean }
/** Reads ticks in order. The previous tick decides the side when the price did not say. */
export function tickReader(): (t: RawTick) => Trade | null {
  let bid = 0, ask = 0, last = 0, up = true, first = true;
  return ([time, b, a, l, volume, flags]) => {
    const real = l > 0 && volume > 0;
    if (real) {
      if (flags & BUY && !(flags & SELL)) up = true;
      else if (flags & SELL && !(flags & BUY)) up = false;
      else if (a && l >= a) up = true;
      else if (b && l <= b) up = false;
      else if (l !== last && last) up = l > last;
    } else if (!first) {
      if (b !== bid) up = b > bid;
      else if (a !== ask) up = a > ask;
      else return null; // nothing moved
    }
    const start = first && !real;
    bid = b || bid; ask = a || ask; last = l || last; first = false;
    return start ? null : { time, price: real ? l : b, amount: real ? volume : 1, up };
  };
}

export interface ValueArea { poc: number; high: number; low: number; total: number; max: number }
/** The busiest row, and the rows around it that hold the wanted share of everything. */
export function valueArea(f: { rows: ReadonlyMap<number, readonly [number, number]> }, share = 0.7): ValueArea | null {
  let poc = 0, max = -1, total = 0, bottom = Infinity, top = -Infinity;
  for (const [row, [up, down]] of f.rows) {
    const v = up + down;
    total += v;
    if (v > max || (v === max && row < poc)) { max = v; poc = row; }
    bottom = Math.min(bottom, row);
    top = Math.max(top, row);
  }
  if (max <= 0) return null;
  const at = (row: number) => { const r = f.rows.get(row); return r ? r[0] + r[1] : 0; };
  let low = poc, high = poc, held = max;
  while (held < total * share && (low > bottom || high < top)) {
    // Two rows at a time on the side that holds more, as the CME describes it.
    const above = high < top ? at(high + 1) + at(high + 2) : -1, below = low > bottom ? at(low - 1) + at(low - 2) : -1;
    if (above >= below) { held += at(++high); if (high < top && held < total * share) held += at(++high); }
    else { held += at(--low); if (low > bottom && held < total * share) held += at(--low); }
  }
  return { poc, high, low, total, max };
}

/** A round row height so that a typical candle has about `wanted` rows. Never smaller than one point. */
export function rowHeight(ranges: readonly number[], point: number, wanted: number): number {
  const sorted = ranges.filter((r) => r > 0).sort((a, b) => a - b), typical = sorted[Math.floor(sorted.length / 2)] ?? point * 10;
  const points = Math.max(1, typical / point / wanted), scale = 10 ** Math.floor(Math.log10(points)), n = points / scale;
  return point * Math.max(1, Math.round((n <= 1.5 ? 1 : n <= 3.5 ? 2 : n <= 7.5 ? 5 : 10) * scale));
}

/** Pairs of rows where one side is several times stronger than the other side one row away. */
export function imbalances(f: Flow, ratio: number, least = 3): { up: Set<number>; down: Set<number> } {
  const up = new Set<number>(), down = new Set<number>();
  for (const [row, [u, d]] of f.rows) {
    const below = f.rows.get(row - 1)?.[1] ?? 0, above = f.rows.get(row + 1)?.[0] ?? 0;
    if (u >= least && u >= below * ratio && f.rows.has(row - 1)) up.add(row);
    if (d >= least && d >= above * ratio && f.rows.has(row + 1)) down.add(row);
  }
  return { up, down };
}

export interface Profile { day: number; from: number; to: number; letters: Map<number, number[]>; poc: number; high: number; low: number; open: number; close: number }
const DAY = 86_400;
/** Market profile: for every day, which half hours touched which price. Half hour 0 is the first one of the day. */
export function marketProfile(bars: readonly Bar[], step: number, period = 1800, share = 0.7): Profile[] {
  const days = new Map<number, Bar[]>();
  for (const b of bars) { const d = Math.floor(b[0] / DAY); const list = days.get(d); if (list) list.push(b); else days.set(d, [b]); }
  return [...days].sort((a, b) => a[0] - b[0]).map(([day, list]) => {
    const letters = new Map<number, number[]>();
    for (const b of list) {
      const n = Math.floor((b[0] - day * DAY) / period);
      for (let row = rowOf(b[3], step); row <= rowOf(b[2], step); row++) { const l = letters.get(row); if (!l) letters.set(row, [n]); else if (l.at(-1) !== n) l.push(n); }
    }
    const v = valueArea({ rows: new Map([...letters].map(([row, l]) => [row, [l.length, 0] as const])) }, share)!;
    return { day, from: list[0]![0], to: list.at(-1)![0], letters, poc: v.poc, high: v.high, low: v.low, open: list[0]![1], close: list.at(-1)![4] };
  });
}
/** A to Z, then a to z, as in printed market profiles. */
export const letter = (n: number) => String.fromCharCode((n % 52) + (n % 52 < 26 ? 65 : 71));

/** Average and spread of the last `length` values, for finding unusual ones. */
export function zScore(values: readonly number[], index: number, length: number): number {
  const from = Math.max(0, index - length), window = values.slice(from, index);
  if (window.length < 10) return 0;
  const mean = window.reduce((s, v) => s + v, 0) / window.length, spread = Math.sqrt(window.reduce((s, v) => s + (v - mean) ** 2, 0) / window.length);
  return spread > 0 ? (values[index]! - mean) / spread : 0;
}
