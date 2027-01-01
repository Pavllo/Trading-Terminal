// Order flow: the Footprint and TPO chart styles, and the indicators that look inside each candle.
import { registerChartType, registerNativeIndicator, registerRendererLayer, type InputSchema, type InputValue, type NativeIndicator, type NativeIndicatorContext, type NativeIndicatorOutput, type RendererLayerArgs } from '@luxalgo/vela/plugin';
import type { OHLCV } from '@luxalgo/vela';
import { addCandle, candleDelta, imbalances, letter, marketProfile, newFlow, rowHeight, valueArea, zScore, type Flow, type Profile } from '../shared/flow.ts';
import { toMt5 } from '../shared/frames.ts';
import { TF_SECONDS, isDateBased, type Bar, type Timeframe } from '../shared/protocol.ts';
import { app, plain } from './app.ts';
import { ICONS, svg } from './dom.ts';
import { begin } from './sky.ts';
import { FONT, alpha, legible, mix } from './theme.ts';
import { axisTime, fineCandles, finerThan, ticksOf } from './ticks.ts';

const GOOD = '#4db6a0', BAD = '#e2705f';
const short = (n: number) => { const a = Math.abs(n); return a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 10_000 ? `${(n / 1000).toFixed(0)}K` : a >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(Math.round(n)); };
const plus = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + short(Math.abs(n));
const cellOf = (canvas: HTMLCanvasElement) => app.ws?.cells().find((c) => c.host.contains(canvas));
const replaying = () => !!app.ws?.replay?.state.active;
const own = (b: OHLCV, tf: Timeframe): Bar => [app.market.toBroker(b.time, tf), b.open, b.high, b.low, b.close, b.volume ?? 0];

