// The Pine editor: your scripts, running them on the chart, their messages and backtests.
// Running needs the optional Pine runtime (see README). Writing and keeping scripts works without it.
import { registerIcon, registerLegendAction, registerSidePanel, registerStatePersistence, registerWidgetAttachment, type CellStateContext } from '@luxalgo/vela/plugin';
import type { IndicatorHandle, ScriptRun } from '@luxalgo/vela';
import { available, installEngine, type LogLine } from 'pulse-pine';
import { nameOf } from './series.ts';
import { NEW_INDICATOR, NEW_LIBRARY, NEW_STRATEGY, declaration, errorLine } from '../shared/pine.ts';
import { app, plain } from './app.ts';
import { ICONS, askText, button, confirmDialog, el, iconButton, id, openDialog, openMenu, pickFile, saveFile, svg } from './dom.ts';
import { CodeEditor } from './editor.ts';
import { onOtherWindow } from './leader.ts';
import { openReport, strategyReport, type Report } from './report.ts';
import { read, write } from './store.ts';

interface Version { at: number; source: string }
export interface Script { id: string; name: string; source: string; favorite: boolean; updated: number; versions: Version[]; /** Written by the Quant chat or a connected agent. */ assistant?: boolean }
const KEY = 'pulse.scripts', DRAFT = 'pulse.scriptdraft', PREFIX = 'pine-', KEEP = 50;
const START: Script[] = [
  { id: 'ribbon', name: 'EMA ribbon', favorite: false, updated: 0, versions: [], source: `//@version=6
indicator("EMA ribbon", overlay = true)

source = input.source(close, "Source")
first = input.int(10, "First length", minval = 1)
step = input.int(10, "Step", minval = 1)

a = ta.ema(source, first)
b = ta.ema(source, first + step)
c = ta.ema(source, first + step * 2)
d = ta.ema(source, first + step * 3)
tone = a > d ? color.teal : color.red

pa = plot(a, "Fast", tone, 2)
plot(b, "Second", color.new(tone, 30))
plot(c, "Third", color.new(tone, 50))
pd = plot(d, "Slow", color.new(tone, 60))
fill(pa, pd, color.new(tone, 88))
` },
  { id: 'cross', name: 'EMA cross strategy', favorite: false, updated: 0, versions: [], source: NEW_STRATEGY.replace('My strategy', 'EMA cross strategy') },
];
const list = () => read<Script[]>(KEY, START);
const save = (l: Script[]) => write(KEY, l);
const change = (sid: string, f: (s: Script) => Script) => save(list().map((s) => (s.id === sid ? f(s) : s)));

let open: { id: string | null; name: string; source: string } = { id: 'ribbon', ...list().find((s) => s.id === 'ribbon') ?? { name: 'New script', source: NEW_INDICATOR } };
const draft = read<typeof open | null>(DRAFT, null);
if (draft && typeof draft.source === 'string') open = draft;
/** Unsaved work gets an id of its own on the first save. Until then it runs under this one. */
const running = () => `${PREFIX}${open.id ?? 'draft'}`;
const stored = () => list().find((s) => s.id === open.id);
const unsaved = () => stored()?.source !== open.source;
const handleOf = (hid: string, chart = app.cell.chart): IndicatorHandle | undefined => chart.indicators().find((h) => h.id === hid);

// What the scripts report

const problems = new Map<string, { message: string; line: number | null; source: string }>(), reports = new Map<string, { run: ScriptRun; at: number }>();
let logs: { at: number; level: string; text: string }[] = [], refresh = (_what: 'state' | 'logs' | 'report') => {};
const slot = (cell: string, hid: string) => `${cell} ${hid}`;
const clean = (message: string) => message.replace(/^\[?(PineTS|Error)\]?:?\s*/i, '').replace(/^Failed to transpile Pine Script version \d+:\s*/, '');
function addLog({ level, text }: LogLine): void {
  const m = /^\[(\d{4}-[^\]]+)\]\s?([^]*)$/.exec(text);
  logs.push({ at: m ? Date.parse(m[1]!) || Date.now() : Date.now(), level: level === 'warn' ? 'warning' : level === 'error' ? 'error' : 'info', text: m?.[2] ?? text });
  if (logs.length > 1000) logs = logs.slice(-1000);
  refresh('logs');
}
function resolveImport(path: string): string | null {
  const title = path.split('/')[1]?.toLowerCase();
  return list().find((s) => { const d = declaration(s.source); return d.kind === 'library' && d.title.toLowerCase() === title; })?.source ?? null;
}
installEngine(addLog, resolveImport);

