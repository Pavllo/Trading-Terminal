// Two things painted behind and around the candles: the starry sky, and Lazy Levels with their zigzag.
import type { IChartApiBase, IPrimitivePaneView, ISeriesPrimitive, Logical, PrimitiveHoveredItem, SeriesAttachedParameter, UTCTimestamp } from 'lightweight-charts';
import { indexAt } from '../shared/bars.ts';
import type { Level, ZigzagPoint } from '../shared/lazy.ts';
import type { Bar } from '../shared/protocol.ts';
import { COLUMNS, ROWS, stars, type Sky, type Star } from '../shared/sky.ts';
import { alpha, legible, type Paint } from './theme.ts';

export type Host = SeriesAttachedParameter<UTCTimestamp>;

/** Position of candle 0 and the distance between candles, in pixels. The library only maps whole candles. */
export function candleScale(chart: Pick<IChartApiBase<UTCTimestamp>, 'timeScale'> | undefined): [origin: number, step: number] | null {
  const ts = chart?.timeScale();
  const x0 = ts?.logicalToCoordinate(0 as Logical);
  const x1 = ts?.logicalToCoordinate(1 as Logical);
  return x0 == null || x1 == null || x0 === x1 ? null : [x0, x1 - x0];
}

abstract class Layer implements ISeriesPrimitive<UTCTimestamp> {
  protected host: Host | null = null;
  protected bars: readonly Bar[] = [];
  private readonly views: IPrimitivePaneView[];
  constructor(order: 'bottom' | 'normal') {
    this.views = [{
      zOrder: () => order,
      renderer: () => ({ draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.save();
        this.paint(context, mediaSize.width, mediaSize.height);
        context.restore();
      }) }),
    }];
  }
  attached(host: Host): void { this.host = host; }
  detached(): void { this.host = null; }
  paneViews() { return this.views; }
  setBars(bars: readonly Bar[]): void { this.bars = bars; }
  protected y(price: number): number | null { return this.host?.series.priceToCoordinate(price) ?? null; }
  protected abstract paint(ctx: CanvasRenderingContext2D, width: number, height: number): void;
}

const STAR_RADIUS = [2, 3, 4.2, 6] as const;
const DOT_RADIUS = [0.6, 0.95] as const;

export class SkyLayer extends Layer {
  private sky: Sky | null = null;
  private made: { key: string; list: Star[] } = { key: '', list: [] };
  constructor() { super('bottom'); }

  setSky(sky: Sky): void {
    this.sky = sky;
    this.host?.requestUpdate();
  }

  protected paint(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    if (!this.sky?.on) return;
    // The script's 64 by 36 grid suits a full window. Smaller charts get fewer cells, not smaller ones.
    const columns = Math.max(10, Math.min(COLUMNS, Math.round(width / 20))), rows = Math.max(8, Math.min(ROWS, Math.round(height / 18)));
    const key = JSON.stringify([this.sky, columns, rows]);
    if (key !== this.made.key) this.made = { key, list: stars(this.sky, columns, rows) };
    const w = width / columns, h = height / rows;
    const taken = this.candleRows(columns, rows, w, h);

    ctx.lineWidth = 0.8;
    for (const s of this.made.list) {
      const hidden = taken[s.col];
      if (hidden && s.row >= hidden[0] && s.row <= hidden[1]) continue;
      const r = s.shape === 'dot' ? DOT_RADIUS[s.size as 0 | 1] : STAR_RADIUS[s.size as 0 | 1 | 2 | 3];
      const x = s.col * w + r + s.dx * (w - 2 * r), y = s.row * h + r + s.dy * (h - 2 * r);
      ctx.fillStyle = ctx.strokeStyle = alpha(s.color, s.alpha);
      ctx.beginPath();
      if (s.shape === 'dot') ctx.arc(x, y, r, 0, Math.PI * 2);
      else {
        ctx.moveTo(x, y - r);
        for (const [cx, cy, ex, ey] of [[1, -1, 1, 0], [1, 1, 0, 1], [-1, 1, -1, 0], [-1, -1, 0, -1]] as const) {
          ctx.quadraticCurveTo(x + cx * r * 0.14, y + cy * r * 0.14, x + ex * r, y + ey * r);
        }
      }
      if (s.shape === 'hollow') ctx.stroke(); else ctx.fill();
    }
  }

  /** Per column, the first and last row that candles cover, with one cell of clearance all round. */
  private candleRows(columns: number, rows: number, w: number, h: number): ([number, number] | null)[] {
    const spans: ([number, number] | null)[] = Array(columns).fill(null);
    const s = candleScale(this.host?.chart);
    if (!s || !this.bars.length) return spans;
    const from = Math.max(0, Math.floor(-s[0] / s[1])), to = Math.min(this.bars.length - 1, Math.ceil((columns * w - s[0]) / s[1]));
    for (let i = from; i <= to; i++) {
      const top = this.y(this.bars[i]![2]), bottom = this.y(this.bars[i]![3]);
      if (top === null || bottom === null) continue;
      const x = s[0] + i * s[1];
      const first = Math.max(0, Math.floor((x - s[1] / 2) / w)), last = Math.min(columns - 1, Math.floor((x + s[1] / 2) / w));
      for (let c = first; c <= last; c++) {
        const span = spans[c];
        spans[c] = span ? [Math.min(span[0], top), Math.max(span[1], bottom)] : [top, bottom];
      }
    }
    return spans.map((_, c) => {
      const near = [spans[c - 1], spans[c], spans[c + 1]].filter((v): v is [number, number] => !!v);
      if (!near.length) return null;
      return [Math.floor(Math.min(...near.map((v) => v[0])) / h) - 1, Math.min(rows, Math.floor(Math.max(...near.map((v) => v[1])) / h) + 1)];
    });
  }
}