/** A round row height that is about this many pixels tall right now. */
function stepFor({ coords, scale, bounds }: RendererLayerArgs, digits: number, pixels: number, fixedPoints: number): number {
  const point = 10 ** -digits, mid = bounds.top + bounds.height / 2;
  return fixedPoints > 0 ? fixedPoints * point : rowHeight([Math.abs(coords.yToPrice(mid, scale, bounds) - coords.yToPrice(mid + pixels, scale, bounds))], point, 1);
}
function candle(ctx: CanvasRenderingContext2D, { coords, scale, bounds }: RendererLayerArgs, b: OHLCV, x: number, width: number, strength = 1): void {
  const up = b.close >= b.open, y = (p: number) => coords.priceToY(p, scale, bounds), top = y(Math.max(b.open, b.close)), bottom = y(Math.min(b.open, b.close));
  ctx.fillStyle = alpha(legible(up ? app.theme.up : app.theme.down, app.theme.ground), strength);
  ctx.fillRect(Math.round(x) - 0.5, y(b.high), 1, y(b.low) - y(b.high));
  ctx.fillRect(x - width / 2, top, width, Math.max(1, bottom - top));
}
const seen = ({ bars, coords }: RendererLayerArgs): [number, number] => { const r = coords.visibleLogicalRange(); return [Math.max(0, Math.floor(r.from)), Math.min(bars.length - 1, Math.ceil(r.to))]; };
function hint(ctx: CanvasRenderingContext2D, { bounds, coords }: RendererLayerArgs, text: string): void {
  ctx.font = `12px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 24, y = bounds.top + bounds.height - 30;
  ctx.fillStyle = mix(app.theme.ground, app.theme.text, 0.1);
  ctx.beginPath();
  ctx.roundRect(coords.width / 2 - w / 2, y - 13, w, 26, 6);
  ctx.fill();
  ctx.fillStyle = app.theme.text;
  ctx.fillText(text, coords.width / 2, y);
}

// Footprint

registerChartType({
  id: 'footprint', label: 'Footprint', icon: svg(ICONS.footprint), basePainting: 'none',
  settings: {
    title: 'Footprint',
    rows: [
      { kind: 'select', key: 'show', label: 'Numbers', defval: 'both', options: [{ value: 'both', label: 'Selling × buying' }, { value: 'delta', label: 'Difference' }, { value: 'total', label: 'Total' }] },
      { kind: 'number', key: 'points', label: 'Row height in points (0 = automatic)', defval: 0, min: 0, max: 10_000, step: 1 },
      { kind: 'number', key: 'ratio', label: 'Highlight when one side is this many times stronger', defval: 3, min: 1.5, max: 20, step: 0.5 },
      { kind: 'toggle', key: 'totals', label: 'Totals under each candle', defval: true },
    ],
  } as never,
});

registerRendererLayer({
  id: 'footprint', placement: 'above-data',
  create: () => {
    let canvas: HTMLCanvasElement, step = 0;
    const made = new Map<number, { key: string; flow: Flow }>();
    return {
      mount(c) { canvas = c; },
      priceStep: (args: RendererLayerArgs) => (args.priceStyle === 'footprint' && args.coords.pxPerBar() >= 44 && step ? step : null),
      render(args) {
        const { bars, coords, scale, bounds, priceStyle, settings } = args;
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds), cell = cellOf(canvas), i = cell && app.market.find(plain(cell.symbol)), tf = cell && toMt5(cell.timeframe);
        if (priceStyle !== 'footprint' || !i || !tf) { made.clear(); return ctx.restore(); }
        const [from, to] = seen(args), w = coords.pxPerBar(), { ground, text, accent } = app.theme, good = legible(GOOD, ground, 3), bad = legible(BAD, ground, 3);
        if (w < 44) {
          for (let n = from; n <= to; n++) candle(ctx, args, bars[n]!, coords.logicalToX(n), Math.max(1, w * 0.7));
          hint(ctx, args, 'Zoom in to see the footprint');
          return ctx.restore();
        }
        step = stepFor(args, i.info.digits, 15, Number(settings.points ?? 0));
        const store = ticksOf(i.id)!, show = String(settings.show ?? 'both'), ratio = Number(settings.ratio ?? 3), byCandle = TF_SECONDS[tf] >= TF_SECONDS.H4;
        let loading = false, estimated = byCandle;
        ctx.textBaseline = 'middle';
        for (let n = from; n <= to; n++) {
          const b = bars[n]!, x = coords.logicalToX(n), start = app.market.toBroker(b.time, tf), last = n === bars.length - 1;
          let flow: Flow | null = null;
          if (!byCandle && !(last && replaying())) {
            const got = store.between(start, start + TF_SECONDS[tf], step), key = `${got?.version}|${step}`, old = made.get(b.time);
            if (got) { flow = old?.key === key ? old.flow : got.flow; made.set(b.time, { key, flow }); } else if (!store.problem) loading = true;
          }
          candle(ctx, args, b, x - w * 0.44, 4);
          if (!flow?.rows.size) {
            if (!byCandle && loading && !store.problem) continue;
            // No ticks for this candle: share its volume out over its range.
            flow = made.get(-b.time)?.key === `${b.volume}|${step}|${b.close}` ? made.get(-b.time)!.flow : newFlow();
            if (!flow.rows.size) { addCandle(flow, own(b, tf), step, bars[n - 1]?.close ?? b.open); made.set(-b.time, { key: `${b.volume}|${step}|${b.close}`, flow }); }
            if (!last) estimated = true;
          }
          const area = valueArea(flow), strong = imbalances(flow, ratio), left = x - w * 0.4, width = w * 0.86;
          if (!area) continue;
          for (const [row, [up, down]] of flow.rows) {
            const y1 = coords.priceToY((row + 1) * step, scale, bounds), y2 = coords.priceToY(row * step, scale, bounds), h = y2 - y1;
            if (y2 < bounds.top || y1 > bounds.top + bounds.height) continue;
            const total = up + down, delta = up - down, color = delta >= 0 ? good : bad;
            ctx.fillStyle = alpha(color, 0.06 + 0.4 * (total / area.max) * Math.min(1, 0.35 + Math.abs(delta) / total));
            if (show === 'total') ctx.fillRect(left, y1 + 0.5, (width * total) / area.max, h - 1); else ctx.fillRect(left, y1 + 0.5, width, h - 1);
            if (row === area.poc) { ctx.strokeStyle = legible(accent, ground); ctx.lineWidth = 1; ctx.strokeRect(left + 0.5, y1 + 1, width - 1, h - 2); }
            if (h < 9) continue;
            const size = Math.min(11, h - 2), y = (y1 + y2) / 2 + 0.5;
            const say = (s: string, at: number, align: CanvasTextAlign, hot: string | null) => { ctx.font = `${hot ? '700' : '400'} ${size}px ${FONT}`; ctx.fillStyle = hot ?? text; ctx.textAlign = align; ctx.fillText(s, at, y, width / 2 - 4); };
            if (show === 'both' && w >= 60) { say(short(down), x - 1, 'right', strong.down.has(row) ? bad : null); say(short(up), x + 9, 'left', strong.up.has(row) ? good : null); }
            else say(show === 'total' ? short(total) : plus(delta), left + width - 4, 'right', show !== 'total' && (strong.up.has(row) || strong.down.has(row)) ? color : null);
          }
          if (settings.totals !== false) {
            const y = coords.priceToY((Math.min(...flow.rows.keys())) * step, scale, bounds) + 10, d = flow.up - flow.down;
            ctx.font = `600 11px ${FONT}`;
            ctx.textAlign = 'center';
            ctx.fillStyle = d >= 0 ? good : bad;
            ctx.fillText(plus(d), x + w * 0.03, y, w);
            ctx.font = `400 11px ${FONT}`;
            ctx.fillStyle = mix(text, ground, 0.35);
            ctx.fillText(short(flow.up + flow.down), x + w * 0.03, y + 13, w);
          }
        }
        if (made.size > 900) made.clear();
        if (loading) hint(ctx, args, 'Loading ticks…');
        else if (store.problem && !byCandle) hint(ctx, args, store.problem);
        else if (estimated) hint(ctx, args, byCandle ? 'Above one hour the footprint is estimated from the candles' : 'Some candles have no ticks and are estimated');
        ctx.restore();
      },
      destroy() {},
    };
  },
});

// Market profile (TPO)

registerChartType({
  id: 'tpo', label: 'TPO (market profile)', icon: svg(ICONS.tpo), basePainting: 'none',
  settings: {
    title: 'TPO',
    rows: [
      { kind: 'select', key: 'period', label: 'One letter is', defval: 'M30', options: [{ value: 'M15', label: '15 minutes' }, { value: 'M30', label: '30 minutes' }, { value: 'H1', label: '1 hour' }] },
      { kind: 'number', key: 'points', label: 'Row height in points (0 = automatic)', defval: 0, min: 0, max: 10_000, step: 1 },
      { kind: 'number', key: 'area', label: 'Value area %', defval: 70, min: 10, max: 95, step: 1 },
      { kind: 'toggle', key: 'letters', label: 'Letters when there is room', defval: true },
      { kind: 'toggle', key: 'candles', label: 'Candles behind the profile', defval: true },
    ],
  } as never,
});

registerRendererLayer({
  id: 'tpo', placement: 'above-data',
  create: () => {
    let canvas: HTMLCanvasElement, source: { key: string; from: ReturnType<typeof fineCandles> } | null = null, made: { key: string; list: Profile[] } = { key: '', list: [] };
    const end = () => { source?.from.end(); source = null; };
    return {
      mount(c) { canvas = c; },
      render(args) {
        const { bars, coords, scale, bounds, priceStyle, settings } = args;
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds), cell = cellOf(canvas), i = cell && app.market.find(plain(cell.symbol)), tf = cell && toMt5(cell.timeframe);
        if (priceStyle !== 'tpo' || !i || !tf || !bars.length) { end(); return ctx.restore(); }
        const [from, to] = seen(args), w = coords.pxPerBar(), { ground, text, accent } = app.theme, small = isDateBased(tf);
        if (!(to >= from)) return ctx.restore(); // scrolled past the candles
        if (small || settings.candles !== false) for (let n = from; n <= to; n++) candle(ctx, args, bars[n]!, coords.logicalToX(n), Math.max(1, w * 0.7), small ? 1 : 0.28);
        if (small) { hint(ctx, args, 'The market profile needs a timeframe below one day'); return ctx.restore(); }
        const period = String(settings.period ?? 'M30') as Timeframe, first = app.market.toBroker(bars[0]!.time, tf), wanted = Math.min(20_000, Math.ceil((app.market.brokerNow() - first) / TF_SECONDS[period])), key = `${i.id}|${period}|${Math.ceil(wanted / 2000)}`;
        if (source?.key !== key) { end(); source = { key, from: fineCandles(i.id, period, wanted, () => { made.key = ''; app.ws?.cells().find((c) => c.host.contains(canvas))?.chart.resize(); }) }; }
        // On a replayed chart the candles themselves say what is known so far.
        const past = replaying(), all = past ? bars.map((b) => own(b, tf)) : source.from.bars(), step = stepFor(args, i.info.digits, 12, Number(settings.points ?? 0));
        const begins = app.market.toBroker(bars[from]!.time, tf) - 86_400, ends = app.market.toBroker(bars[to]!.time, tf) + 86_400, share = Number(settings.area ?? 70) / 100, now = all.at(-1)?.[4];
        const id = [key, step, share, past, all.length, now, from, to].join();
        if (made.key !== id) made = { key: id, list: marketProfile(all.filter((b) => b[0] >= begins && b[0] <= ends), step, TF_SECONDS[period], share) };
        if (!all.length) hint(ctx, args, 'Loading…');
        for (const p of made.list) {
          const x0 = coords.timeToX(axisTime(p.from, tf)) - w / 2, x1 = coords.timeToX(axisTime(p.to, tf)) + w / 2;
          if (x1 < 0 || x0 > coords.width) continue;
          const most = Math.max(...[...p.letters.values()].map((l) => l.length)), size = Math.max(1.5, Math.min(12, (Math.max(x1 - x0, 30) - 10) / most));
          for (const [row, l] of p.letters) {
            const y1 = coords.priceToY((row + 1) * step, scale, bounds), y2 = coords.priceToY(row * step, scale, bounds), h = y2 - y1, inside = row >= p.low && row <= p.high, color = row === p.poc ? legible(accent, ground) : inside ? text : mix(text, ground, 0.55);
            if (y2 < bounds.top || y1 > bounds.top + bounds.height) continue;
            ctx.fillStyle = color;
            if (settings.letters !== false && size >= 7 && h >= 8) {
              ctx.font = `${row === p.poc ? '700' : '400'} ${Math.min(size + 2, h, 12)}px ${FONT}`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              l.forEach((n, k) => ctx.fillText(letter(n), x0 + 6 + (k + 0.5) * size, (y1 + y2) / 2 + 0.5));
            } else {
              ctx.fillStyle = alpha(color, inside ? 0.8 : 0.6);
              for (let k = 0; k < l.length; k++) ctx.fillRect(x0 + 6 + k * size, y1 + 0.5, Math.max(1, size - (size > 3 ? 1 : 0)), Math.max(1, h - 1));
            }
          }
          const y = (v: number) => coords.priceToY(v, scale, bounds), side = (price: number, dir: 1 | -1, color: string) => { ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(x0 + (dir > 0 ? 4 : 4), y(price)); ctx.lineTo(x0 - 2, y(price) - 4); ctx.lineTo(x0 - 2, y(price) + 4); ctx.fill(); };
          side(p.open, 1, text);
          side(p.close, 1, legible(p.close >= p.open ? GOOD : BAD, ground));
          ctx.strokeStyle = alpha(legible(accent, ground), 0.55);
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          for (const v of [(p.high + 1) * step, p.low * step]) { ctx.moveTo(x0, y(v)); ctx.lineTo(x1, y(v)); }
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      },
      destroy: end,
    };
  },
});

// Indicators

interface Inside { volume: number; delta: number; low: number; high: number; flow: Flow | null }
/** Finds the finer candles inside every candle of the chart, then lets each indicator draw its own picture. */
abstract class InsideCandles implements NativeIndicator {
  protected ctx!: NativeIndicatorContext;
  protected inputs: Record<string, InputValue> = {};
  private source: { key: string; from: ReturnType<typeof fineCandles> } | null = null;
  private timer = 0;
  private cost = 0;
  start(ctx: NativeIndicatorContext, inputs: Record<string, InputValue>): void { this.ctx = ctx; this.inputs = inputs; this.soon(); }
  onBars(): void { if (replaying() && this.source && this.cost < 4) this.compute(); else this.soon(); }
  onViewport(): void {}
  setInputs(inputs: Record<string, InputValue>): void { this.inputs = inputs; this.soon(); }
  suspend(): void { clearTimeout(this.timer); this.timer = 0; this.source?.from.end(); this.source = null; this.ctx.pushData(undefined); }
  resume(): void { this.soon(); }
  stop(): void { this.suspend(); }
  protected soon(): void { if (!this.timer) this.timer = window.setTimeout(() => { this.timer = 0; this.compute(); }, 80); }
  protected get tf(): Timeframe { return toMt5(this.ctx.timeframe) ?? 'M15'; }
  protected get digits(): number { return app.market.find(plain(this.ctx.symbol))?.info.digits ?? 5; }

  private compute(): void {
    const from = performance.now(), bars = this.ctx.bars(), tf = this.tf;
    if (!bars.length) return;
    const finer = finerThan(tf, bars.length), count = Math.ceil((TF_SECONDS[tf] / TF_SECONDS[finer]) * bars.length), key = `${this.ctx.symbol}|${finer}|${Math.ceil(count / 2000)}`;
    if (this.source?.key !== key) { this.source?.from.end(); this.source = { key, from: fineCandles(plain(this.ctx.symbol), finer, count, () => this.soon()) }; }
    this.draw(bars, tf, finer);
    this.cost = performance.now() - from;
  }
  /** The finer candles that belong to each candle. A candle without any stands for itself. */
  protected *inside(bars: readonly OHLCV[], tf: Timeframe): Generator<[index: number, parts: Bar[], before: number]> {
    const all = this.source!.from.bars(), past = replaying();
    let k = 0, before = bars[0]!.open;
    for (let n = 0; n < bars.length; n++) {
      const from = bars[n]!.time, to = bars[n + 1]?.time ?? Infinity, parts: Bar[] = [];
      while (k < all.length && axisTime(all[k]![0], tf) < from) k++;
      while (k < all.length && axisTime(all[k]![0], tf) < to) parts.push(all[k++]!);
      yield [n, parts.length && !(past && n === bars.length - 1) ? parts : [own(bars[n]!, tf)], before];
      before = bars[n]!.close;
    }
  }
  protected deltas(bars: readonly OHLCV[], tf: Timeframe): Inside[] {
    const out: Inside[] = [];
    for (const [, parts, before] of this.inside(bars, tf)) {
      let delta = 0, volume = 0, low = 0, high = 0, last = before;
      for (const p of parts) { delta += candleDelta(p, last); volume += p[5]; last = p[4]; low = Math.min(low, delta); high = Math.max(high, delta); }
      out.push({ volume, delta, low, high, flow: null });
    }
    return out;
  }
  protected abstract draw(bars: readonly OHLCV[], tf: Timeframe, finer: Timeframe): void;
}
const day = (b: OHLCV, tf: Timeframe) => Math.floor(app.market.toBroker(b.time, tf) / 86_400), week = (d: number) => Math.floor((d + 3) / 7);
const colors = (inputs: Record<string, InputValue>) => ({ up: String(inputs.up ?? GOOD).slice(0, 7), down: String(inputs.down ?? BAD).slice(0, 7) });
const COLORS: InputSchema[] = [{ key: 'up', title: 'Buying', type: 'color', defval: GOOD, inline: 'c' }, { key: 'down', title: 'Selling', type: 'color', defval: BAD, inline: 'c' }];
function add(type: string, title: string, shortTitle: string, pane: 'price' | 'new', inputs: InputSchema[], create: () => NativeIndicator, extra: object = {}): void {
  registerNativeIndicator({ type, title, shortTitle, paneHint: pane, overlay: pane === 'price', inputsSchema: () => inputs, defaultInputs: () => Object.fromEntries(inputs.map((i) => [i.key, i.defval as InputValue])), create, ...extra });
}

class Delta extends InsideCandles {
  protected draw(bars: readonly OHLCV[], tf: Timeframe): void {
    const c = colors(this.inputs), share = !!this.inputs.share, list = this.deltas(bars, tf);
    this.ctx.emit({ series: [{ kind: 'columns', id: 'delta', title: share ? 'Delta %' : 'Delta', paneId: '', style: { color: c.up, width: 1, lineStyle: 'solid', base: 0 }, points: list.map((d, n) => ({ time: bars[n]!.time, value: share ? (d.volume ? (d.delta / d.volume) * 100 : 0) : d.delta, color: d.delta >= 0 ? c.up : c.down })) }] });
  }
}
add('pulse.delta', 'Volume Delta', 'Delta', 'new', [{ key: 'share', title: 'As a share of the volume, in %', type: 'bool', defval: false }, ...COLORS], () => new Delta());

class Cumulative extends InsideCandles {
  protected draw(bars: readonly OHLCV[], tf: Timeframe): void {
    const c = colors(this.inputs), reset = String(this.inputs.reset), list = this.deltas(bars, tf), line = this.inputs.look === 'Line';
    let sum = 0, period = NaN;
    const candles = list.map((d, n): OHLCV => {
      const today = day(bars[n]!, tf), now = reset === 'Every day' ? today : reset === 'Every week' ? week(today) : 0;
      if (now !== period) { sum = 0; period = now; }
      const open = sum;
      sum += d.delta;
      return { time: bars[n]!.time, open, high: Math.max(open + d.high, open, sum), low: Math.min(open + d.low, open, sum), close: sum };
    });
    const base = { id: 'cvd', title: 'CVD', paneId: '' };
    this.ctx.emit({ series: [line ? { ...base, kind: 'line', style: { color: c.up, width: 2, lineStyle: 'solid' }, points: candles.map((b) => ({ time: b.time, value: b.close })) }
      : { ...base, kind: 'candle', bars: candles, style: { up: c.up, down: c.down, wickUp: c.up, wickDown: c.down, borderUp: c.up, borderDown: c.down } }] });
  }
}
add('pulse.cvd', 'Cumulative Volume Delta (CVD)', 'CVD', 'new', [
  { key: 'reset', title: 'Start again', type: 'string', defval: 'Every day', options: ['Every day', 'Every week', 'Never'] }, { key: 'look', title: 'Look', type: 'string', defval: 'Candles', options: ['Candles', 'Line'] }, ...COLORS,
], () => new Cumulative());

class Bubbles extends InsideCandles {
  protected draw(bars: readonly OHLCV[], tf: Timeframe): void {
    const c = colors(this.inputs), least = Number(this.inputs.least), length = Number(this.inputs.length), list = this.deltas(bars, tf), volumes = list.map((d) => d.volume);
    const found = list.flatMap((d, n) => { const z = zScore(volumes, n, length), b = bars[n]!; return z >= least ? [{ time: b.time, price: (b.high + b.low + b.close) / 3, size: z, up: d.delta >= 0, volume: d.volume }] : []; });
    this.ctx.pushData({ found, ...c, labels: !!this.inputs.labels, least });
    this.ctx.emit({});
  }
}
add('pulse.bubbles', 'Volume Bubbles', 'Bubbles', 'price', [
  { key: 'least', title: 'Only volume this far above normal (standard deviations)', type: 'float', defval: 2.5, min: 0.5, max: 10, step: 0.5 }, { key: 'length', title: 'Normal is the average of this many candles', type: 'int', defval: 60, min: 10, max: 500 },
  { key: 'labels', title: 'Volume next to large bubbles', type: 'bool', defval: true }, ...COLORS,
], () => new Bubbles());
registerRendererLayer({
  id: 'pulse.bubbles', placement: 'above-data',
  create: () => {
    let canvas: HTMLCanvasElement;
    return {
      mount(c) { canvas = c; },
      render(args) {
        const data = args.data as { found: { time: number; price: number; size: number; up: boolean; volume: number }[]; up: string; down: string; labels: boolean; least: number } | undefined, { coords, scale, bounds } = args;
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds);
        for (const b of data?.found ?? []) {
          const x = coords.timeToX(b.time), r = Math.min(34, 5 + 4.5 * Math.sqrt(b.size - data!.least + 0.4));
          if (x < -40 || x > coords.width + 40) continue;
          const y = coords.priceToY(b.price, scale, bounds), color = legible(b.up ? data!.up : data!.down, app.theme.ground);
          ctx.fillStyle = alpha(color, 0.28);
          ctx.strokeStyle = color;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          if (data!.labels && r > 13) { ctx.font = `600 10px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = app.theme.text; ctx.fillText(short(b.volume), x, y); }
        }
        ctx.restore();
      },
      destroy() {},
    };
  },
});

