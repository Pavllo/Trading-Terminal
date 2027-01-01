// Moving through a replay without a jump. The library can only start a replay anew, which empties every indicator and
// resets the view. Here the same candles are cut at another place while the indicators stay and follow, and the chart
// glides to its new position. This reaches into the library, whose version is pinned for that reason.
import type { OHLCV, Vela } from '@luxalgo/vela';
import { toMt5 } from '../shared/frames.ts';
import { TF_SECONDS } from '../shared/protocol.ts';
import { app } from './app.ts';

interface Indicator { hidden?: boolean; renderHandle?: unknown; native?: unknown; model?: unknown; pendingCause?: string; pendingStructural?: boolean; session?: { notifyBars(reason: 'complete'): void } | null }
interface View { barSpacing: number; rightOffset: number }
interface Inside {
  rawBars: OHLCV[]; replayQueue: OHLCV[] | null; registry: { all(): Iterable<Indicator> }; typeEngines: Map<string, { onBars?(): void }>; activeEngineStyle: string | null;
  settleFormingBar(): void; dropTickFetches(): void; prefetchTicks(): void; pokeNative(i: Indicator): void;
  setBarSeries(bars: OHLCV[], o: { preserveView: boolean }): void;
  renderer: { coords: { getViewport(): View; setViewport(v: View): void; pxPerBar(): number; width: number }; scene: { style: { margins: { right: number } } }; scheduler: { invalidate(level: number): void }; emitViewportChange(): void };
}
const inside = (chart: Vela) => (chart as unknown as { orchestrator: Inside }).orchestrator;
const shared = () => app.ws.replay as unknown as { session: { clock: number } | null; bus: { emit(event: 'replay:start', e: { cursorTime: number; remaining: number }): void } };
const still = matchMedia('(prefers-reduced-motion: reduce)');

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

/** Every candle a chart holds, also the ones that the replay has not shown yet. */
export const tapeOf = (chart: Vela): OHLCV[] => { const o = inside(chart); return o.replayQueue ? [...o.rawBars, ...o.replayQueue] : o.rawBars; };
export const shownOf = (chart: Vela): number => inside(chart).rawBars.length;

// The glide

/** Candles that each chart still has to travel, and how fast it does. */
const travel = new Map<Vela, { left: number; tau: number }>();
let frame = 0, before = 0;
function shift(chart: Vela, candles: number): void {
  const { renderer: r } = inside(chart), v = r.coords.getViewport();
  r.coords.setViewport({ ...v, rightOffset: v.rightOffset + candles });
  r.scheduler.invalidate(4);
}
function glide(now: number): void {
  const dt = Math.min(64, now - before);
  before = now;
  for (const [chart, t] of travel) {
    const step = Math.abs(t.left) < 0.02 ? t.left : t.left * (1 - Math.exp(-dt / t.tau));
    try { shift(chart, step); } catch { travel.delete(chart); continue; } // the chart was closed
    t.left -= step;
    if (!t.left) { travel.delete(chart); inside(chart).renderer.emitViewportChange(); }
  }
  frame = travel.size ? requestAnimationFrame(glide) : 0;
}
/** The newest candle moved by this many places. Keeps the picture where it is and lets it glide there. */
export function moved(chart: Vela, candles: number, tau: number): void {
  if (!candles || still.matches || document.hidden) return;
  const { coords } = inside(chart).renderer, { rightOffset } = coords.getViewport();
  // Someone who looks at older candles is left alone. The newest candle never leaves the chart.
  if (rightOffset < 0) return;
  const by = candles > 0 ? Math.min(candles, rightOffset) : Math.max(candles, -0.4 * (coords.width / coords.pxPerBar()));
  const t = travel.get(chart) ?? { left: 0, tau };
  t.tau = tau;
  t.left += by;
  travel.set(chart, t);
  shift(chart, -by);
  if (!frame) { before = performance.now(); frame = requestAnimationFrame(glide); }
}

