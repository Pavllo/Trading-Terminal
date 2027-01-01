// Lazy Levels with its zigzag, as an indicator with its own settings.
import { registerNativeIndicator, registerRendererLayer, type InputSchema, type InputValue, type NativeIndicator, type NativeIndicatorContext } from '@luxalgo/vela/plugin';
import type { OHLCV } from '@luxalgo/vela';
import { LADDER, LAZY_DEFAULTS, PINE_SECONDS, buildLevels, zigzag, type LazyOptions, type Level, type ZigzagPoint } from '../shared/lazy.ts';
import { toMt5 } from '../shared/frames.ts';
import { isDateBased, type Bar, type Timeframe } from '../shared/protocol.ts';
import { brokerToUtc } from '../shared/time.ts';
import { app, plain } from './app.ts';
import { wantLadder } from './ladder.ts';
import { begin } from './sky.ts';
import { alpha, legible, mix } from './theme.ts';

const D = LAZY_DEFAULTS;
const flag = (key: string, title: string, defval: boolean, group: string, extra = {}): InputSchema => ({ key, title, type: 'bool', defval, group, ...extra });
const count = (key: string, title: string, defval: number, min: number, max: number, group: string, step = 1, extra = {}): InputSchema =>
  ({ key, title, type: step < 1 ? 'float' : 'int', defval, min, max, step, group, ...extra });
const color = (key: string, title: string, defval: string, group: string): InputSchema => ({ key, title, type: 'color', defval, group });

