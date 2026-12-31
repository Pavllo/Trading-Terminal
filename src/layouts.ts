// Layouts with one large chart. They join the library's own grids, up to 4 by 4, in the layout menu.
import { registerLayout } from '@luxalgo/vela/workspace';

const LAYOUTS: [id: string, label: string, areas: string[], cols: number[], rows: number[]][] = [
  ['left+2', 'Large left, 2 right', ['a b', 'a c'], [2, 1], [1, 1]],
  ['left+3', 'Large left, 3 right', ['a b', 'a c', 'a d'], [2, 1], [1, 1, 1]],
  ['2+right', '2 left, large right', ['b a', 'c a'], [1, 2], [1, 1]],
  ['top+2', 'Large top, 2 below', ['a a', 'b c'], [1, 1], [2, 1]],
  ['top+3', 'Large top, 3 below', ['a a a', 'b c d'], [1, 1, 1], [2, 1]],
  ['2+bottom', '2 above, large bottom', ['b c', 'a a'], [1, 1], [1, 2]],
];
for (const [id, label, areas, cols, rows] of LAYOUTS) {
  const names = [...new Set(areas.join(' ').split(' '))].sort();
  registerLayout({ id, label, cols, rows, areas, cells: names.map((area, i) => ({ id: `c${i + 1}`, area })) });
}
