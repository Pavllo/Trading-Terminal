// Alerts on a price, a line drawing or an indicator. They are watched while Pulse Charts is open in a browser.
import { registerDrawingAction, registerIcon, registerLegendAction, registerRendererLayer, registerSidePanel, registerWidgetAction, registerWidgetAttachment, type WidgetContext } from '@luxalgo/vela/plugin';
import type { ChartCell } from '@luxalgo/vela/workspace';
import { ALERT_LINES, CONDITIONS, lineAt, resting, triggered, type Alert, type Anchor, type Condition, type Subject } from '../shared/alerts.ts';
import { app, plain } from './app.ts';
import { ICONS, button, confirmDialog, el, field, fixed, iconButton, id, openDialog, select, svg } from './dom.ts';
import { isLeader, onOtherWindow } from './leader.ts';
import { lastTwo, nameOf, plotsOf } from './series.ts';
import { begin } from './sky.ts';
import { keyFor, read, write } from './store.ts';
import { alpha, legible } from './theme.ts';

interface Fired { id: string; at: number; symbol: string; text: string }
const key = () => keyFor(app.market.source, 'alerts'), logKey = () => keyFor(app.market.source, 'alertlog');
let alerts: Alert[] = [], log: Fired[] = [];
const save = () => { write(key(), alerts); follow(); app.emit('alerts', undefined); };

const digitsOf = (symbol: string) => app.market.find(symbol)?.info.digits ?? 5;
const priceText = (symbol: string, p: number) => fixed(p, digitsOf(symbol));
const subjectText = (s: Subject) => (s.kind === 'price' ? 'Price' : `${s.title}${s.plotTitle && s.plotTitle !== s.title ? ` ${s.plotTitle}` : ''} (${s.timeframe})`);
export function describe(a: Alert): string {
  const what = CONDITIONS.find(([c]) => c === a.condition)![1].toLowerCase();
  const target = a.target.kind === 'drawing' ? a.target.title : a.subject.kind === 'price' ? priceText(a.symbol, a.target.price) : String(a.target.price);
  return `${subjectText(a.subject)} ${what} ${target}`;
}

// Watching

const before = new Map<string, number | null>();
let stops = new Map<string, () => void>();
function follow(): void {
  const wanted = new Set(alerts.filter((a) => a.on).map((a) => app.market.find(a.symbol)?.info.name).filter((n): n is string => !!n));
  for (const [name, stop] of stops) if (!wanted.has(name)) { stop(); stops.delete(name); }
  for (const name of wanted) if (!stops.has(name)) stops.set(name, app.market.watch(name, () => check(name)));
}
const chartsOf = (symbol: string): ChartCell[] => app.ws.cells().filter((c) => plain(c.symbol) === symbol);

function drawingPrice(symbol: string, drawing: string): number | null {
  const time = app.market.toChart(app.market.brokerNow(), 'M1');
  for (const c of chartsOf(symbol)) {
    const v = c.chart.drawings.valueAt(drawing, time);
    if (v !== null && v !== undefined) return v;
  }
  const doc = read<{ drawings?: { id: string; type: string; anchors: Anchor[] }[] } | null>(keyFor(app.market.source, `drawings.${symbol}`), null);
  const d = doc?.drawings?.find((x) => x.id === drawing);
  return d ? lineAt(d.type, d.anchors, time) : null;
}
/** Value minus target now, or null when the alert cannot be judged. */
function distance(a: Alert, bid: number): number | null {
  const target = a.target.kind === 'price' ? a.target.price : drawingPrice(a.symbol, a.target.id);
  if (target === null) return null;
  const s = a.subject;
  if (s.kind === 'price') return bid - target;
  const cell = chartsOf(a.symbol).find((c) => c.timeframe === s.timeframe);
  const handle = cell?.chart.indicators().find((h) => (h.nativeType ?? nameOf(h)) === s.type);
  const plot = handle && plotsOf(cell!.chart, handle.id).find((p) => p.key === s.plot);
  const value = plot ? lastTwo(plot)[0] : null;
  return value === null ? null : value - target;
}
function check(name: string): void {
  if (!isLeader() || !app.ws || app.ws.replay.state.active) return;
  const now = Date.now(), tick = app.market.ticks.get(name);
  if (!tick?.bid) return;
  let changed = false;
  for (const a of alerts) {
    if (app.market.find(a.symbol)?.info.name !== name) continue;
    const d = distance(a, tick.bid), last = before.get(a.id) ?? null;
    if (d !== null) before.set(a.id, d);
    if (resting(a, now) || !triggered(a.condition, last, d)) continue;
    a.fired = now;
    if (a.repeat === 'once') a.on = false;
    changed = true;
    announce(a.symbol, a.message || describe(a), a);
  }
  if (changed) save();
}

