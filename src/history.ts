// Older candles are loaded while the chart is scrolled to the left. The library can do this only when it is
// also told to open every market and range button that way, so it is switched on just for the moment it
// decides about the next page. This reaches into the library, whose version is pinned for that reason.
import type { MarketConfig, Vela } from '@luxalgo/vela';

interface Inside { orchestrator: { config: { market: MarketConfig }; maybePageHistory(from: number): void } }

export function growOnScroll(chart: Vela): void {
  chart.on('viewport:changed', ({ from }) => {
    const { orchestrator } = chart as unknown as Inside, { market } = orchestrator.config, { bars, history } = market;
    market.bars = 50_000;
    market.history = { mode: 'paged', pageBars: 1000, edgeBars: 60 };
    orchestrator.maybePageHistory(from);
    market.bars = bars!;
    if (history) market.history = history; else delete market.history;
  });
}