let updating = '';
/** Puts the open script on the active chart, or replaces its older code there. */
async function run(): Promise<void> {
  const kind = declaration(open.source).kind, cell = app.cell, hid = running(), at = slot(cell.id, hid);
  if (!available) return refresh('state');
  if (kind === 'library') return app.toast('A library does not draw anything. Import it in another script to use it.');
  problems.delete(at);
  reports.delete(at);
  logs = [];
  refresh('logs');
  const source = open.source, known = handleOf(hid, cell.chart);
  let error: Error | null = null;
  if (known) {
    updating = hid;
    const result = await known.updateCode(source);
    updating = '';
    if (!result.ok) error = result.error ?? new Error('The script did not run.');
  }
  else {
    app.ws.context().addIndicator({ id: hid, name: open.name, script: source, language: 'pine' });
    const h = handleOf(hid, cell.chart);
    if (!h) return app.toast('The script could not be added to this chart.', 'error');
    error = await new Promise<Error | null>((resolve) => {
      const offs = [h.on('ready', () => done(null)), h.on('error', (e) => done(e.error))];
      const done = (e: Error | null) => { offs.forEach((f) => f()); resolve(e); };
    });
    if (error) h.remove();
    else follow(cell.id, h);
  }
  if (error) problems.set(at, { message: clean(error.message), line: errorLine(error.message, source), source });
  refresh('state');
}
/** Errors that come up later, on a new candle or after a setting changed. */
function follow(cell: string, h: IndicatorHandle): void {
  h.on('error', (e) => {
    if (updating === h.id) return; // run() reports this one itself
    const message = e.error.message;
    problems.set(slot(cell, h.id), { message: clean(message), line: errorLine(message, h.source ?? ''), source: h.source ?? '' });
    refresh('state');
  });
}

// Scripts on charts come back after a restart, and travel with workspaces and templates

interface Kept { id: string; name: string; source: string; inputs: Record<string, never>; props: Record<string, never>; hidden: boolean }
const waiting = new Map<string, unknown>();
const isKept = (k: unknown): k is Kept => { const o = k as Kept | null; return !!o && typeof o === 'object' && typeof o.id === 'string' && o.id.startsWith(PREFIX) && typeof o.source === 'string' && o.source.length < 400_000; };
const values = (v: unknown): Record<string, never> => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => ['string', 'number', 'boolean'].includes(typeof x))) as Record<string, never> : {});
registerStatePersistence({
  key: 'pulse.pine', scope: 'cell',
  serialize(ctx: CellStateContext) {
    if (!available) return waiting.get(ctx.cellId);
    return ctx.chart.indicators().filter((h) => h.id.startsWith(PREFIX) && h.source).map((h) => ({ id: h.id, name: nameOf(h), source: h.source, inputs: h.inputValues(), props: h.propValues(), hidden: !h.visible }));
  },
  restore(payload, ctx) {
    if (!available) { waiting.set(ctx.cellId, payload); return; }
    const wanted = Array.isArray(payload) ? payload.filter(isKept) : [];
    for (const h of ctx.chart.indicators()) if (h.id.startsWith(PREFIX) && !wanted.some((k) => k.id === h.id)) h.remove();
    for (const k of wanted) {
      const h = handleOf(k.id, ctx.chart);
      if (h) { if (h.source !== k.source) void h.updateCode(k.source); h.replaceInputs(values(k.inputs)); h.setProps(values(k.props)); continue; }
      ctx.addIndicator({ id: k.id, name: String(k.name ?? 'Script'), script: k.source, language: 'pine', inputs: values(k.inputs), props: values(k.props), hidden: k.hidden === true });
      const added = handleOf(k.id, ctx.chart);
      if (added) follow(ctx.cellId, added);
    }
  },
});
registerWidgetAttachment({
  id: 'pulse.pine',
  mount: () => {
    setTimeout(() => app.ws?.on('script:run', (r) => {
      if (!r.id.startsWith(PREFIX)) return;
      const at = slot(r.cell, r.id);
      // After a failed update the older code goes on running. That does not solve the problem.
      if (problems.get(at)?.source === handleOf(r.id, app.ws.cell(r.cell)?.chart)?.source) problems.delete(at);
      reports.set(at, { run: r, at: Date.now() });
      refresh('report');
    }));
    return () => {};
  },
});
async function reportOf(cell: string, hid: string): Promise<Report | null> {
  const r = reports.get(slot(cell, hid)), c = app.ws.cell(cell);
  return r?.run.strategy && c ? { title: r.run.title, symbol: plain(c.symbol), timeframe: c.timeframe, state: r.run.strategy, trades: await r.run.trades() } : null;
}