interface Shown { from: number; to: number; step: number; flow: Flow; poc: number; high: number; low: number; max: number }
class Profiles extends InsideCandles {
  protected draw(bars: readonly OHLCV[], tf: Timeframe): void {
    const period = String(this.inputs.period ?? 'Rolling'), rows = Number(this.inputs.rows), share = Number(this.inputs.area) / 100, length = Number(this.inputs.length ?? 0), groups = new Map<number, number[]>();
    const months = (d: number) => { const t = new Date(d * 86_400_000); return t.getUTCFullYear() * 12 + t.getUTCMonth(); };
    bars.forEach((b, n) => { const d = day(b, tf), key = period === 'Every day' ? d : period === 'Every week' ? week(d) : period === 'Every month' ? months(d) : 0; if (period === 'Rolling' && n < bars.length - length) return; const g = groups.get(key); if (g) g.push(n); else groups.set(key, [n]); });
    const point = 10 ** -this.digits, target = new Map<number, Shown>(), list: Shown[] = [];
    for (const g of [...groups.values()].slice(-Number(this.inputs.count ?? 1))) {
      const high = Math.max(...g.map((n) => bars[n]!.high)), low = Math.min(...g.map((n) => bars[n]!.low)), s: Shown = { from: bars[g[0]!]!.time, to: bars[g.at(-1)!]!.time, step: rowHeight([high - low], point, rows), flow: newFlow(), poc: 0, high: 0, low: 0, max: 0 };
      list.push(s);
      for (const n of g) target.set(n, s);
    }
    for (const [n, parts, before] of this.inside(bars, tf)) { const s = target.get(n); if (!s) continue; let last = before; for (const p of parts) { addCandle(s.flow, p, s.step, last); last = p[4]; } }
    for (const s of list) { const v = valueArea(s.flow, share); if (v) Object.assign(s, { poc: v.poc, high: v.high, low: v.low, max: v.max }); }
    this.ctx.pushData({ list: list.filter((s) => s.max), ...colors(this.inputs), width: Number(this.inputs.width) / 100, right: period === 'Rolling', lines: !!this.inputs.lines, extend: !!this.inputs.extend, split: !!this.inputs.split });
    this.ctx.emit({});
  }
}
const PROFILE: InputSchema[] = [
  { key: 'rows', title: 'Rows', type: 'int', defval: 50, min: 10, max: 300 }, { key: 'area', title: 'Value area %', type: 'int', defval: 70, min: 10, max: 95 },
  { key: 'width', title: 'Width in % of the room', type: 'int', defval: 40, min: 5, max: 100 }, { key: 'split', title: 'Buying and selling in different colours', type: 'bool', defval: true }, { key: 'lines', title: 'Lines at the busiest price and the value area', type: 'bool', defval: true }, ...COLORS,
];
add('pulse.sessions', 'Session Volume Profile', 'Session profile', 'price', [{ key: 'period', title: 'A new profile', type: 'string', defval: 'Every day', options: ['Every day', 'Every week', 'Every month'] }, { key: 'count', title: 'Profiles to show', type: 'int', defval: 10, min: 1, max: 100 }, { key: 'extend', title: 'Extend busiest prices until they are touched again', type: 'bool', defval: false }, ...PROFILE], () => new Profiles());
add('pulse.rolling', 'Rolling Volume Profile', 'Rolling profile', 'price', [{ key: 'length', title: 'Last candles', type: 'int', defval: 200, min: 10, max: 5000 }, ...PROFILE.map((i) => (i.key === 'width' ? { ...i, defval: 22 } : i))], () => new Profiles());
for (const id of ['pulse.sessions', 'pulse.rolling']) registerRendererLayer({
  id, placement: 'below-data',
  create: () => {
    let canvas: HTMLCanvasElement;
    return {
      mount(c) { canvas = c; },
      render(args) {
        const data = args.data as { list: Shown[]; up: string; down: string; width: number; right: boolean; lines: boolean; extend: boolean; split: boolean } | undefined, { coords, scale, bounds, bars } = args, { ground, accent, text } = app.theme;
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds), half = coords.pxPerBar() / 2;
        for (const p of data?.list ?? []) {
          const x0 = coords.timeToX(p.from) - half, x1 = data!.right ? coords.width : coords.timeToX(p.to) + half, room = data!.right ? coords.width : Math.max(20, x1 - x0);
          if (!data!.right && (x1 < 0 || x0 > coords.width)) continue;
          for (const [row, [up, down]] of p.flow.rows) {
            const y1 = coords.priceToY((row + 1) * p.step, scale, bounds), h = coords.priceToY(row * p.step, scale, bounds) - y1;
            if (y1 + h < bounds.top || y1 > bounds.top + bounds.height) continue;
            const total = ((up + down) / p.max) * room * data!.width, buy = (up / (up + down)) * total, a = row >= p.low && row <= p.high ? 0.5 : 0.22, at = (offset: number, w: number) => ctx.fillRect(data!.right ? x1 - offset - w : x0 + offset, y1 + (h > 2.5 ? 0.5 : 0), w, Math.max(1, h - (h > 2.5 ? 1 : 0)));
            if (data!.split) { ctx.fillStyle = alpha(data!.up, a); at(0, buy); ctx.fillStyle = alpha(data!.down, a); at(buy, total - buy); } else { ctx.fillStyle = alpha(text, a * 0.7); at(0, total); }
          }
          if (!data!.lines) continue;
          const line = (price: number, color: string, dash: number[], to = x1) => { const y = Math.round(coords.priceToY(price, scale, bounds)) + 0.5; ctx.strokeStyle = color; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(data!.right ? coords.timeToX(p.from) - half : x0, y); ctx.lineTo(to, y); ctx.stroke(); }, busy = (p.poc + 0.5) * p.step;
          const touched = data!.extend ? bars.find((b) => b.time > p.to && b.low <= busy && b.high >= busy) : undefined;
          line(busy, legible(accent, ground), [], data!.extend ? (touched ? coords.timeToX(touched.time) : coords.width) : x1);
          line((p.high + 1) * p.step, alpha(text, 0.45), [4, 4]);
          line(p.low * p.step, alpha(text, 0.45), [4, 4]);
          ctx.setLineDash([]);
        }
        ctx.restore();
      },
      destroy() {},
    };
  },
});

