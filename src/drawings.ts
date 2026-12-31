// Price levels, trendlines and the weekly/monthly open, painted on the chart canvas as one series primitive.
import type {
  IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, PrimitiveHoveredItem, SeriesAttachedParameter, UTCTimestamp,
} from 'lightweight-charts';
import { indexAt, indexToTime, timeToIndex } from '../shared/bars.ts';
import type { Bar, PeriodOpen, Timeframe } from '../shared/protocol.ts';
import { candleScale } from './layers.ts';
import type { Paint } from './theme.ts';

/** Broker clock in seconds, and price. */
export interface Anchor { time: number; price: number }
export type Drawing =
  | { id: string; type: 'level'; price: number }
  | { id: string; type: 'trend'; a: Anchor; b: Anchor };
export type Tool = 'level' | 'trend' | null;

type Grip = 'level' | 'a' | 'b' | 'body';
interface Hit { drawing: Drawing; grip: Grip }

const distance = (px: number, py: number, x1: number, y1: number, x2: number, y2: number) => {
  const dx = x2 - x1, dy = y2 - y1;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len)) : 0;
  return Math.hypot(px - x1 - t * dx, py - y1 - t * dy);
};

export class DrawingLayer implements ISeriesPrimitive<UTCTimestamp> {
  /** `done` is false while something is still being dragged. */
  onChange: (list: Drawing[], done: boolean) => void = () => {};
  onSelect: (drawing: Drawing | null) => void = () => {};
  onTool: (tool: Tool) => void = () => {};

