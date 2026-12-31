// Indicator templates: a named set of indicators with their settings, put on a chart in one go.
import { registerIcon, registerWidgetAction } from '@luxalgo/vela/plugin';
import type { WorkspaceState } from '@luxalgo/vela/workspace';
import { app } from './app.ts';
import { ICONS, askText, confirmDialog, el, iconButton, id, openDialog, svg } from './dom.ts';
import { read, write } from './store.ts';

type Indicators = NonNullable<WorkspaceState['charts'][number]['indicators']>;
interface Template { id: string; name: string; pinned: boolean; indicators: Indicators; scripts?: unknown }
const KEY = 'pulse.templates';
/** Two to start with, so that the menu shows what it is for. */
const START: Template[] = [
  { id: 'levels', name: 'Lazy Levels', pinned: false, indicators: { manifest: [], natives: ['volume', 'pulse.lazy', 'pulse.opens'] } as unknown as Indicators },
  { id: 'trend', name: 'Trend and momentum', pinned: false, indicators: { manifest: [], natives: ['ema', 'supertrend', 'rsi', 'macd'] } as unknown as Indicators },
];
const list = () => read<Template[]>(KEY, START);
const save = (l: Template[]) => { write(KEY, l); app.ws.refreshActions(); };
const active = () => app.ws.getState().charts.find((c) => c.id === app.cell.id)!;

export function applyTemplate(t: Template): void {
  const state = app.ws.getState();
  app.ws.applyState({ ...state, charts: state.charts.map((c) => (c.id === app.cell.id ? { ...c, indicators: t.indicators, ...(t.scripts ? { ext: { ...c.ext, 'pulse.pine': t.scripts } } : {}) } : c)) });
  app.toast(`“${t.name}” is on the chart.`);
}
const names = (t: Template) => (t.indicators.natives ?? []).map((n) => (typeof n === 'string' ? n : n.type)).map((type) => app.cell.nativeCatalog.find((c) => c.type === type)?.title ?? type);

function manage(): void {
  openDialog('Indicator templates', (body, close) => {
    const rows = el('div', { class: 'p-list' });
    const draw = () => {
      const all = list();
      rows.replaceChildren(...(all.length ? [...all].sort((a, b) => Number(b.pinned) - Number(a.pinned)).map((t) => el('div', { class: 'p-row' },
        el('button', { type: 'button', class: 'p-main', onclick: () => { close(); applyTemplate(t); } }, el('b', {}, t.name), el('small', {}, names(t).join(', ') || 'No indicators')),
        Object.assign(iconButton(ICONS.star, t.pinned ? 'Unpin from the top bar' : 'Pin to the top bar', () => { save(all.map((x) => (x.id === t.id ? { ...x, pinned: !x.pinned } : x))); draw(); }), { ariaPressed: String(t.pinned) }),
        iconButton('<path d="M4 20h4L19 9l-4-4L4 16v4Z"/>', `Replace ${t.name} with what is on the chart`, () => confirmDialog('Replace template', `“${t.name}” will hold the indicators of the active chart instead.`, 'Replace', () => { save(all.map((x) => (x.id === t.id ? { ...x, ...snapshot() } : x))); draw(); })),
        iconButton(ICONS.trash, `Delete ${t.name}`, () => confirmDialog('Delete template', `“${t.name}” will be deleted for good.`, 'Delete', () => { save(list().filter((x) => x.id !== t.id)); draw(); })),
      )) : [el('p', { class: 'empty' }, 'No templates yet.')]));
    };
    draw();
    body.append(rows, el('div', { class: 'p-actions' }, Object.assign(el<HTMLButtonElement>('button', { type: 'button', class: 'btn primary', onclick: () => askText('Save as template', 'My indicators', 'Save', (name) => { save([...list(), { id: id(), name, pinned: false, ...snapshot() }]); draw(); }) }, 'Save the active chart’s indicators'))));
  });
}
function snapshot(): Pick<Template, 'indicators' | 'scripts'> {
  const c = active(), scripts = (c.ext as Record<string, unknown> | undefined)?.['pulse.pine'];
  return { indicators: structuredClone(c.indicators ?? ({ manifest: [], natives: [] } as unknown as Indicators)), ...(scripts ? { scripts } : {}) };
}

registerIcon('pulse-templates', svg('<path d="M4 5h16v4H4zM4 13h7v6H4zM15 13h5v6h-5z"/>'));
registerWidgetAction({ id: 'pulse.templates', target: 'topbar', align: 'left', order: 5, icon: 'pulse-templates', iconOnly: true, label: 'Indicator templates', run: manage });
/** Pinned templates get a button of their own in the top bar. Eight places are kept for them. */
for (let i = 0; i < 8; i++) {
  registerWidgetAction({
    id: `pulse.template${i}`, target: 'topbar', align: 'left', order: 6 + i / 10, mobile: 'menu',
    get label() { return list().filter((t) => t.pinned)[i]?.name ?? ''; },
    when: () => !!list().filter((t) => t.pinned)[i],
    run: () => { const t = list().filter((x) => x.pinned)[i]; if (t) applyTemplate(t); },
  });
}