const STATS = [['volume', 'Volume'], ['delta', 'Delta'], ['share', 'Delta %'], ['cvd', 'CVD today'], ['range', 'Range'], ['speed', 'Per minute']] as const;
class Statistics extends InsideCandles {
  protected draw(bars: readonly OHLCV[], tf: Timeframe): void {
    const list = this.deltas(bars, tf), pip = 10 ** -this.digits * (this.digits % 2 ? 10 : 1), minutes = TF_SECONDS[tf] / 60, rows = STATS.filter(([k]) => this.inputs[k]);
    let sum = 0, last = NaN;
    const columns = list.map((d, n) => {
      const today = day(bars[n]!, tf), b = bars[n]!;
      if (today !== last) { sum = 0; last = today; }
      sum += d.delta;
      const v = { volume: d.volume, delta: d.delta, share: d.volume ? (d.delta / d.volume) * 100 : 0, cvd: sum, range: (b.high - b.low) / pip, speed: d.volume / minutes };
      return { time: b.time, values: rows.map(([k]) => v[k]) };
    });
    this.ctx.pushData({ keys: rows.map(([k]) => k), columns, ...colors(this.inputs) });
    this.ctx.emit({ paneAxis: { bands: rows.map(([, label], i) => ({ frac: (i + 0.5) / rows.length, label })) } } as NativeIndicatorOutput);
  }
}
add('pulse.stats', 'Bar Statistics', 'Bar stats', 'new', [...STATS.map(([key, title], i): InputSchema => ({ key, title, type: 'bool', defval: i < 4 })), ...COLORS], () => new Statistics());
registerRendererLayer({
  id: 'pulse.stats', placement: 'above-data',
  create: () => {
    let canvas: HTMLCanvasElement;
    return {
      mount(c) { canvas = c; },
      render(args) {
        const data = args.data as { keys: string[]; columns: { time: number; values: number[] }[]; up: string; down: string } | undefined, { coords, bounds } = args, { text, ground } = app.theme;
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds), w = coords.pxPerBar();
        const shown = (data?.columns ?? []).filter((c) => { const x = coords.timeToX(c.time); return x > -w && x < coords.width + w; }), h = bounds.height / Math.max(1, data?.keys.length ?? 1);
        data?.keys.forEach((k, i) => {
          const most = Math.max(...shown.map((c) => Math.abs(c.values[i]!)), 1e-9), two = k === 'delta' || k === 'share' || k === 'cvd';
          for (const c of shown) {
            const v = c.values[i]!, x = coords.timeToX(c.time), y = bounds.top + i * h;
            ctx.fillStyle = alpha(two ? (v >= 0 ? data.up : data.down) : text, 0.05 + (two ? 0.5 : 0.28) * (Math.abs(v) / most));
            ctx.fillRect(x - w / 2 + 0.5, y + 0.5, Math.max(1, w - 1), h - 1);
            if (w < 34 || h < 11) continue;
            ctx.font = `${Math.min(11, h - 2)}px ${FONT}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = legible(text, ground, 4);
            ctx.fillText(k === 'share' ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(0)}%` : k === 'range' ? v.toFixed(1) : two ? plus(v) : short(v), x, y + h / 2, w - 4);
          }
        });
        ctx.restore();
      },
      destroy() {},
    };
  },
});