// The cut

/** Scripts run in a worker and take longer, so each gets new candles only after it has answered. */
const asked = new WeakMap<Indicator, { model: unknown; at: number }>();
function cut(chart: Vela, keep: number, last: boolean): void {
  const o = inside(chart);
  if (!o.replayQueue) return;
  o.settleFormingBar();
  const tape = [...o.rawBars, ...o.replayQueue], n = Math.max(0, Math.min(keep, tape.length - 1)), by = n - o.rawBars.length;
  if (by) {
    o.dropTickFetches();
    o.replayQueue = tape.slice(n);
    o.setBarSeries(tape.slice(0, n), { preserveView: true });
    const { renderer: r } = o, { rightOffset } = r.coords.getViewport();
    if (rightOffset < 0) shift(chart, r.scene.style.margins.right - rightOffset);
    moved(chart, by, 70);
  }
  for (const i of o.registry.all()) {
    if (i.hidden || !i.renderHandle) continue;
    if (i.native) { if (by) o.pokeNative(i); continue; }
    const was = asked.get(i);
    if (!i.session || (!last && was && was.model === i.model && performance.now() - was.at < 1500)) continue;
    asked.set(i, { model: i.model, at: performance.now() });
    i.pendingCause = 'history';
    i.pendingStructural = true;
    i.session.notifyBars('complete');
  }
  if (by && o.activeEngineStyle) o.typeEngines.get(o.activeEngineStyle)?.onBars?.();
  if (last) o.prefetchTicks();
}

/** Time in a frame that charts may use. What does not fit follows in the next one. */
const BUDGET = 9;
let wanted: number | null = null, waiting = new Set<Vela>(), loop = 0, after = () => {};
function work(all: boolean): void {
  const from = performance.now(), cells = app.ws.cells(), lead = app.cell, session = shared().session;
  if (!session) return;
  if (wanted !== null) {
    const tape = tapeOf(lead.chart), n = Math.max(1, Math.min(wanted, tape.length - 1));
    wanted = null;
    session.clock = closeOf(tape[n - 1]!.time, lead.timeframe);
    waiting = new Set(cells.filter((c) => c !== lead).map((c) => c.chart));
    cut(lead.chart, n, all);
  }
  for (const c of cells) {
    if (!waiting.has(c.chart)) continue;
    if (!all && performance.now() - from > BUDGET) break;
    waiting.delete(c.chart);
    const tape = tapeOf(c.chart), n = completeBy(tape, c.timeframe, session.clock);
    if (inside(c.chart).replayQueue) cut(c.chart, n, all);
    else if (n < tape.length) void c.chart.replay.start({ from: n ? tape[n - 1]!.time : tape[0]!.time - 1, beforeHistory: 'wait' });
  }
}
function next(): void {
  loop = 0;
  work(false);
  after();
  if (!loop && (waiting.size || wanted !== null)) loop = requestAnimationFrame(next);
}
/** Shows this many candles of the active chart, and the other charts at the same moment. */
export function scrubTo(count: number, done: () => void): void {
  wanted = count;
  after = done;
  loop ||= requestAnimationFrame(next);
}
/** The slider was let go: bring everything to the same moment and tell who follows the replay. */
export function scrubEnd(): void {
  cancelAnimationFrame(loop);
  loop = 0;
  const { chart } = app.cell;
  wanted ??= shownOf(chart);
  work(true);
  // A chart whose candles do not reach back that far is empty until older ones are loaded.
  for (const c of app.ws.cells()) if (!shownOf(c.chart) && inside(c.chart).replayQueue) void c.chart.replay.start({ from: shared().session!.clock - 1, beforeHistory: 'wait' });
  const tape = tapeOf(chart);
  if (tape.length) shared().bus.emit('replay:start', { cursorTime: tape[Math.max(0, shownOf(chart) - 1)]!.time, remaining: tape.length - shownOf(chart) });
}
