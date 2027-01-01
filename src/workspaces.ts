// Named workspaces. Each one is everything on screen: layout, charts, indicators and panels.
// Drawings are kept per symbol instead, so they are the same in every workspace.
import { registerWidgetAction, registerIcon } from '@luxalgo/vela/plugin';
import type { VelaStorage } from '@luxalgo/vela/widget';
import type { WorkspaceState } from '@luxalgo/vela/workspace';
import type { Source } from '../shared/protocol.ts';
import { app } from './app.ts';
import { ICONS, askText, button, confirmDialog, el, iconButton, id, openDialog, openMenu, pickFile, saveFile, svg } from './dom.ts';
import { backup, isReplaced, keyFor, read, restore, write } from './store.ts';

interface Entry { id: string; name: string; changed: number }
let source: Source = 'live';
let current: Entry;
const listKey = () => keyFor(source, 'workspaces');
const docKey = (wid: string) => keyFor(source, `workspace.${wid}`);
const list = () => read<Entry[]>(listKey(), []).filter((e) => e && typeof e.id === 'string' && typeof e.name === 'string');
const save = (l: Entry[]) => write(listKey(), l);

/** Picks the workspace named in the address, the one this tab used, or the one used last. */
export function openWorkspaces(of: Source): { key: string; storage: VelaStorage } {
  source = of;
  const asked = new URLSearchParams(location.search).get('workspace') ?? sessionStorage.getItem(keyFor(source, 'tab'));
  let all = list();
  if (!all.length) save((all = [{ id: id(), name: 'My workspace', changed: Date.now() }]));
  current = all.find((e) => e.id === asked) ?? all.find((e) => e.id === read(keyFor(source, 'last'), '')) ?? all[0]!;
  remember();
  return {
    key: 'current',
    storage: {
      get: () => localStorage.getItem(docKey(current.id)),
      set: (_, value) => {
        if (isReplaced()) return;
        try { localStorage.setItem(docKey(current.id), value); } catch { app.toast('This browser has no room left to save the workspace.', 'error'); }
        save(list().map((e) => (e.id === current.id ? { ...e, changed: Date.now() } : e)));
      },
    },
  };
}
function remember(): void {
  sessionStorage.setItem(keyFor(source, 'tab'), current.id);
  write(keyFor(source, 'last'), current.id);
  if (location.search.includes('workspace=')) history.replaceState(null, '', location.pathname);
}
const flush = () => write(docKey(current.id), app.ws.getState());

export function switchTo(entry: Entry): void {
  if (entry.id === current.id) return;
  flush();
  current = entry;
  remember();
  const doc = read<WorkspaceState | null>(docKey(entry.id), null);
  if (doc) app.ws.applyState(doc);
  app.ws.refreshActions();
}
function create(name: string, doc: unknown): Entry {
  const entry = { id: id(), name, changed: Date.now() };
  save([...list(), entry]);
  if (doc) write(docKey(entry.id), doc);
  return entry;
}
/** What a new workspace starts from: one chart of the symbol on screen. */
function blank(): unknown {
  const s = app.ws.getState();
  return { ...s, layout: '1', trackSizes: undefined, activeCellId: 'c1', charts: [{ id: 'c1', symbol: app.symbol, timeframe: '15', priceStyle: 'candles' }] };
}

function manage(): void {
  let filter = '';
  openDialog('Workspaces', (body, close) => {
    const rows = el('div', { class: 'p-list' });
    const draw = () => {
      rows.replaceChildren(...list().filter((e) => e.name.toLowerCase().includes(filter)).sort((a, b) => b.changed - a.changed).map((e) => {
        const here = e.id === current.id;
        const row = el('div', { class: here ? 'p-row on' : 'p-row' },
          el('button', { type: 'button', class: 'p-main', onclick: () => { close(); switchTo(e); } }, el('b', {}, e.name), el('small', {}, here ? 'Open now' : `Changed ${new Date(e.changed).toLocaleString()}`)),
          iconButton(ICONS.gear, `More for ${e.name}`, (ev) => openMenu(ev, [
            { id: 'rename', label: 'Rename', run: () => askText('Rename workspace', e.name, 'Rename', (name) => { if (here) current.name = name; save(list().map((x) => (x.id === e.id ? { ...x, name } : x))); app.ws.refreshActions(); draw(); }) },
            { id: 'copy', label: 'Duplicate', run: () => { if (here) flush(); create(`${e.name} copy`, read(docKey(e.id), null)); draw(); } },
            { id: 'window', label: 'Open in a new window', run: () => { if (here) flush(); window.open(`${location.pathname}?workspace=${encodeURIComponent(e.id)}`, '_blank'); } },
            { id: 'share', label: 'Save as a file to share', run: () => { if (here) flush(); saveFile(`${e.name.replace(/[^\w -]+/g, '')}.pulse.json`, JSON.stringify({ pulseWorkspace: 1, name: e.name, state: read(docKey(e.id), null) }, null, 1), 'application/json'); } },
            { id: 'delete', label: 'Delete', separatorBefore: true, disabled: here, title: here ? 'Open another workspace first' : '', run: () => confirmDialog('Delete workspace', `“${e.name}” will be deleted for good. Your drawings stay.`, 'Delete', () => { save(list().filter((x) => x.id !== e.id)); localStorage.removeItem(docKey(e.id)); draw(); }) },
          ])));
        return row;
      }));
    };
    const search = el<HTMLInputElement>('input', { type: 'search', placeholder: 'Search workspaces', class: 'wide', oninput: () => { filter = search.value.toLowerCase(); draw(); } });
    draw();
    body.append(search, rows, el('div', { class: 'p-actions' },
      button('Back up everything', () => saveFile(`Pulse Charts ${new Date().toISOString().slice(0, 10)}.backup.json`, (flush(), backup()), 'application/json'), 'btn', { title: 'Workspaces, drawings, themes, alerts, practice trades and notes in one file' }),
      button('Open a file…', async () => {
        const file = await pickFile('.json,application/json');
        if (!file) return;
        try {
          const doc = JSON.parse(await file.text());
          if (doc?.pulseBackup === 1 && doc.data) return confirmDialog('Restore a backup', 'Workspaces, drawings, themes, alerts, practice trades and notes here are replaced by the ones in the file.', 'Restore', () => restore(doc.data));
          if (doc?.pulseWorkspace !== 1 || !doc.state) throw new Error();
          close();
          switchTo(create(String(doc.name ?? 'Shared workspace').slice(0, 80), doc.state));
        } catch { app.toast('That file is not from Pulse Charts.', 'error'); }
      }),
      button('New workspace', () => askText('New workspace', 'New workspace', 'Create', (name) => { const doc = blank(); close(); switchTo(create(name, doc)); }), 'btn primary')));
  }, { closeOnInteractOutside: false });
}

registerIcon('pulse-workspace', svg('<path d="M4 7h6l2 2h8v10H4V7Z"/>'));
registerWidgetAction({
  id: 'pulse.workspaces', target: 'topbar', align: 'right', order: 5, icon: 'pulse-workspace', iconOnly: true, label: 'Workspaces', mobile: 'menu',
  run: manage,
});
export const workspaceName = () => current?.name ?? '';
