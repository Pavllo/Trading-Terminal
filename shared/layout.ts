// How the window is divided into charts, and what a newly added chart shows.
import { MAJORS } from './markets.ts';
import { TIMEFRAMES, type Timeframe } from './protocol.ts';

/** Column, row, width and height on the layout's own grid. */
export type Cell = [x: number, y: number, w: number, h: number];
export interface Layout { id: string; columns: number; rows: number; cells: Cell[] }
export const MAX_SIDE = 4;

const grid = (columns: number, rows: number): Layout => ({
  id: `${columns}x${rows}`, columns, rows,
  cells: Array.from({ length: columns * rows }, (_, i): Cell => [i % columns, Math.floor(i / columns), 1, 1]),
});
/** One large chart with smaller ones beside or below it. */
export const MIXED: Layout[] = [
  { id: 'left+2', columns: 2, rows: 2, cells: [[0, 0, 1, 2], [1, 0, 1, 1], [1, 1, 1, 1]] },
  { id: 'left+3', columns: 2, rows: 3, cells: [[0, 0, 1, 3], [1, 0, 1, 1], [1, 1, 1, 1], [1, 2, 1, 1]] },
  { id: '2+right', columns: 2, rows: 2, cells: [[0, 0, 1, 1], [0, 1, 1, 1], [1, 0, 1, 2]] },
  { id: 'top+2', columns: 2, rows: 2, cells: [[0, 0, 2, 1], [0, 1, 1, 1], [1, 1, 1, 1]] },
  { id: 'top+3', columns: 3, rows: 2, cells: [[0, 0, 3, 1], [0, 1, 1, 1], [1, 1, 1, 1], [2, 1, 1, 1]] },
  { id: '2+bottom', columns: 2, rows: 2, cells: [[0, 0, 1, 1], [1, 0, 1, 1], [0, 1, 2, 1]] },
];
export function layoutById(id: string): Layout {
  const mixed = MIXED.find((l) => l.id === id);
  if (mixed) return mixed;
  const [columns = 0, rows = 0] = id.split('x').map(Number);
  const fits = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_SIDE;
  return fits(columns) && fits(rows) ? grid(columns, rows) : grid(1, 1);
}

/** Adds charts: the same pair on the next timeframes first, then the next majors. */
export function nextChart(taken: { market: string; tf: Timeframe }[]): { market: string; tf: Timeframe } {
  const first = taken[0] ?? { market: 'EURUSD', tf: 'M15' as Timeframe };
  const start = TIMEFRAMES.indexOf(first.tf);
  const wanted: Timeframe[] = ['M15', 'H1', 'H4', 'D1', 'W1', 'M5', 'M30', 'M1', 'MN1'];
  const order = [...wanted.filter((tf) => TIMEFRAMES.indexOf(tf) > start), ...wanted.filter((tf) => TIMEFRAMES.indexOf(tf) <= start)];
  for (const market of [first.market, ...MAJORS.map((m) => m.id).filter((id) => id !== first.market)]) {
    const tf = order.find((t) => !taken.some((c) => c.market === market && c.tf === t));
    if (tf) return { market, tf };
  }
  return first;
}
