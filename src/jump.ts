// Going to a moment on the chart.
import { app, plain } from './app.ts';
import { barsOf } from './series.ts';

export const when = (ms: number, year = false) => new Date(ms).toLocaleString('en-GB', { timeZone: app.cell.displayTimezone || 'UTC', day: '2-digit', month: 'short', ...(year && { year: 'numeric' }), hour: '2-digit', minute: '2-digit' });

/** Opens a market at a moment, with enough history loaded to reach it. */
export async function jump(symbol: string, from: number, to: number): Promise<void> {
  if (!app.market.find(symbol)) return app.toast(`${symbol} is not in your broker’s list.`, 'error');
  const { cell } = app, minutes = (tf: string) => ({ '1D': 1440, '1W': 10_080, '1M': 43_200 })[tf] ?? Number(tf), far = (tf: string) => (Date.now() - from) / (minutes(tf) * 60_000) + 100;
  // A minute chart cannot reach a trade from last year, so take the finest timeframe that can.
  const tf = [cell.timeframe, '5', '15', '60', '240', '1D'].find((t) => minutes(t) >= minutes(cell.timeframe) && far(t) < 20_000) ?? '1D', bar = minutes(tf) * 60_000;
  if (plain(cell.symbol) !== symbol) app.show(symbol);
  if (cell.timeframe !== tf) cell.setTimeframe(tf);
  const { chart } = cell;
  await chart.ready();
  await chart.historyComplete();
  const wanted = Math.ceil(far(tf));
  if (wanted > (chart.market.bars ?? 0)) { await chart.setMarket({ bars: wanted }); await chart.historyComplete(); }
  // Counted in candles, because weekends take no space on the chart.
  const bars = barsOf(chart), a = bars.findIndex((b) => b.time + bar > from), b = bars.findLastIndex((x) => x.time <= to), side = Math.max(45, b - a);
  if (a >= 0 && b >= 0) chart.setVisibleRange({ from: bars[Math.max(0, a - side)]!.time, to: bars[b + side]?.time ?? bars.at(-1)!.time + 5 * bar });
}
