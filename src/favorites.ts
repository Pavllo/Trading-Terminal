// Quick ways to the drawing tools you use most: a floating bar, and a ring around the pointer while Alt is held.
import { iconMarkup } from '@luxalgo/vela/ui';
import { drawingTypes, registerDrawingGroup, registerIcon, registerWidgetAction, registerWidgetAttachment } from '@luxalgo/vela/plugin';
import { app } from './app.ts';
import { ICONS, el, svg } from './dom.ts';
import { read, write } from './store.ts';

const COMMON = ['trendline', 'hline', 'ray', 'box', 'fibretracement', 'position', 'datepricerange', 'text'];
interface Tool { key: string; label: string; icon: string }
function tools(): Tool[] {
  const all = new Map(drawingTypes().map((t) => [String(t.type), { key: String(t.type), label: t.label, icon: String(t.icon ?? '') }]));
  const starred = app.cell.chart.drawings.favorites();
  return (starred.length ? starred : COMMON).map((k) => all.get(String(k))).filter((t): t is Tool => !!t);
}
const picture = (t: Tool) => (t.icon.startsWith('<') ? t.icon : iconMarkup(t.icon) ?? svg(ICONS.star));
const use = (key: string) => app.cell.chart.drawings.setTool(app.cell.chart.drawings.getTool() === key ? null : (key as never));

const place = read<{ on: boolean; x: number; y: number }>('pulse.favorites', { on: false, x: 0.4, y: 60 });
let bar: HTMLElement | null = null;
function drawBar(): void {
  bar?.remove();
  bar = null;
  if (!place.on || !app.ws) return;
  const armed = app.cell.chart.drawings.getTool();
  bar = el('div', { class: 'p-favorites', role: 'toolbar', 'aria-label': 'Favorite drawing tools' }, el('i', { class: 'grip' }), ...tools().map((t) => {
    const b = el<HTMLButtonElement>('button', { type: 'button', class: 'icon-btn', title: t.label, 'aria-label': t.label, 'aria-pressed': t.key === armed, onclick: () => use(t.key) });
    b.innerHTML = picture(t);
    return b;
  }));
  app.ws.root.append(bar);
  const clamp = () => Object.assign(bar!.style, { left: `${Math.max(48, Math.min(innerWidth - bar!.offsetWidth - 8, place.x * innerWidth))}px`, top: `${Math.max(44, Math.min(innerHeight - 60, place.y))}px` });
  clamp();
  bar.querySelector<HTMLElement>('.grip')!.onpointerdown = (e) => {
    const box = bar!.getBoundingClientRect(), grip = e.currentTarget as HTMLElement;
    grip.setPointerCapture(e.pointerId);
    grip.onpointermove = (m) => { place.x = (box.x + m.clientX - e.clientX) / innerWidth; place.y = box.y + m.clientY - e.clientY; clamp(); };
    grip.onpointerup = () => { grip.onpointermove = null; write('pulse.favorites', place); };
  };
}
registerIcon('pulse-star', svg(ICONS.star));
registerDrawingGroup({ id: 'pulse', label: 'Favorites', icon: svg(ICONS.star), showEmpty: true });
registerWidgetAction({
  id: 'pulse.favorites', target: 'drawings', group: 'pulse', icon: 'pulse-star', label: 'Favorites bar (star a tool to add it)', active: () => place.on,
  run: () => { place.on = !place.on; write('pulse.favorites', place); drawBar(); app.ws.refreshActions(); },
});

registerWidgetAttachment({
  id: 'pulse.favorites',
  mount(ctx) {
    let ring: HTMLElement | null = null, items: Tool[] = [], picked = -1, center = { x: 0, y: 0 }, pointer: PointerEvent | null = null, wait = 0;
    const hide = () => { clearTimeout(wait); ring?.remove(); ring = null; picked = -1; };
    const onChart = () => pointer && app.ws.cells().some((c) => c.host.contains(pointer!.target as Node));
    const show = () => {
      items = tools().slice(0, 10);
      center = { x: pointer!.clientX, y: pointer!.clientY };
      ring = el('div', { class: 'p-ring', style: `left:${center.x}px;top:${center.y}px` }, el('span', { class: 'label' }, 'Release Alt on a tool'), ...items.map((t, i) => {
        const a = (i / items.length) * Math.PI * 2 - Math.PI / 2, b = el('span', { class: 'tool', style: `left:${Math.cos(a) * 74}px;top:${Math.sin(a) * 74}px` });
        b.innerHTML = picture(t);
        return b;
      }));
      ctx.host.append(ring);
    };
    const move = (e: PointerEvent) => {
      pointer = e;
      if (!ring) return;
      const dx = e.clientX - center.x, dy = e.clientY - center.y;
      picked = Math.hypot(dx, dy) < 24 ? -1 : Math.round(((Math.atan2(dy, dx) + Math.PI / 2 + Math.PI * 2) / (Math.PI * 2)) * items.length) % items.length;
      ring.querySelectorAll('.tool').forEach((n, i) => n.classList.toggle('on', i === picked));
      ring.querySelector('.label')!.textContent = items[picked]?.label ?? 'Release Alt on a tool';
    };
    const down = (e: KeyboardEvent) => {
      if (e.key !== 'Alt') return hide();
      if (e.repeat || ring || e.ctrlKey || e.metaKey || e.shiftKey || !onChart() || (e.target as HTMLElement).matches?.('input, textarea, select')) return;
      e.preventDefault();
      clearTimeout(wait);
      wait = window.setTimeout(show, 160);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== 'Alt') return;
      if (ring) { e.preventDefault(); const t = items[picked]; if (t) use(t.key); }
      hide();
    };
    addEventListener('pointermove', move, true);
    addEventListener('keydown', down, true);
    addEventListener('keyup', up, true);
    addEventListener('blur', hide);
    const offs: (() => void)[] = [];
    setTimeout(() => {
      const listen = (id: string) => { const c = app.ws.cell(id)!.chart; for (const event of ['drawing:tool', 'drawing:favorites'] as const) c.on(event, drawBar); };
      app.ws.cells().forEach((c) => listen(c.id));
      offs.push(app.ws.on('cell:created', ({ id }) => listen(id)));
      drawBar();
    });
    return () => { hide(); offs.forEach((f) => f()); removeEventListener('pointermove', move, true); removeEventListener('keydown', down, true); removeEventListener('keyup', up, true); removeEventListener('blur', hide); };
  },
});