/** Below this width in pixels, level labels are cut to timeframe and price. */
const NARROW = 520;

interface Placed { x: number; y: number; w: number; tip: string }

export class LevelsLayer extends Layer {
  private levels: readonly Level[] = [];
  private points: readonly ZigzagPoint[] = [];
  private look = { line: true, labels: true, color: '#fdd835', offset: 20, size: 11 };
  private colors: Paint | null = null;
  private placed: Placed[] = [];
  constructor() { super('normal'); }

  set(levels: readonly Level[], points: readonly ZigzagPoint[], look: LevelsLayer['look']): void {
    this.levels = levels;
    this.points = points;
    this.look = look;
    this.host?.requestUpdate();
  }
  setPaint(paint: Paint): void { this.colors = paint; }
  /** Space the labels need to the right of the last candle. */
  room(width: number, step: number): number {
    if (!this.levels.length) return 0;
    const longest = Math.max(...this.levels.map((l) => (width < NARROW ? l.short : l.text).length)) * this.look.size * 0.56;
    return Math.min(width * 0.45, this.gap(width, step) + longest + 14);
  }
  private gap(width: number, step: number): number { return Math.min(this.look.offset * step, width * 0.12); }

  tipAt(x: number, y: number): Placed | null {
    return this.placed.find((p) => x >= p.x - 4 && x <= p.x + p.w + 4 && Math.abs(y - p.y) <= this.look.size * 0.7) ?? null;
  }
  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    return this.tipAt(x, y) && { externalId: 'level', zOrder: 'normal', cursorStyle: 'help' };
  }

  protected paint(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    this.placed = [];
    const s = candleScale(this.host?.chart);
    if (!s || !this.colors || !this.bars.length) return;
    const { ground } = this.colors.theme;
    const x = (time: number) => s[0] + Math.max(0, indexAt(this.bars, time)) * s[1];
    const write = (text: string, tx: number, ty: number, color: string) => {
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = alpha(ground, 0.8);
      ctx.strokeText(text, tx, ty);
      ctx.fillStyle = color;
      ctx.fillText(text, tx, ty);
    };
    ctx.textBaseline = 'middle';

    // Labels that would overlap move one line up or down, then to the next column.
    const { size } = this.look, row = size * 1.25;
    ctx.font = `${size}px system-ui, sans-serif`;
    const newest = s[0] + (this.bars.length - 1) * s[1];
    const visible = this.levels.flatMap((level) => {
      const y = this.y(level.price), from = x(level.time);
      const text = width < NARROW || newest > width ? level.short : level.text;
      return y === null || y < 0 || y > height || from >= width ? [] : [{ level, y, from, text, w: ctx.measureText(text).width }];
    });
    const boxes: { x: number; y: number; w: number }[] = [];
    for (const v of visible) {
      let at = { x: 0, y: v.y, w: v.w };
      for (let column = 0; ; ) {
        const free = [0, -row, row].map((dy) => ({ x: column, y: v.y + dy, w: v.w }))
          .find((c) => c.y > row / 2 && c.y < height - row / 2 && !boxes.some((b) => Math.abs(b.y - c.y) < row - 0.5 && c.x < b.x + b.w + 12 && b.x < c.x + c.w + 12));
        if (free) { at = free; break; }
        const next = Math.min(...boxes.map((b) => b.x + b.w + 14).filter((right) => right > column));
        if (!Number.isFinite(next)) break;
        column = next;
      }
      boxes.push(at);
    }
    // Right of the last candle when there is room, otherwise against the edge of the chart.
    const extent = Math.max(0, ...boxes.map((b) => b.x + b.w));
    const left = Math.min(newest + this.gap(width, s[1]), width - extent - 6);

    visible.forEach(({ level, y, from, text }, i) => {
      const box = boxes[i]!, end = Math.max(left, 0) + box.x, color = legible(level.color, ground);
      ctx.strokeStyle = alpha(color, level.alpha);
      ctx.lineWidth = level.width;
      ctx.setLineDash(level.dotted ? [level.width, level.width * 2 + 1] : []);
      ctx.beginPath();
      ctx.moveTo(Math.max(0, from), y);
      ctx.lineTo(end - (box.y === y ? 4 : 12), y);
      if (box.y !== y) ctx.lineTo(end - 4, box.y);
      ctx.stroke();
      ctx.setLineDash([]);
      write(text, end, box.y, alpha(color, level.textAlpha));
      this.placed.push({ x: end, y: box.y, w: box.w, tip: level.tip });
    });

    if (this.look.line && this.points.length > 1) {
      ctx.strokeStyle = alpha(legible(this.look.color, ground), 0.8);
      ctx.lineWidth = 1;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const p of this.points) ctx.lineTo(x(p.time), this.y(p.price) ?? 0);
      ctx.stroke();
    }
    if (this.look.labels) {
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      for (const p of this.points) if (p.label) write(p.label, x(p.time), (this.y(p.price) ?? 0) - p.side * 12, this.colors.muted);
    }
  }
}
