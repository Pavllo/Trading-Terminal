// The layout menu: a grid to sweep over, mixed layouts, and what the charts share.
import { MAX_SIDE, MIXED, layoutById, type Layout } from '../shared/layout.ts';
import { $, el } from './dom.ts';
import type { SyncKey } from './store.ts';

const SYNC: [SyncKey, string][] = [['market', 'Pair'], ['tf', 'Timeframe'], ['crosshair', 'Crosshair'], ['time', 'Scroll position'], ['show', 'Indicators']];

export const gridStyle = (l: Layout) => `grid-template:repeat(${l.rows},minmax(0,1fr))/repeat(${l.columns},minmax(0,1fr))`;
export const cellStyle = ([x, y, w, h]: Layout['cells'][number]) => `grid-area:${y + 1}/${x + 1}/span ${h}/span ${w}`;

export function buildLayoutMenu(current: () => string, sync: Record<SyncKey, boolean>, choose: (id: string) => void, synced: (key: SyncKey) => void): void {
  const pick = (id: string) => { choose(id); render(); };
  const describe = (l: Layout) => (l.cells.length === 1 ? '1 chart' : MIXED.includes(l) ? `${l.cells.length} charts, mixed sizes` : `${l.cells.length} charts, ${l.columns} across and ${l.rows} down`);
  const cells = Array.from({ length: MAX_SIDE * MAX_SIDE }, (_, i) => {
    const columns = (i % MAX_SIDE) + 1, rows = Math.floor(i / MAX_SIDE) + 1, id = `${columns}x${rows}`;
    const button = el('button', { 'aria-label': describe(layoutById(id)), onclick: () => pick(id) });
    button.onpointerenter = button.onfocus = () => shade(columns, rows, describe(layoutById(id)));
    return button;
  });
  const shade = (columns: number, rows: number, text: string) => {
    cells.forEach((c, i) => c.classList.toggle('on', i % MAX_SIDE < columns && Math.floor(i / MAX_SIDE) < rows));
    $('layout-text').textContent = text;
  };
  const mixed = MIXED.map((l) => {
    const button = el('button', { 'aria-label': describe(l), style: gridStyle(l), onclick: () => pick(l.id) }, ...l.cells.map((c) => el('i', { style: cellStyle(c) })));
    button.onpointerenter = button.onfocus = () => { $('layout-text').textContent = describe(l); };
    return button;
  });
  const render = () => {
    const l = layoutById(current()), i = MIXED.indexOf(l);
    shade(i < 0 ? l.columns : 0, i < 0 ? l.rows : 0, describe(l));
    mixed.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
  };
  $('layout-grid').append(...cells);
  $('layout-grid').onpointerleave = render;
  $('layout-mixed').append(...mixed);
  $('layout-mixed').onpointerleave = render;
  $('layout-sync').append(...SYNC.map(([key, label]) => {
    const box = el<HTMLInputElement>('input', { type: 'checkbox', role: 'switch', checked: sync[key], id: `sync-${key}` });
    box.onchange = () => { sync[key] = box.checked; synced(key); };
    return el('label', { class: 'field' }, label, box);
  }));
  render();
}