registerIcon('pulse-code', svg(ICONS.code));
registerLegendAction({
  id: 'pulse.code', icon: 'pulse-code', tooltip: 'Edit the code', when: (i) => i.id.startsWith(PREFIX),
  run(ctx, i) {
    const s = list().find((x) => PREFIX + x.id === i.id), h = handleOf(i.id);
    ctx.togglePanel('pulse.pine', true);
    if (PREFIX + (open.id ?? 'draft') !== i.id) show({ id: s?.id ?? null, name: s?.name ?? (h ? nameOf(h) : 'Script'), source: s?.source ?? h?.source ?? '' });
  },
});

// The panel

let show = (next: typeof open): void => { open = next; write(DRAFT, open); };
/** Puts code from elsewhere (the chat) into the editor as a new script. */
export function openInEditor(name: string, source: string): void {
  app.ws.context().togglePanel('pulse.pine', true);
  show({ id: null, name, source });
}
const currentProblem = () => problems.get(slot(app.cell.id, running()));
export interface Outcome { name: string; source: string; problem: string | null; report: Report | null; plots: Record<string, number | null>; onChart: boolean }
export async function outcomeOf(): Promise<Outcome> {
  const p = currentProblem(), cell = app.cell.id, last = reports.get(slot(cell, running()))?.run;
  return { name: open.name, source: open.source, problem: p ? `${p.line ? `Line ${p.line}: ` : ''}${p.message}` : null, report: await reportOf(cell, running()), plots: { ...last?.plots }, onChart: !!handleOf(running()) };
}
/** Saves a script that the assistant wrote and runs it on the active chart. Its own earlier version of the same name is replaced; a script of yours never is. */
export async function runFor(name: string, source: string): Promise<Outcome> {
  if (!available) throw new Error('The Pine runtime is not installed. The person can add it with "npm run pine" in the pulse-charts folder.');
  const now = Date.now(), mine = stored();
  // What is open and not saved yet is kept as a script of its own.
  if (unsaved() && !STARTERS.includes(open.source)) {
    if (mine) change(mine.id, (s) => ({ ...s, source: open.source, updated: now, versions: [...s.versions, { at: s.updated || now, source: s.source }].slice(-KEEP) }));
    else save([...list(), { id: id(), name: open.name, source: open.source, favorite: false, updated: now, versions: [] }]);
  }
  const old = list().find((s) => s.assistant && s.name === name);
  let sid = old?.id;
  if (old) change(old.id, (s) => ({ ...s, source, updated: now, versions: s.source === source ? s.versions : [...s.versions, { at: s.updated, source: s.source }].slice(-KEEP) }));
  else { sid = id(); save([...list(), { id: sid, name, source, favorite: false, updated: now, versions: [], assistant: true }]); }
  show({ id: sid!, name, source });
  await run();
  if (!currentProblem()) await new Promise((r) => setTimeout(r, 400)); // the first result follows right after
  refresh('state');
  return outcomeOf();
}
const STARTERS = [NEW_INDICATOR, NEW_STRATEGY, NEW_LIBRARY];

