// The starry sky behind the candles. Stars never sit on a candle.
import { registerWidgetAttachment, registerRendererLayer, type RendererLayerArgs } from '@luxalgo/vela/plugin';
import { COLUMNS, ROWS, stars, type Star } from '../shared/sky.ts';
import { app } from './app.ts';
import { alpha } from './theme.ts';

const STAR_RADIUS = [2, 3, 4.2, 6] as const;
const DOT_RADIUS = [0.6, 0.95] as const;

export function begin(canvas: HTMLCanvasElement, { coords }: Pick<RendererLayerArgs, 'coords'>, bounds: { top: number; height: number }): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(coords.dpr, 0, 0, coords.dpr, 0, 0);
  ctx.beginPath();
  ctx.rect(0, bounds.top, coords.width, bounds.height);
  ctx.clip();
  return ctx;
}

registerRendererLayer({
  id: 'pulse.sky', placement: 'below-data',
  create: () => {
    let canvas: HTMLCanvasElement, made: { key: string; list: Star[] } = { key: '', list: [] };
    return {
      mount(c) { canvas = c; },
      hasContent: () => app.theme.sky.on,
      render(args) {
        const { coords, bounds } = args, { width } = coords, height = bounds.height;
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds);
        // The script's 64 by 36 grid suits a full window. Smaller charts get fewer cells, not smaller ones.
        const columns = Math.max(10, Math.min(COLUMNS, Math.round(width / 20))), rows = Math.max(8, Math.min(ROWS, Math.round(height / 18)));
        const key = JSON.stringify([app.theme.sky, columns, rows]);
        if (key !== made.key) made = { key, list: stars(app.theme.sky, columns, rows) };
        const w = width / columns, h = height / rows, taken = candleRows(args, columns, rows, w, h);
        ctx.lineWidth = 0.8;
        for (const s of made.list) {
          const hidden = taken[s.col];
          if (hidden && s.row >= hidden[0] && s.row <= hidden[1]) continue;
          const r = s.shape === 'dot' ? DOT_RADIUS[s.size as 0 | 1] : STAR_RADIUS[s.size as 0 | 1 | 2 | 3];
          const x = s.col * w + r + s.dx * (w - 2 * r), y = bounds.top + s.row * h + r + s.dy * (h - 2 * r);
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
        ctx.restore();
      },
    };
  },
});

/** Per column, the first and last row that candles cover, with one cell of clearance all round. */
function candleRows({ bars, coords, scale, bounds }: RendererLayerArgs, columns: number, rows: number, w: number, h: number): ([number, number] | null)[] {
  const spans: ([number, number] | null)[] = Array(columns).fill(null);
  const range = coords.visibleLogicalRange(), half = coords.pxPerBar() / 2;
  for (let i = Math.max(0, Math.floor(range.from)); i <= Math.min(bars.length - 1, Math.ceil(range.to)); i++) {
    const top = coords.priceToY(bars[i]!.high, scale, bounds) - bounds.top, bottom = coords.priceToY(bars[i]!.low, scale, bounds) - bounds.top;
    const x = coords.logicalToX(i);
    for (let c = Math.max(0, Math.floor((x - half) / w)); c <= Math.min(columns - 1, Math.floor((x + half) / w)); c++) {
      const span = spans[c];
      spans[c] = span ? [Math.min(span[0], top, bottom), Math.max(span[1], top, bottom)] : [Math.min(top, bottom), Math.max(top, bottom)];
    }
  }
  return spans.map((_, c) => {
    const near = [spans[c - 1], spans[c], spans[c + 1]].filter((v): v is [number, number] => !!v);
    if (!near.length) return null;
    return [Math.floor(Math.min(...near.map((v) => v[0])) / h) - 1, Math.min(rows, Math.floor(Math.max(...near.map((v) => v[1])) / h) + 1)];
  });
}

/** A theme change repaints every chart. */
registerWidgetAttachment({ id: 'pulse.repaint', mount: () => app.on('theme', () => app.ws?.cells().forEach((c) => c.chart.resize())) });
