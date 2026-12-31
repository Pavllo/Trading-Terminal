// Numbers behind an indicator that is on a chart. The library publishes them for scripts only, so for the
// built-in ones this reads the chart's own record of them. The library version is pinned for that reason.
import { declaration } from '../shared/pine.ts';
import type { OHLCV, Vela } from '@luxalgo/vela';

export interface Plot { key: string; title: string; points: readonly { time: number; value: number | null }[] }
interface Record_ { model?: { series?: { id: string; title?: string; points?: { time: number; value: number | null }[] }[] } | null }

export function plotsOf(chart: Vela, indicatorId: string): Plot[] {
  const handle = chart.indicators().find((h) => h.id === indicatorId) as unknown as { controller?: { registry?: { get(id: string): Record_ | undefined } } } | undefined;
  const series = handle?.controller?.registry?.get(indicatorId)?.model?.series ?? [];
  return series.map((s, i) => ({ key: `${i}`, title: s.title || `Line ${i + 1}`, points: s.points ?? [] })).filter((p) => p.points.length > 0);
}
/** A script's handle keeps the title "Indicator", so the name comes from its own declaration. */
export const nameOf = (h: { title: string; source?: string }): string => (h.source && declaration(h.source).title) || h.title;
/** The newest value and the one of the candle before it. */
export function lastTwo(p: Plot): [now: number | null, before: number | null] {
  return [p.points.at(-1)?.value ?? null, p.points.at(-2)?.value ?? null];
}
/** The candles a chart holds, oldest first. */
export const barsOf = (chart: Vela): readonly OHLCV[] => (chart as unknown as { orchestrator?: { bars?: OHLCV[] } }).orchestrator?.bars ?? [];