/** The same inputs as the TradingView script, with its defaults. */
const INPUTS: InputSchema[] = [
  ...LADDER.flatMap((tf, i) => [
    flag(`on${tf}`, tf, D.ladder[i]!.on, 'Timeframes', { inline: tf }),
    count(`n${tf}`, 'candles each side', D.ladder[i]!.n, 1, 5, 'Timeframes', 1, { inline: tf }),
  ]),
  count('maxPer', 'Levels per side and timeframe', D.maxPer, 1, 3, 'Levels'),
  count('minDegree', 'Smallest swing degree shown', D.minDegree, 1, 3, 'Levels'),
  count('mergePct', 'Merge levels within (%)', D.mergePct, 0, 2, 'Levels', 0.05),
  count('snapPct', 'Move a level to a new swing within (%)', D.snapPct, 0, 1, 'Levels', 0.05),
  flag('originsOnly', 'Trend origins only', D.originsOnly, 'Levels'),
  flag('hideLower', 'Hide timeframes below the chart’s own', D.hideLower, 'Levels'),
  flag('pairColors', 'One color per pair of levels', D.pairColors, 'Look'),
  color('degree1', 'Color of degree 1', D.degreeColors[0], 'Look'), color('degree2', 'Color of degree 2', D.degreeColors[1], 'Look'), color('degree3', 'Color of degree 3', D.degreeColors[2], 'Look'),
  flag('dottedWhenTested', 'Dotted after the first test', D.dottedWhenTested, 'Look'),
  count('fadeTests', 'Fade after this many tests', D.fadeTests, 2, 9, 'Look'),
  count('fadeFlips', 'Fade after this many role reversals', D.fadeFlips, 2, 9, 'Look'),
  count('labelOffset', 'Label distance (candles)', D.labelOffset, 1, 60, 'Look'),
  count('labelSize', 'Label size', D.labelSize, 8, 16, 'Look'),
  flag('zzLine', 'Zigzag line', D.zzLine, 'Zigzag'), flag('zzLabels', 'HH, HL, LH and LL labels', D.zzLabels, 'Zigzag'),
  color('zzColor', 'Zigzag color', D.zzColor, 'Zigzag'),
  count('swingN', 'Candles on each side of a swing', D.swingN, 1, 5, 'Zigzag'), count('zzCount', 'Swings shown', D.zzCount, 2, 13, 'Zigzag'),
  count('lookback', 'Candles analysed per timeframe', D.lookback, 300, 1400, 'History', 100),
  count('swingCap', 'Swings kept per timeframe', D.swingCap, 40, 300, 'History', 10),
];
function toOptions(v: Record<string, InputValue>): LazyOptions {
  const hex = (key: string, fallback: string) => (/^#[0-9a-f]{6}/i.test(String(v[key])) ? String(v[key]).slice(0, 7) : fallback);
  const o = structuredClone(D) as unknown as Record<string, unknown>;
  for (const i of INPUTS) if (i.key in D && v[i.key] !== undefined) o[i.key] = i.type === 'color' ? hex(i.key, String(i.defval)) : v[i.key];
  o.ladder = LADDER.map((tf, i) => ({ on: !!(v[`on${tf}`] ?? D.ladder[i]!.on), n: Number(v[`n${tf}`] ?? D.ladder[i]!.n) }));
  o.degreeColors = [hex('degree1', D.degreeColors[0]), hex('degree2', D.degreeColors[1]), hex('degree3', D.degreeColors[2])];
  return o as unknown as LazyOptions;
}

interface Drawn { levels: (Level & { at: number })[]; points: (ZigzagPoint & { at: number })[]; look: { line: boolean; labels: boolean; color: string; offset: number; size: number } }

class LazyLevels implements NativeIndicator {
  private ctx!: NativeIndicatorContext;
  private o: LazyOptions = D;
  private ladder: ReturnType<typeof wantLadder> | null = null;
  private timer = 0;
  private cost = 0;

  start(ctx: NativeIndicatorContext, inputs: Record<string, InputValue>): void {
    this.ctx = ctx;
    this.o = toOptions(inputs);
    this.reload();
  }
  private get tf(): Timeframe | null { return toMt5(this.ctx.timeframe); }
  private frames(): Timeframe[] {
    const own = this.tf;
    return own ? LADDER.filter((tf, i) => this.o.ladder[i]!.on && (!this.o.hideLower || PINE_SECONDS[tf] >= PINE_SECONDS[own])) : [];
  }
  private reload(): void {
    this.ladder?.end();
    this.ladder = wantLadder(plain(this.ctx.symbol), this.frames(), this.o.lookback, () => this.soon());
    this.soon();
  }
  private soon(): void {
    if (!this.timer) this.timer = window.setTimeout(() => { this.timer = 0; this.compute(); }, 60);
  }
  private compute(): void {
    const from = performance.now();
    const own = this.tf, candles = this.ctx.bars(), market = app.market;
    const last = candles.at(-1);
    if (!own || !last || !this.ladder) return;
    const bars = candles.slice(-1500).map((b: OHLCV): Bar => [market.toBroker(b.time, own), b.open, b.high, b.low, b.close, b.volume ?? 0]);
    const digits = market.find(this.ctx.symbol)?.info.digits ?? 5;
    // While history is replayed, nothing after the replayed moment may be known.
    const replayed = app.ws?.replay?.state.active ? bars.at(-1)![0] : null;
    const now = replayed ?? market.brokerNow();
    const frames = this.frames();
    const rungs = LADDER.map((tf) => {
      if (!frames.includes(tf)) return null;
      const rung = this.ladder!.rung(tf, last.close, now, this.o);
      if (!rung || replayed === null) return rung;
      const seen = rung.bars.filter((b) => b[0] <= replayed);
      return { ...rung, bars: seen, swings: { ...rung.swings, list: rung.swings.list.filter((s) => s.time + PINE_SECONDS[tf] * (rung.n + 1) <= replayed) } };
    });
    const at = (t: number) => (isDateBased(own) ? t : brokerToUtc(market.rule, t)) * 1000;
    const data: Drawn = {
      levels: buildLevels(rungs, last.close, digits, this.o, (t) => brokerToUtc(market.rule, t)).map((l) => ({ ...l, at: at(l.time) })),
      points: this.o.zzLine || this.o.zzLabels ? zigzag(bars, own, now, this.o).map((p) => ({ ...p, at: at(p.time) })) : [],
      look: { line: this.o.zzLine, labels: this.o.zzLabels, color: this.o.zzColor, offset: this.o.labelOffset, size: this.o.labelSize },
    };
    this.ctx.pushData(data);
    this.ctx.emit({});
    this.cost = performance.now() - from;
  }
  /** In a replay the levels move with every candle, so they are not gathered up first. */
  onBars(): void { if (app.ws?.replay?.state.active && this.cost < 4) this.compute(); else this.soon(); }
  onViewport(): void {}
  setInputs(inputs: Record<string, InputValue>): void { this.o = toOptions(inputs); this.reload(); }
  suspend(): void { this.ladder?.end(); this.ladder = null; this.ctx.pushData(undefined); }
  resume(): void { this.reload(); }
  stop(): void { clearTimeout(this.timer); this.timer = 0; this.suspend(); }
}

registerNativeIndicator({
  type: 'pulse.lazy', title: 'Lazy Levels', shortTitle: 'Lazy Levels', paneHint: 'price', overlay: true,
  inputsSchema: () => INPUTS,
  defaultInputs: () => Object.fromEntries(INPUTS.map((i) => [i.key, i.defval])),
  create: () => new LazyLevels(),
});

/** Below this width in pixels, level labels are cut to timeframe and price. */
const NARROW = 520;
/** And below this, the HH and LL of the zigzag would only cover the candles. */
const TINY = 300;

registerRendererLayer({
  id: 'pulse.lazy', placement: 'above-data', repaintOnCursor: true,
  create: () => {
    let canvas: HTMLCanvasElement;
    return {
      mount(c) { canvas = c; },
      render(args) {
        canvas.getContext('2d')!.save();
        const { coords, bounds, scale, cursor, bars } = args, { width } = coords, ctx = begin(canvas, args, bounds);
        const data = args.data as Drawn | undefined;
        if (!data || !bars.length) return ctx.restore();
        const { ground, text: ink } = app.theme, { size } = data.look, row = size * 1.25;
        const top = bounds.top, bottom = bounds.top + bounds.height;
        const y = (p: number) => coords.priceToY(p, scale, bounds);
        const x = (t: number) => coords.logicalToX(Math.max(0, Math.floor(coords.timeToLogical(t) + 1e-6)));
        const write = (t: string, tx: number, ty: number, c: string) => {
          ctx.lineWidth = 3;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = alpha(ground, 0.8);
          ctx.strokeText(t, tx, ty);
          ctx.fillStyle = c;
          ctx.fillText(t, tx, ty);
        };
        ctx.textBaseline = 'middle';

        // Labels that would overlap move one line up or down, then to the next column.
        ctx.font = `${size}px system-ui, sans-serif`;
        const newest = coords.logicalToX(bars.length - 1);
        const visible = data.levels.flatMap((level) => {
          const ly = y(level.price), from = x(level.at);
          const text = width < NARROW || newest > width ? level.short : level.text;
          return ly < top || ly > bottom || from >= width ? [] : [{ level, y: ly, from, text, w: ctx.measureText(text).width }];
        });
        const boxes: { x: number; y: number; w: number }[] = [];
        for (const v of visible) {
          let at = { x: 0, y: v.y, w: v.w };
          for (let column = 0; ; ) {
            const free = [0, -row, row].map((dy) => ({ x: column, y: v.y + dy, w: v.w }))
              .find((c) => c.y > top + row / 2 && c.y < bottom - row / 2 && !boxes.some((b) => Math.abs(b.y - c.y) < row - 0.5 && c.x < b.x + b.w + 12 && b.x < c.x + c.w + 12));
            if (free) { at = free; break; }
            const next = Math.min(...boxes.map((b) => b.x + b.w + 14).filter((right) => right > column));
            if (!Number.isFinite(next)) break;
            column = next;
          }
          boxes.push(at);
        }
        // Right of the last candle when there is room, otherwise against the edge of the chart.
        const extent = Math.max(0, ...boxes.map((b) => b.x + b.w));
        const left = Math.min(newest + Math.min(data.look.offset * coords.pxPerBar(), width * 0.12), width - extent - 6);
        let tip: { text: string; x: number; y: number } | null = null;

        visible.forEach(({ level, y: ly, from, text }, i) => {
          const box = boxes[i]!, end = Math.max(left, 0) + box.x, c = legible(level.color, ground);
          ctx.strokeStyle = alpha(c, level.alpha);
          ctx.lineWidth = level.width;
          ctx.setLineDash(level.dotted ? [level.width, level.width * 2 + 1] : []);
          ctx.beginPath();
          ctx.moveTo(Math.max(0, from), ly);
          ctx.lineTo(end - (box.y === ly ? 4 : 12), ly);
          if (box.y !== ly) ctx.lineTo(end - 4, box.y);
          ctx.stroke();
          ctx.setLineDash([]);
          write(text, end, box.y, alpha(c, level.textAlpha));
          if (cursor && cursor.x >= end - 4 && cursor.x <= end + box.w + 4 && Math.abs(cursor.y - box.y) <= size * 0.7) tip = { text: level.tip, x: end, y: box.y };
        });

        if (data.look.line && data.points.length > 1) {
          ctx.strokeStyle = alpha(legible(data.look.color, ground), 0.8);
          ctx.lineWidth = 1;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          for (const p of data.points) ctx.lineTo(x(p.at), y(p.price));
          ctx.stroke();
        }
        if (data.look.labels && width >= TINY) {
          ctx.font = '10px system-ui, sans-serif';
          ctx.textAlign = 'center';
          for (const p of data.points) if (p.label) write(p.label, x(p.at), y(p.price) - p.side * 12, mix(ground, ink, 0.62));
          ctx.textAlign = 'left';
        }
        if (tip) drawTip(ctx, tip, width, top);
        ctx.restore();
      },
    };
  },
});

export function drawTip(ctx: CanvasRenderingContext2D, tip: { text: string; x: number; y: number }, width: number, top: number): void {
  const { ground, text } = app.theme;
  ctx.font = '12px system-ui, sans-serif';
  const w = ctx.measureText(tip.text).width + 16, x = Math.max(6, Math.min(width - w - 6, tip.x)), y = tip.y - 34 < top ? tip.y + 12 : tip.y - 34;
  ctx.fillStyle = mix(ground, text, 0.12);
  ctx.strokeStyle = mix(ground, text, 0.25);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, w, 24, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = text;
  ctx.textBaseline = 'middle';
  ctx.fillText(tip.text, x + 8, y + 12.5);
}
