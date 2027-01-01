// Vela names timeframes by minutes ("60") or calendar units ("1D"). MT5 has its own fixed list.
import { TF_SECONDS, TIMEFRAMES, isDateBased, type Timeframe } from './protocol.ts';

const BY_MINUTES = new Map(TIMEFRAMES.filter((tf) => !isDateBased(tf)).map((tf) => [TF_SECONDS[tf] / 60, tf]));

export function toMt5(timeframe: string): Timeframe | null {
  const t = timeframe.trim();
  if (/^1?D$/i.test(t) || t === '1440') return 'D1';
  if (/^1?W$/i.test(t)) return 'W1';
  if (/^1?M$/.test(t)) return 'MN1';
  const m = /^(\d+)([mhH]?)$/.exec(t);
  return m ? BY_MINUTES.get(Number(m[1]) * (m[2]?.toLowerCase() === 'h' ? 60 : 1)) ?? null : null;
}
export const fromMt5 = (tf: Timeframe): string =>
  tf === 'D1' ? '1D' : tf === 'W1' ? '1W' : tf === 'MN1' ? '1M' : String(TF_SECONDS[tf] / 60);
export const VELA_FRAMES = TIMEFRAMES.map(fromMt5);

/** When a candle that opened at this moment is complete. */
export function closeOf(open: number, timeframe: string): number {
  const tf = toMt5(timeframe);
  if (tf !== 'MN1') return open + (tf ? TF_SECONDS[tf] : 0) * 1000;
  const d = new Date(open);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}
/** How many candles were complete by a moment. */
export function completeBy(bars: readonly { time: number }[], timeframe: string, clock: number): number {
  let low = 0, high = bars.length;
  while (low < high) { const mid = (low + high) >> 1; if (closeOf(bars[mid]!.time, timeframe) <= clock) low = mid + 1; else high = mid; }
  return low;
}