type Tab = 'Problems' | 'Logs' | 'Backtest';
registerSidePanel({
  id: 'pulse.pine', title: 'Pine editor', icon: 'pulse-code', order: 7, width: 520, minWidth: 340, maxWidth: 1100, resizable: true, placement: 'column',
  mount(ctx, body, header) {
    body.classList.add('p-body', 'p-pine');
    let tab: Tab = 'Problems', drawn = 0, pending = 0, wide = false;
    const editor = new CodeEditor({ change: () => { open = { ...open, source: editor.value }; keepDraft(); bar(); }, run: () => void go(), save: () => keep() });
    let timer = 0;
    const keepDraft = () => { clearTimeout(timer); timer = window.setTimeout(() => write(DRAFT, open), 400); };
    const top = el('div', { class: 'bar' }), tabs = el('div', { class: 'p-tabs' }), out = el('div', { class: 'out' });

    const go = async () => { const b = top.querySelector<HTMLButtonElement>('.primary'); if (b) { b.disabled = true; b.textContent = 'Running…'; } await run(); if (currentProblem()) tab = 'Problems'; else if (declaration(open.source).kind === 'strategy') tab = 'Backtest'; drawAll(); };
    const keep = (then?: () => void): void => {
      const s = stored(), now = Date.now();
      if (s) {
        if (s.source !== open.source) change(s.id, (x) => ({ ...x, source: open.source, updated: now, versions: [...x.versions, { at: x.updated || now, source: x.source }].slice(-KEEP) }));
        app.toast(`“${s.name}” is saved.`, 'success');
        bar();
        return then?.();
      }
      askText('Save script', declaration(open.source).title || open.name, 'Save', (name) => {
        const before = running(), sid = id();
        save([...list(), { id: sid, name, source: open.source, favorite: false, updated: now, versions: [] }]);
        const onChart = handleOf(before);
        open = { ...open, id: sid, name };
        write(DRAFT, open);
        // The copy that ran as a draft carries on under the saved script's own id.
        if (onChart) { const inputs = onChart.inputValues(); onChart.remove(); ctx.addIndicator({ id: running(), name, script: open.source, language: 'pine', inputs }); }
        drawAll();
        then?.();
      });
    };
    /** Asks first when the open script has changes that are not saved. */
    const leave = (then: () => void) => {
      const plainStart = !open.id && STARTERS.includes(open.source);
      if (!unsaved() || plainStart) return then();
      openDialog('Unsaved changes', (b, close) => b.append(el('p', {}, `“${open.name}” has changes that are not saved.`), el('div', { class: 'p-actions' }, button('Cancel', close), button('Discard them', () => { close(); then(); }), button('Save', () => { close(); keep(then); }, 'btn primary'))));
    };
    const start = (name: string, source: string) => leave(() => show({ id: null, name, source }));
    const load = (s: Script) => leave(() => show({ id: s.id, name: s.name, source: s.source }));

    const library = () => openDialog('My scripts', (b, close) => {
      const rows = el('div', { class: 'p-list' });
      const draw = () => {
        const all = [...list()].sort((x, y) => Number(y.favorite) - Number(x.favorite) || y.updated - x.updated);
        rows.replaceChildren(...(all.length ? all.map((s) => el('div', { class: 'p-row' },
          el('button', { type: 'button', class: 'p-main', onclick: () => { close(); load(s); } }, el('b', {}, s.name), el('small', {}, [declaration(s.source).kind ?? 'script', s.updated ? `saved ${new Date(s.updated).toLocaleString()}` : 'example'].join(', '))),
          Object.assign(iconButton(ICONS.star, s.favorite ? `Remove ${s.name} from favorites` : `Add ${s.name} to favorites`, () => { change(s.id, (x) => ({ ...x, favorite: !x.favorite })); draw(); }), { ariaPressed: String(s.favorite) }),
          iconButton(ICONS.trash, `Delete ${s.name}`, () => confirmDialog('Delete script', `“${s.name}” and its ${s.versions.length} earlier versions will be deleted for good. Copies on charts stay there.`, 'Delete', () => { save(list().filter((x) => x.id !== s.id)); if (open.id === s.id) { open = { ...open, id: null }; write(DRAFT, open); drawAll(); } draw(); })),
        )) : [el('p', { class: 'empty' }, 'No scripts yet.')]));
      };
      draw();
      b.append(rows);
    });
    const history = () => openDialog(`Version history: ${open.name}`, (b, close) => {
      const s = stored(), all = [...(s?.versions ?? [])].reverse();
      b.append(all.length ? el('div', { class: 'p-list' }, ...all.map((v) => el('div', { class: 'p-row' }, el('span', { class: 'p-main' }, el('b', {}, new Date(v.at).toLocaleString()), el('small', {}, `${v.source.split('\n').length} lines, ${declaration(v.source).title || 'no title'}`)), button('View in editor', () => { close(); open = { ...open, source: v.source }; write(DRAFT, open); editor.value = v.source; drawAll(); app.toast('An earlier version is in the editor. Save to keep it.'); }))))
        : el('p', { class: 'empty' }, 'Every save keeps the version before it. This script has none yet.'));
    });
    const menu = (at: HTMLElement) => openMenu(at, [
      { id: 'i', label: 'New indicator', run: () => start('New indicator', NEW_INDICATOR) },
      { id: 's', label: 'New strategy', run: () => start('New strategy', NEW_STRATEGY) },
      { id: 'l', label: 'New library', run: () => start('New library', NEW_LIBRARY) },
      { id: 'o', label: 'My scripts…', separatorBefore: true, run: library },
      { id: 'c', label: 'Make a copy', run: () => leave(() => show({ id: null, name: `${open.name} copy`, source: open.source })) },
      ...(open.id ? [{ id: 'r', label: 'Rename…', run: () => askText('Rename script', open.name, 'Rename', (name) => { change(open.id!, (s) => ({ ...s, name })); open = { ...open, name }; write(DRAFT, open); bar(); }) }, { id: 'v', label: 'Version history…', run: history }] : []),
      { id: 'f', label: 'Open a file…', separatorBefore: true, run: async () => { const f = await pickFile('.pine,.txt,text/plain'); if (f) { const source = await f.text(); start(declaration(source).title || f.name.replace(/\.\w+$/, ''), source); } } },
      { id: 'e', label: 'Save as a file', run: () => saveFile(`${open.name.replace(/[^\w -]/g, '')}.pine`, open.source) },
    ] as Parameters<typeof openMenu>[1]);

    const bar = () => {
      const s = stored(), on = !!handleOf(running()), changed = unsaved(), kind = declaration(open.source).kind;
      const name = el<HTMLButtonElement>('button', { type: 'button', class: 'name', title: 'Scripts', 'aria-haspopup': 'menu', onclick: () => menu(name) }, el('b', {}, open.name), changed ? el('small', {}, s ? 'edited' : 'not saved') : null, el('span', { 'aria-hidden': 'true' }, '▾'));
      top.replaceChildren(name, el('span', { class: 'gap' }),
        ...(s ? [Object.assign(iconButton(ICONS.star, s.favorite ? 'Remove from favorites' : 'Add to favorites', () => { change(s.id, (x) => ({ ...x, favorite: !x.favorite })); bar(); }), { ariaPressed: String(s.favorite) })] : []),
        button('Save', () => keep(), 'btn', { disabled: !changed, title: 'Save (Cmd or Ctrl + S)' }),
        ...(on ? [button('Remove', () => { handleOf(running())?.remove(); drawAll(); }, 'btn', { title: 'Take it off the active chart' })] : []),
        button(on ? 'Update on chart' : 'Add to chart', () => void go(), 'btn primary', { disabled: !available || kind === 'library', title: 'Run (Cmd or Ctrl + Enter)' }));
    };
    const outcome = async () => {
      const cell = app.cell.id, p = problems.get(slot(cell, running())), kind = declaration(open.source).kind;
      tabs.replaceChildren(...(['Problems', 'Logs', 'Backtest'] as const).map((t) => el('button', { type: 'button', 'aria-pressed': t === tab, onclick: () => { tab = t; void outcome(); } }, t === 'Problems' && p ? 'Problems (1)' : t === 'Logs' && logs.length ? `Logs (${logs.length})` : t)));
      if (!available) {
        out.replaceChildren(el('p', {}, el('b', {}, 'Scripts need one more download.')), el('p', { class: 'note' }, 'The Pine runtime has a licence of its own (AGPL 3.0), so it does not come with Pulse Charts. In the pulse-charts folder run:'), el('pre', { class: 'command' }, 'npm run pine'), el('p', { class: 'note' }, 'Then restart Pulse Charts and reload this page. You can already write and save scripts.'));
        return;
      }
      if (tab === 'Problems') {
        editor.mark(p?.line ?? null);
        out.replaceChildren(p ? el('button', { type: 'button', class: 'problem', onclick: () => editor.mark(p.line) }, el('b', {}, p.line ? `Line ${p.line}` : 'Error'), ` ${p.message}`) : el('p', { class: 'empty' }, handleOf(running()) ? 'No problems. The script is running on the chart.' : 'Add the script to the chart to check it.'));
      } else if (tab === 'Logs') {
        const down = out.scrollHeight - out.scrollTop - out.clientHeight < 30;
        out.replaceChildren(...(logs.length ? [el('div', { class: 'logs' }, ...logs.slice(-400).map((l) => el('div', { class: l.level }, el('small', { class: 'num' }, new Date(l.at).toLocaleTimeString([], { hour12: false })), el('span', {}, l.text))))] : [el('p', { class: 'empty' }, 'Lines written with log.info(), log.warning() and log.error() appear here.')]));
        if (down) out.scrollTop = out.scrollHeight;
      } else {
        const r = await reportOf(cell, running());
        if (tab !== 'Backtest') return;
        const scroll = out.scrollTop;
        out.replaceChildren(...(r ? [strategyReport(r, false), el('div', { class: 'p-actions' }, button('Open full report', () => openReport(r)))] : [el('p', { class: 'empty' }, kind === 'strategy' ? 'Add the strategy to the chart to see how it did on the loaded candles.' : 'Only scripts that start with strategy() can be backtested. Choose New strategy to begin with one.')]));
        out.scrollTop = scroll;
      }
    };
    const drawAll = () => { if (!app.ws) return; bar(); void outcome(); };
    show = (next) => { open = next; write(DRAFT, open); editor.value = open.source; tab = 'Problems'; drawAll(); };
    refresh = (what) => {
      if (!body.isConnected || !body.clientWidth) return;
      if (what === 'state') return drawAll();
      if ((what === 'logs') !== (tab === 'Logs') && !(what === 'report' && tab === 'Backtest')) { if (what === 'logs') return; }
      clearTimeout(pending);
      pending = window.setTimeout(() => { drawn = Date.now(); void outcome(); }, Math.max(0, 700 - (Date.now() - drawn)));
    };
    const size = iconButton('<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>', 'Maximize', () => { wide = !wide; body.closest('.vela-panel')?.classList.toggle('p-max', wide); size.title = wide ? 'Back beside the chart' : 'Maximize'; size.setAttribute('aria-label', size.title); size.setAttribute('aria-pressed', String(wide)); });
    header.slot.append(size);
    editor.value = open.source;
    body.append(top, editor.root, el('div', { class: 'result' }, tabs, out));
    const offs = [app.on('market', drawAll)];
    onOtherWindow(KEY, drawAll);
    drawAll();
    return { onOpen: () => { drawAll(); editor.focus(); }, destroy: () => offs.forEach((f) => f?.()) };
  },
});