let sound: AudioContext | null = null;
function beep(): void {
  try {
    sound ??= new AudioContext();
    [0, 0.18].forEach((at, i) => {
      const o = sound!.createOscillator(), g = sound!.createGain(), t = sound!.currentTime + at;
      o.frequency.value = i ? 1175 : 880;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g).connect(sound!.destination);
      o.start(t);
      o.stop(t + 0.32);
    });
  } catch { /* no sound on this device */ }
}
export function announce(symbol: string, text: string, how: { sound: boolean; popup: boolean }): void {
  const name = app.market.find(symbol)?.name ?? symbol;
  log = [{ id: id(), at: Date.now(), symbol, text }, ...log].slice(0, 200);
  write(logKey(), log);
  unseen++;
  app.toast(`${name}: ${text}`);
  if (how.sound) beep();
  if (how.popup && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(name, { body: text, icon: '/icon.svg', tag: `${symbol}${text}` });
    n.onclick = () => { focus(); app.show(symbol); n.close(); };
  }
  app.emit('alerts', undefined);
}

// Creating and changing

interface Draft { symbol: string; price?: number; drawing?: { id: string; title: string }; indicator?: string }
export function editAlert(draft: Draft | Alert): void {
  const old = 'condition' in draft ? draft : null, symbol = draft.symbol, digits = digitsOf(symbol);
  const a: Alert = old ? structuredClone(old) : {
    id: id(), symbol, subject: { kind: 'price' }, condition: 'cross',
    target: (draft as Draft).drawing ? { kind: 'drawing', ...(draft as Draft).drawing! } : { kind: 'price', price: Number(((draft as Draft).price ?? app.market.quote(symbol)?.bid ?? 0).toFixed(digits)) },
    repeat: 'once', message: '', on: true, created: Date.now(), fired: null, sound: true, popup: true,
  };
  // Anything with a line on a chart of this symbol can be the subject.
  const subjects: { id: string; text: string; subject: Subject; value: number | null }[] = [{ id: 'price', text: 'Price', subject: { kind: 'price' }, value: null }];
  for (const cell of chartsOf(symbol)) for (const h of cell.chart.indicators()) for (const p of plotsOf(cell.chart, h.id)) {
    const type = h.nativeType ?? nameOf(h);
    const subject: Subject = { kind: 'indicator', type, title: nameOf(h), plot: p.key, plotTitle: p.title, timeframe: cell.timeframe };
    const sid = `${type}|${p.key}|${cell.timeframe}`;
    if (!subjects.some((s) => s.id === sid)) subjects.push({ id: sid, text: subjectText(subject), subject, value: lastTwo(p)[0] });
    if (!old && (draft as Draft).indicator === h.id && a.subject.kind === 'price') { a.subject = subject; a.target = { kind: 'price', price: Number((lastTwo(p)[0] ?? 0).toPrecision(6)) }; }
  }
  const idOf = (s: Subject) => (s.kind === 'price' ? 'price' : `${s.type}|${s.plot}|${s.timeframe}`);
  const doc = read<{ drawings?: { id: string; type: string }[] } | null>(keyFor(app.market.source, `drawings.${symbol}`), null);
  const lines = (doc?.drawings ?? []).filter((d) => ALERT_LINES.includes(d.type)).map((d, i): [string, string] => [d.id, `${LINE_NAMES[d.type] ?? d.type} ${i + 1}`]);

  openDialog(old ? 'Change alert' : `Alert on ${app.market.find(symbol)?.name ?? symbol}`, (body, close) => {
    const draw = () => {
      const number = el<HTMLInputElement>('input', { type: 'number', step: 'any', value: a.target.kind === 'price' ? String(a.target.price) : '', oninput: () => { a.target = { kind: 'price', price: Number(number.value) }; } });
      const what = select(subjects.map((s): [string, string] => [s.id, s.text]), idOf(a.subject), (v) => {
        const s = subjects.find((x) => x.id === v)!;
        a.subject = s.subject;
        if (s.value !== null) a.target = { kind: 'price', price: Number(s.value.toPrecision(6)) };
        else a.target = { kind: 'price', price: Number((app.market.quote(symbol)?.bid ?? 0).toFixed(digits)) };
        draw();
      });
      const target = select([['value', 'A value'], ...lines], a.target.kind === 'drawing' ? a.target.id : 'value', (v) => {
        a.target = v === 'value' ? { kind: 'price', price: Number((app.market.quote(symbol)?.bid ?? 0).toFixed(digits)) } : { kind: 'drawing', id: v, title: lines.find(([l]) => l === v)![1] };
        draw();
      });
      const message = el<HTMLInputElement>('input', { type: 'text', value: a.message, maxLength: 200, placeholder: describe(a), oninput: () => { a.message = message.value; } });
      const check = (label: string, value: boolean, set: (v: boolean) => void) => { const c = el<HTMLInputElement>('input', { type: 'checkbox', checked: value, onchange: () => set(c.checked) }); return field(label, c); };
      body.replaceChildren(
        field('When', what), field('Is', select(CONDITIONS, a.condition, (v: Condition) => { a.condition = v; message.placeholder = describe(a); })),
        ...(lines.length && a.subject.kind === 'price' ? [field('Compared with', target)] : []), ...(a.target.kind === 'price' ? [field('Value', number)] : []),
        field('How often', select([['once', 'Once, then switch off'], ['each', 'Every time, at most once a minute']], a.repeat, (v) => { a.repeat = v; })), field('Message', message),
        check('Play a sound', a.sound, (v) => { a.sound = v; }), check('Show a system notification', a.popup, (v) => { a.popup = v; }),
        el('p', { class: 'note' }, 'Alerts are checked while Pulse Charts is open in your browser and MT5 is connected.', a.subject.kind === 'indicator' ? ' This one also needs the indicator to stay on a chart of the same timeframe.' : ''),
        el('div', { class: 'p-actions' }, button('Cancel', close), button(old ? 'Save' : 'Create alert', () => {
          if (a.target.kind === 'price' && !Number.isFinite(a.target.price)) return app.toast('Enter a value first.', 'error');
          a.on = true;
          a.fired = null;
          before.delete(a.id);
          alerts = old ? alerts.map((x) => (x.id === a.id ? a : x)) : [a, ...alerts];
          if (a.popup && 'Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
          save();
          close();
          if (!old) app.toast(`Alert set: ${describe(a)}`, 'success');
        }, 'btn primary')),
      );
    };
    draw();
  });
}
/** A simple alert, set without the dialog. */
export function addAlert(symbol: string, price: number, condition: Condition, message = ''): string {
  const a: Alert = { id: id(), symbol, subject: { kind: 'price' }, condition, target: { kind: 'price', price: Number(price.toFixed(digitsOf(symbol))) }, repeat: 'once', message: message.slice(0, 200), on: true, created: Date.now(), fired: null, sound: true, popup: true };
  alerts = [a, ...alerts];
  save();
  return describe(a);
}
const LINE_NAMES: Record<string, string> = { trendline: 'Trend line', ray: 'Ray', extendedline: 'Extended line', hline: 'Horizontal line', hray: 'Horizontal ray' };

// Where alerts can be made from

registerIcon('pulse-bell', svg(ICONS.bell));
const atPointer = (ctx: WidgetContext) => editAlert({ symbol: app.symbol, ...(ctx.pointer?.price != null && ctx.pointer.paneKind !== 'study' && { price: ctx.pointer.price }) });
registerWidgetAction({ id: 'pulse.alert.body', target: 'context:body', icon: 'pulse-bell', order: 1, get label() { return 'Add an alert here…'; }, when: (c) => c.pointer?.paneKind === 'price', run: atPointer });
registerWidgetAction({ id: 'pulse.alert.axis', target: 'context:price-axis', icon: 'pulse-bell', order: 1, label: 'Add an alert at this price…', run: atPointer });
registerWidgetAction({ id: 'pulse.alert.new', target: 'topbar', align: 'right', order: 1, icon: 'pulse-bell', iconOnly: true, label: 'New alert', run: () => editAlert({ symbol: app.symbol }) });
registerDrawingAction({ id: 'pulse.alert', icon: 'pulse-bell', label: 'Alert on this line', surfaces: ['toolbar', 'menu'], when: (d) => ALERT_LINES.includes(d.type), run: (_c, d) => editAlert({ symbol: app.symbol, drawing: { id: d.id, title: LINE_NAMES[d.type] ?? 'Line' } }) });
registerLegendAction({ id: 'pulse.alert', icon: 'pulse-bell', tooltip: 'Alert on this indicator', when: (i) => plotsOf(app.cell.chart, i.id).length > 0, run: (_c, i) => editAlert({ symbol: app.symbol, indicator: i.id }) });

let unseen = 0;
registerSidePanel({
  id: 'pulse.alerts', title: 'Alerts', icon: 'pulse-bell', order: 2, width: 300, minWidth: 240, maxWidth: 520, resizable: true, placement: 'column',
  mount(_ctx, body, header) {
    body.classList.add('p-body');
    let tab: 'Alerts' | 'Log' = 'Alerts';
    const tabs = el('div', { class: 'p-tabs' }), list = el('div', { class: 'p-list free' });
    const draw = () => {
      tabs.replaceChildren(...(['Alerts', 'Log'] as const).map((t) => el('button', { type: 'button', 'aria-pressed': t === tab, onclick: () => { tab = t; draw(); } }, t === 'Alerts' ? `Alerts (${alerts.filter((a) => a.on).length})` : 'Log')));
      if (tab === 'Alerts') {
        list.replaceChildren(...(alerts.length ? alerts.map((a) => el('div', { class: `p-row${a.on ? '' : ' resting'}` },
          el('button', { type: 'button', class: 'p-main', onclick: () => editAlert(a) }, el('b', {}, app.market.find(a.symbol)?.name ?? a.symbol), el('small', {}, a.message || describe(a)), a.fired ? el('small', {}, `Went off ${new Date(a.fired).toLocaleString()}`) : null),
          Object.assign(iconButton(a.on ? ICONS.pause : ICONS.play, a.on ? 'Switch off' : 'Switch on again', () => { a.on = !a.on; a.fired = null; before.delete(a.id); save(); }), {}),
          iconButton(ICONS.trash, 'Delete alert', () => { alerts = alerts.filter((x) => x !== a); save(); }))) : [el('p', { class: 'empty' }, 'No alerts yet. Right-click a chart at the price you want, or press the bell.')]));
      } else {
        list.replaceChildren(...(log.length ? [...log.map((f) => el('button', { type: 'button', class: 'p-row p-main', onclick: () => app.show(f.symbol) }, el('b', {}, app.market.find(f.symbol)?.name ?? f.symbol), el('small', {}, f.text), el('small', {}, new Date(f.at).toLocaleString()))),
          button('Clear the log', () => confirmDialog('Clear the log', 'All entries will be removed.', 'Clear', () => { log = []; write(logKey(), log); draw(); }))] : [el('p', { class: 'empty' }, 'Nothing has gone off yet.')]));
      }
    };
    header.slot.append(iconButton(ICONS.plus, 'New alert', () => editAlert({ symbol: app.symbol })));
    body.append(tabs, list);
    const off = app.on('alerts', draw);
    draw();
    return { onOpen: () => { unseen = 0; draw(); app.emit('alerts', undefined); }, destroy: off };
  },
});

registerWidgetAttachment({
  id: 'pulse.alerts',
  mount(ctx) {
    alerts = read<Alert[]>(key(), []);
    log = read<Fired[]>(logKey(), []);
    // The library's own bell only knows about scripts. Its messages go into the same log as everything else.
    ctx.topbar.setVisible('alerts', false);
    onOtherWindow(key(), () => { alerts = read<Alert[]>(key(), []); follow(); app.emit('alerts', undefined); });
    onOtherWindow(logKey(), () => { log = read<Fired[]>(logKey(), []); app.emit('alerts', undefined); });
    const badge = app.on('alerts', () => { ctx.sidebar.setBadge('pulse.alerts', ctx.panels.openId() === 'pulse.alerts' ? null : unseen || null); app.ws?.cells().forEach((c) => c.chart.resize()); });
    setTimeout(() => {
      follow();
      const listen = (cid: string) => { const cell = app.ws.cell(cid)!; (cell.chart.on as (e: string, f: (a: { message: string; title?: string }) => void) => void)('alert', (a) => announce(plain(cell.symbol), a.message || a.title || 'Script alert', { sound: true, popup: true })); };
      app.ws.cells().forEach((c) => listen(c.id));
      app.ws.on('cell:created', ({ id: cid }) => listen(cid));
    });
    return badge;
  },
});

/** Price alerts of the symbol on screen, as thin lines with a bell. */
registerRendererLayer({
  id: 'pulse.alertlines', placement: 'above-data',
  create: () => {
    let canvas: HTMLCanvasElement;
    return {
      mount(c) { canvas = c; },
      hasContent: () => alerts.some((a) => a.on),
      render(args) {
        const { coords, scale, bounds } = args;
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds), cell = app.ws?.cells().find((c) => c.host.contains(canvas));
        const color = legible(app.theme.accent, app.theme.ground);
        ctx.font = '11px system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        for (const a of cell ? alerts : []) {
          if (!a.on || a.subject.kind !== 'price' || a.target.kind !== 'price' || a.symbol !== plain(cell!.symbol)) continue;
          const y = Math.round(coords.priceToY(a.target.price, scale, bounds)) + 0.5;
          if (y < bounds.top || y > bounds.top + bounds.height) continue;
          ctx.strokeStyle = alpha(color, 0.55);
          ctx.setLineDash([2, 4]);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(coords.width, y);
          ctx.stroke();
          ctx.setLineDash([]);
          const x = coords.width - 20;
          ctx.translate(x, y - 7);
          ctx.scale(14 / 24, 14 / 24);
          ctx.fillStyle = app.theme.ground;
          ctx.fillRect(-4, -2, 32, 28);
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.stroke(BELL);
          ctx.setTransform(coords.dpr, 0, 0, coords.dpr, 0, 0);
          ctx.lineWidth = 1;
        }
        ctx.restore();
      },
    };
  },
});
const BELL = new Path2D('M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16ZM10 21h4');