  private host: SeriesAttachedParameter<UTCTimestamp> | null = null;
  private list: Drawing[] = [];
  private selected: string | null = null;
  tool: Tool = null;
  private pending: Extract<Drawing, { type: 'trend' }> | null = null;
  private bars: readonly Bar[] = [];
  private tf: Timeframe = 'M15';
  private digits = 5;
  private opens: { label: string; color: 'week' | 'month'; open: PeriodOpen }[] = [];
  private colors: Paint;
  private axisViews: ISeriesPrimitiveAxisView[] = [];
  private readonly panes: IPrimitivePaneView[] = [
    { zOrder: () => 'top', renderer: () => ({ draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => this.paint(context, mediaSize.width)) }) },
  ];
  private readonly element: HTMLElement;

  constructor(element: HTMLElement, colors: Paint) {
    this.element = element;
    this.colors = colors;
    element.addEventListener('pointerdown', (e) => this.down(e), { capture: true });
    element.addEventListener('pointermove', (e) => {
      if (this.pending) {
        this.pending.b = this.anchorAt(...this.point(e));
        this.redraw();
      }
    });
  }

  // Lightweight Charts hooks
  attached(host: SeriesAttachedParameter<UTCTimestamp>): void { this.host = host; }
  detached(): void { this.host = null; }
  paneViews() { return this.panes; }
  priceAxisViews() { return this.axisViews; }
  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    if (this.tool) return { externalId: 'tool', zOrder: 'top', cursorStyle: 'crosshair' };
    const hit = this.hit(x, y, 6);
    return hit && { externalId: hit.drawing.id, zOrder: 'top', cursorStyle: hit.grip === 'level' ? 'ns-resize' : hit.grip === 'body' ? 'move' : 'grab' };
  }

  // Application interface
  setDrawings(list: Drawing[]): void {
    this.list = list;
    this.select(null);
    this.setTool(null);
  }
  /** The same drawings, changed in another chart of this symbol. */
  adopt(list: Drawing[]): void {
    this.list = list;
    if (this.selected && !list.some((d) => d.id === this.selected)) this.select(null);
    this.redraw();
  }
  setPaint(colors: Paint): void {
    this.colors = colors;
    this.redraw();
  }
  setBars(bars: readonly Bar[], tf: Timeframe, digits: number): void {
    this.bars = bars;
    this.tf = tf;
    this.digits = digits;
    this.redraw();
  }
  setOpens(week: PeriodOpen | null, month: PeriodOpen | null): void {
    this.opens = [
      ...(week ? [{ label: 'Week open', color: 'week' as const, open: week }] : []),
      ...(month ? [{ label: 'Month open', color: 'month' as const, open: month }] : []),
    ];
    this.redraw();
  }
  setTool(tool: Tool): void {
    this.tool = tool;
    this.pending = null;
    this.onTool(tool);
    this.redraw();
  }
  /** Cancels the current action. Returns false when there was nothing to cancel. */
  cancel(): boolean {
    if (!this.tool && !this.selected) return false;
    this.setTool(null);
    this.select(null);
    return true;
  }
  deleteSelected(): void {
    if (!this.selected) return;
    this.list = this.list.filter((d) => d.id !== this.selected);
    this.select(null);
    this.onChange(this.list, true);
  }
  /** How many bars before the first loaded one the oldest trendline anchor sits. */
  barsMissing(): number {
    let first = 0;
    for (const d of this.list) if (d.type === 'trend') first = Math.min(first, this.index(d.a.time), this.index(d.b.time));
    return -first;
  }

  private select(drawing: Drawing | null): void {
    this.selected = drawing?.id ?? null;
    this.onSelect(drawing);
    this.redraw();
  }

  // Coordinates
  private index(time: number): number { return timeToIndex(this.bars, this.tf, time); }
  private scale() { return candleScale(this.host?.chart); }
  private x(time: number): number | null {
    const s = this.scale();
    return s && s[0] + this.index(time) * s[1];
  }
  private y(price: number): number | null { return this.host?.series.priceToCoordinate(price) ?? null; }
  private priceAt(y: number): number { return Number((this.host?.series.coordinateToPrice(y) ?? 0).toFixed(this.digits)); }
  private anchorAt(x: number, y: number): Anchor {
    const s = this.scale();
    return { time: indexToTime(this.bars, this.tf, s ? (x - s[0]) / s[1] : 0), price: this.priceAt(y) };
  }
  private point(e: PointerEvent): [number, number] {
    const box = this.element.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  }

  private hit(x: number, y: number, reach: number): Hit | null {
    // The selected drawing wins, so its handles stay usable where lines cross.
    const order = [...this.list].sort((a, b) => Number(b.id === this.selected) - Number(a.id === this.selected));
    for (const drawing of order) {
      if (drawing.type === 'level') {
        const ly = this.y(drawing.price);
        if (ly !== null && Math.abs(ly - y) <= reach) return { drawing, grip: 'level' };
        continue;
      }
      const ax = this.x(drawing.a.time), ay = this.y(drawing.a.price), bx = this.x(drawing.b.time), by = this.y(drawing.b.price);
      if (ax === null || ay === null || bx === null || by === null) continue;
      if (Math.hypot(x - ax, y - ay) <= reach + 3) return { drawing, grip: 'a' };
      if (Math.hypot(x - bx, y - by) <= reach + 3) return { drawing, grip: 'b' };
      if (distance(x, y, ax, ay, bx, by) <= reach) return { drawing, grip: 'body' };
    }
    return null;
  }

  // Pointer input
  private down(e: PointerEvent): void {
    const chart = this.host?.chart;
    if (!chart || !this.bars.length || e.button !== 0) return;
    const [x, y] = this.point(e);
    const ts = chart.timeScale();
    if (x > ts.width() || y > this.element.clientHeight - ts.height()) return; // on an axis

    if (this.tool === 'level') {
      this.freeze(() => {});
      const drawing: Drawing = { id: crypto.randomUUID(), type: 'level', price: this.priceAt(y) };
      this.add(drawing);
    } else if (this.tool === 'trend') {
      const at = this.anchorAt(x, y);
      if (this.pending) {
        this.freeze(() => {});
        this.finishTrend(at);
      } else {
        this.pending = { id: crypto.randomUUID(), type: 'trend', a: at, b: at };
        // A drag draws the line in one go. A click waits for the second point.
        this.freeze((up) => {
          const [ux, uy] = this.point(up);
          if (this.pending && Math.hypot(ux - x, uy - y) > 8) this.finishTrend(this.anchorAt(ux, uy));
        }, (move) => {
          if (this.pending) this.pending.b = this.anchorAt(...this.point(move));
        });
      }
    } else {
      const hit = this.hit(x, y, e.pointerType === 'mouse' ? 6 : 14);
      this.select(hit?.drawing ?? null);
      if (hit) this.drag(hit, x, y);
    }
  }

  private add(drawing: Drawing): void {
    this.list = [...this.list, drawing];
    this.setTool(null);
    this.select(drawing);
    this.onChange(this.list, true);
  }
  private finishTrend(b: Anchor): void {
    const line = this.pending!;
    if (line.a.time === b.time && line.a.price === b.price) return;
    this.add({ ...line, b });
  }

  private drag({ drawing, grip }: Hit, x: number, y: number): void {
    const start = structuredClone(drawing);
    const step = this.scale()?.[1] ?? 1;
    const startY = (price: number) => this.y(price) ?? 0;
    let moved = false;
    const shift = (from: Anchor, bars: number, dy: number): Anchor => ({
      time: bars ? indexToTime(this.bars, this.tf, this.index(from.time) + bars) : from.time,
      price: dy ? this.priceAt(startY(from.price) + dy) : from.price,
    });
    this.freeze(() => { if (moved) this.onChange(this.list, true); }, (e) => {
      const [mx, my] = this.point(e);
      if (!moved && Math.hypot(mx - x, my - y) < 3) return;
      moved = true;
      if (drawing.type === 'level' && start.type === 'level') drawing.price = this.priceAt(startY(start.price) + my - y);
      else if (drawing.type === 'trend' && start.type === 'trend') {
        const bars = Math.round((mx - x) / step);
        if (grip !== 'b') drawing.a = shift(start.a, bars, my - y);
        if (grip !== 'a') drawing.b = shift(start.b, bars, my - y);
      }
      this.onSelect(drawing);
      this.onChange(this.list, false);
    });
  }

  /** Stops the chart from panning until the pointer is released. */
  private freeze(end: (e: PointerEvent) => void, move: (e: PointerEvent) => void = () => {}): void {
    const chart = this.host?.chart;
    chart?.applyOptions({ handleScroll: false, handleScale: false });
    const onMove = (e: PointerEvent) => { move(e); this.redraw(); };
    const onUp = (e: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      chart?.applyOptions({ handleScroll: true, handleScale: true });
      end(e);
      this.redraw();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // Painting
  private redraw(): void {
    const label = (price: () => number, color: string): ISeriesPrimitiveAxisView => ({
      coordinate: () => this.y(price()) ?? -1000,
      text: () => price().toFixed(this.digits),
      textColor: () => (color === this.colors.drawing ? this.colors.ink : this.colors.theme.ground),
      backColor: () => color,
    });
    this.axisViews = [
      ...this.opens.map((o) => label(() => o.open.open, this.colors[o.color])),
      ...this.list.flatMap((d) => (d.type === 'level' ? [label(() => d.price, this.colors.drawing)] : [])),
    ];
    this.host?.requestUpdate();
  }

  private paint(ctx: CanvasRenderingContext2D, width: number): void {
    if (!this.bars.length) return;
    const s = this.scale();
    if (!s) return;
    ctx.save();
    ctx.lineCap = 'round';
    const line = (x1: number, y1: number, x2: number, y2: number, color: string, w: number, dash: number[] = []) => {
      ctx.beginPath();
      ctx.setLineDash(dash);
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    const handle = (x: number, y: number) => {
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = this.colors.theme.ground;
      ctx.fill();
      ctx.strokeStyle = this.colors.drawing;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };

    ctx.font = '11px system-ui, sans-serif';
    for (const [n, { label, color: name, open }] of this.opens.entries()) {
      const color = this.colors[name];
      const y = this.y(open.open);
      if (y === null) continue;
      // Start at the first candle inside the period, not at the weekend before it.
      const i = indexAt(this.bars, open.time - 1) + 1;
      const from = Math.max(0, i === 0 ? 0 : s[0] + i * s[1]);
      if (from >= width) continue;
      line(from, y, width, y, color, 1, [5, 4]);
      ctx.fillStyle = color;
      ctx.textAlign = 'right';
      ctx.fillText(label, width - 8 - n * 76, y - 5); // side by side, because the two opens are often close
    }

    for (const d of this.pending ? [...this.list, this.pending] : this.list) {
      const active = d.id === this.selected || d === this.pending;
      if (d.type === 'level') {
        const y = this.y(d.price);
        if (y === null) continue;
        line(0, y, width, y, this.colors.drawing, active ? 2 : 1);
        if (active) handle(width / 2, y);
      } else {
        const ax = this.x(d.a.time), ay = this.y(d.a.price), bx = this.x(d.b.time), by = this.y(d.b.price);
        if (ax === null || ay === null || bx === null || by === null) continue;
        line(ax, ay, bx, by, this.colors.drawing, active ? 2 : 1.5);
        if (active) { handle(ax, ay); handle(bx, by); }
      }
    }
    ctx.restore();
  }
}
