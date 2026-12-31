// The trade journal: practice trades, past trades of the MT5 account, trades added by hand, and notes on the chart.
import { registerIcon, registerRendererLayer, registerSidePanel, registerWidgetAction } from '@luxalgo/vela/plugin';
import { tradesFromDeals } from '../shared/deals.ts';
import { money, periodStart, summarize, type Period, type Summary } from '../shared/paper.ts';
import type { DealsReply } from '../shared/protocol.ts';
import { brokerToUtc } from '../shared/time.ts';
import { ApiFailure } from './api.ts';
import { app, plain } from './app.ts';
import { ICONS, askText, button, confirmDialog, el, field, fixed, iconButton, id, openDialog, saveFile, select, svg, tone } from './dom.ts';
import { onOtherWindow } from './leader.ts';
import { barsOf } from './series.ts';
import { begin } from './sky.ts';
import { keyFor, read, write } from './store.ts';
import { FONT, legible, mix } from './theme.ts';
import { deleteTrade, marks, practiceAccount, repaint } from './trade.ts';

interface Entry { id: string; account: string; symbol: string; side: 'buy' | 'sell'; lots: number; opened: number; closed: number; price: number; exit: number; sl: number | null; tp: number | null; profit: number; currency: string; about: string }
interface ChartNote { id: string; symbol: string; time: number; price: number; text: string }
interface Saved { notes: Record<string, string>; own: Entry[]; onChart: ChartNote[] }
const key = () => keyFor(app.market.source, 'journal');
let saved: Saved = { notes: {}, own: [], onChart: [] };
const load = () => { saved = { ...{ notes: {}, own: [], onChart: [] }, ...read<Partial<Saved>>(key(), {}) }; };
const save = () => { write(key(), saved); refresh(); };
let past: Entry[] = [], pastAccount: DealsReply['account'] = null, pastError = '', loadedAt = 0;
let refresh = () => {};

const PERIODS: [Period, string][] = [['today', 'Today'], ['week', 'Week'], ['month', 'Month'], ['year', 'Year'], ['ytd', 'YTD'], ['all', 'All']];
const view = { account: 'all', period: 'all' as Period, onChart: true, ...read<object>('pulse.journal', {}) };
const saveView = () => write('pulse.journal', view);

function practiceEntries(): Entry[] {
  const a = practiceAccount();
  return a.trades.map((t) => ({ id: t.id, account: 'practice', symbol: t.symbol, side: t.side, lots: t.lots, opened: t.opened, closed: t.closed, price: t.price, exit: t.exit, sl: t.sl, tp: t.tp, profit: t.profit, currency: a.currency, about: t.note }));
}
/** The account history from MT5. PulseBridge can read it, never change it. */
async function loadPast(): Promise<void> {
  if (app.market.source === 'demo' || Date.now() - loadedAt < 20_000) return;
  loadedAt = Date.now();
  try {
    const reply = await app.market.request<DealsReply>('deals', 'live', {});
    pastAccount = reply.account;
    pastError = '';
    past = tradesFromDeals(reply.deals).map((t) => ({
      id: `mt5-${t.id}`, account: 'mt5', symbol: app.market.find(t.symbol)?.id ?? t.symbol, side: t.side, lots: t.lots, opened: brokerToUtc(app.market.rule, t.opened) * 1000, closed: brokerToUtc(app.market.rule, t.closed) * 1000,
      price: t.price, exit: t.exit, sl: t.sl, tp: t.tp, profit: t.profit, currency: reply.account?.currency ?? '', about: t.comment,
    }));
  } catch (e) {
    if (e instanceof ApiFailure) pastError = e.message;
  }
  refresh();
}
const accounts = (): [string, string][] => [['all', 'All accounts'], ['practice', 'Practice account'], ...(pastAccount ? [['mt5', `MT5 ${pastAccount.login}`] as [string, string]] : []), ...(saved.own.length ? [['own', 'Added by hand'] as [string, string]] : [])];
const everything = () => [...practiceEntries(), ...past, ...saved.own];
function chosen(): Entry[] {
  const from = periodStart(view.period, new Date());
  return everything().filter((t) => (view.account === 'all' || t.account === view.account) && t.closed >= from).sort((a, b) => b.closed - a.closed);
}
/** Balance before the first trade of the list, so that the drawdown has something to be measured against. */
function balanceBefore(list: Entry[]): number {
  const sum = (a: string) => list.filter((t) => t.account === a).reduce((s, t) => s + t.profit, 0), has = (a: string) => list.some((t) => t.account === a);
  return (has('practice') ? practiceAccount().balance - sum('practice') : 0) + (has('mt5') && pastAccount ? pastAccount.balance - sum('mt5') : 0);
}
const name = (symbol: string) => app.market.find(symbol)?.name ?? symbol;
const when = (ms: number, year = false) => new Date(ms).toLocaleString('en-GB', { timeZone: app.cell.displayTimezone || 'UTC', day: '2-digit', month: 'short', ...(year && { year: 'numeric' }), hour: '2-digit', minute: '2-digit' });
const digits = (symbol: string) => app.market.find(symbol)?.info.digits ?? 5;

/** Account value after every closed trade. One line in the theme's accent, with a crosshair that names the moment under it. */
function curve(s: Summary, currency: string): HTMLElement {
  const box = el('div', { class: 'curve' }), w = 340, h = 108, points = s.curve;
  if (points.length < 3) return box;
  const values = points.map((p) => p.value), low = Math.min(...values), high = Math.max(...values), span = high - low || 1, x = (i: number) => (i / (points.length - 1)) * w, y = (v: number) => 6 + (1 - (v - low) / span) * (h - 12);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(''), base = y(points[0]!.value).toFixed(1);
  box.innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Account value after each closed trade"><path class="zero" d="M0 ${base}H${w}"/><path class="line" d="${line}"/><path class="cross" d=""/></svg><i></i>`;
  const tip = el('div', { class: 'tip' }), dot = box.querySelector('i')!, cross = box.querySelector<SVGPathElement>('.cross')!;
  box.append(el('small', { class: 'num high' }, fixed(high, 0)), el('small', { class: 'num low' }, fixed(low, 0)), tip);
  const hide = () => { tip.style.opacity = dot.style.opacity = '0'; cross.setAttribute('d', ''); };
  box.onpointerleave = hide;
  box.onpointermove = (e) => {
    const r = box.getBoundingClientRect(), i = Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - r.x) / r.width) * (points.length - 1)))), p = points[i]!, left = (x(i) / w) * r.width;
    cross.setAttribute('d', `M${x(i)} 0V${h}`);
    dot.style.cssText = `opacity:1;left:${left}px;top:${(y(p.value) / h) * 100}%`;
    tip.replaceChildren(el('b', { class: 'num' }, `${fixed(p.value, 2)} ${currency}`), el('small', {}, i ? when(p.time, true) : 'Before the first trade'));
    tip.style.cssText = `opacity:1;${left < r.width / 2 ? `left:${left + 12}px` : `right:${r.width - left + 12}px`}`;
  };
  return box;
}

registerIcon('pulse-journal', svg(ICONS.journal));
registerSidePanel({
  id: 'pulse.journal', title: 'Journal', icon: 'pulse-journal', order: 5, width: 380, minWidth: 320, maxWidth: 760, resizable: true, placement: 'column',
  mount(_ctx, body) {
    body.classList.add('p-body', 'p-journal');
    let page = 40;
    const draw = () => {
      if (!body.isConnected || !body.clientWidth) return;
      if (!accounts().some(([a]) => a === view.account)) view.account = 'all';
      const list = chosen(), currencies = [...new Set(list.map((t) => t.currency))], currency = currencies[0] ?? practiceAccount().currency, mixed = currencies.length > 1, s = summarize(list, balanceBefore(list)), scroll = body.scrollTop;
      const fact = (n: string, v: string, cls = '') => el('div', {}, el('span', {}, n), el('b', { class: `num ${cls}` }, v));
      const toggle = el<HTMLInputElement>('input', { type: 'checkbox', checked: view.onChart, onchange: () => { view.onChart = toggle.checked; saveView(); refresh(); } });
      body.replaceChildren(
        el('div', { class: 'p-inline' }, select(accounts(), view.account, (v) => { view.account = v; page = 40; saveView(); refresh(); }, 'Account'), button('Add trade…', () => tradeDialog(null))),
        el('div', { class: 'p-tabs' }, ...PERIODS.map(([p, label]) => el('button', { type: 'button', 'aria-pressed': view.period === p, onclick: () => { view.period = p; page = 40; saveView(); refresh(); } }, label))),
        ...(mixed ? [el('p', { class: 'note' }, `These accounts use ${currencies.join(' and ')}. Choose one account to see its totals.`)] : [
          el('div', { class: 'net' }, el('span', {}, 'Net result'), el('b', { class: `num ${tone(s.net)}` }, money(s.net, currency))),
          curve(s, currency),
          el('div', { class: 'facts two' }, fact('Trades', String(s.trades)), fact('Win rate', s.wins + s.losses ? `${fixed(s.winRate, 1)}%` : '–'), fact('Profit factor', s.factor === null ? (s.wins ? 'No losses' : '–') : fixed(s.factor, 2)), fact('Average', s.trades ? money(s.average, '') : '–', tone(s.average)),
            fact('Best', s.trades ? money(s.bestTrade, '') : '–', tone(s.bestTrade)), fact('Worst', s.trades ? money(s.worstTrade, '') : '–', tone(s.worstTrade)), fact('Drawdown', s.drawdown ? `${fixed(s.drawdown, 2)}${balanceBefore(list) ? ` (${fixed(s.drawdownPct, 1)}%)` : ''}` : '–'), fact('In a row', s.streak ? `${Math.abs(s.streak)} ${s.streak > 0 ? 'won' : 'lost'}` : '–')),
        ]),
        ...(pastError ? [el('p', { class: 'note' }, pastError)] : []),
        el('label', { class: 'field' }, el('span', {}, 'Show these trades on the charts'), toggle),
        list.length ? el('div', { class: 'table' }, el('table', {}, el('thead', {}, el('tr', {}, ...['Market', 'Lots', 'Closed', 'Result', ''].map((t) => el('th', {}, t)))), el('tbody', {}, ...list.slice(0, page).map((t) => el('tr', { onclick: () => tradeDialog(t) },
          el('td', {}, el('button', { type: 'button', class: 'link' }, name(t.symbol)), ' ', el('small', {}, t.side === 'buy' ? 'Buy' : 'Sell')), el('td', { class: 'num' }, String(t.lots)), el('td', { class: 'num' }, when(t.closed)), el('td', { class: `num ${tone(t.profit)}` }, money(t.profit, mixed ? t.currency : '').trim()), el('td', { title: saved.notes[t.id] || t.about || '' }, saved.notes[t.id] || t.about ? '✎' : ''))))))
          : el('p', { class: 'empty' }, view.period === 'all' ? 'No closed trades yet. Practice trades appear here as soon as they are closed.' : 'No trades were closed in this period.'),
        ...(list.length > page ? [button(`Show ${Math.min(100, list.length - page)} more`, () => { page += 100; draw(); })] : []),
        el('h4', {}, 'Notes on the charts'),
        ...(saved.onChart.length ? [el('div', { class: 'p-list free' }, ...[...saved.onChart].sort((a, b) => b.time - a.time).map((n) => el('div', { class: 'p-row' }, el('button', { type: 'button', class: 'p-main', onclick: () => void jump(n.symbol, n.time, n.time) }, n.text, el('small', {}, `${name(n.symbol)}, ${when(n.time, true)}`)),
          iconButton(ICONS.journal, 'Edit note', () => editNote(n)), iconButton(ICONS.trash, 'Delete note', () => confirmDialog('Delete note', `“${n.text}” will be deleted for good.`, 'Delete', () => { saved.onChart = saved.onChart.filter((x) => x.id !== n.id); save(); })))))]
          : [el('p', { class: 'empty' }, 'Right-click a chart and choose “Journal note here…”.')]),
        el('div', { class: 'p-actions start' }, button('Export as CSV', () => exportCsv(list), 'btn', { disabled: !list.length })),
      );
      body.scrollTop = scroll;
    };
    refresh = () => { publish(); draw(); };
    const off = app.on('trades', () => refresh());
    const timer = setInterval(() => { if (body.clientWidth && !document.hidden) void loadPast(); }, 30_000);
    setTimeout(() => { load(); onOtherWindow(key(), () => { load(); refresh(); }); refresh(); void loadPast(); });
    return { onOpen: () => { setTimeout(draw); void loadPast(); }, destroy: () => { off(); clearInterval(timer); } };
  },
});

/** Hands the chosen trades to the layer that draws them. Practice trades are always drawn there. */
function publish(): void {
  marks.list = view.onChart ? chosen().filter((t) => t.account !== 'practice').slice(0, 1000) : [];
  marks.practice = view.onChart;
  repaint();
}
/** Opens a market at a moment, with enough history loaded to reach it. */
async function jump(symbol: string, from: number, to: number): Promise<void> {
  if (!app.market.find(symbol)) return app.toast(`${symbol} is not in your broker’s list.`, 'error');
  const { cell } = app, minutes = (tf: string) => ({ '1D': 1440, '1W': 10_080, '1M': 43_200 })[tf] ?? Number(tf), far = (tf: string) => (Date.now() - from) / (minutes(tf) * 60_000) + 100;
  // A minute chart cannot reach a trade from last year, so take the finest timeframe that can.
  const tf = [cell.timeframe, '5', '15', '60', '240', '1D'].find((t) => minutes(t) >= minutes(cell.timeframe) && far(t) < 20_000) ?? '1D', bar = minutes(tf) * 60_000;
  if (plain(cell.symbol) !== symbol) app.show(symbol);
  if (cell.timeframe !== tf) cell.setTimeframe(tf);
  const { chart } = cell;
  await chart.ready();
  await chart.historyComplete();
  const wanted = Math.ceil(far(tf));
  if (wanted > (chart.market.bars ?? 0)) { await chart.setMarket({ bars: wanted }); await chart.historyComplete(); }
  // Counted in candles, because weekends take no space on the chart.
  const bars = barsOf(chart), a = bars.findIndex((b) => b.time + bar > from), b = bars.findLastIndex((x) => x.time <= to), side = Math.max(45, b - a);
  if (a >= 0 && b >= 0) chart.setVisibleRange({ from: bars[Math.max(0, a - side)]!.time, to: bars[b + side]?.time ?? bars.at(-1)!.time + 5 * bar });
}

/** Details and a note for any trade; every field for one that was added by hand. */
function tradeDialog(t: Entry | null): void {
  const own = !t || t.account === 'own';
  openDialog(t ? `${name(t.symbol)}, ${t.side === 'buy' ? 'buy' : 'sell'} ${t.lots}` : 'Add a trade', (body, end) => {
    const local = (ms: number) => { const d = new Date(ms); return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
    const text = (v: string | number, props = {}) => el<HTMLInputElement>('input', { type: 'text', value: String(v), ...props }), day = (ms: number) => el<HTMLInputElement>('input', { type: 'datetime-local', value: local(ms) });
    const symbol = text(t?.symbol ?? app.symbol), side = select([['buy', 'Buy'], ['sell', 'Sell']], t?.side ?? 'buy', () => {}), lots = text(t?.lots ?? 0.1), opened = day(t?.opened ?? Date.now() - 3_600_000), closed = day(t?.closed ?? Date.now()), price = text(t?.price ?? ''), exit = text(t?.exit ?? ''), profit = text(t?.profit ?? ''), currency = text(t?.currency ?? practiceAccount().currency);
    const note = el<HTMLTextAreaElement>('textarea', { class: 'wide', rows: 5, value: t ? saved.notes[t.id] ?? (own || t.account === 'mt5' ? '' : t.about) : '', placeholder: 'What did you see, and what would you do differently?', 'aria-label': 'Note' });
    const row = (n: string, v: string, cls = '') => el('div', {}, el('span', {}, n), el('b', { class: `num ${cls}` }, v)), d = t ? digits(t.symbol) : 5;
    if (own) body.append(field('Market', symbol), field('Side', side), field('Lots', lots), field('Opened', opened), field('Closed', closed), field('Entry', price), field('Exit', exit), field('Result', profit), field('Currency', currency));
    else body.append(el('div', { class: 'facts' }, row('Opened', `${when(t.opened, true)} at ${fixed(t.price, d)}`), row('Closed', `${when(t.closed, true)} at ${fixed(t.exit, d)}`), ...(t.sl ? [row('Stop loss', fixed(t.sl, d))] : []), ...(t.tp ? [row('Take profit', fixed(t.tp, d))] : []),
      ...(t.sl && t.sl !== t.price ? [row('Result in R', `${fixed(((t.exit - t.price) * (t.side === 'buy' ? 1 : -1)) / Math.abs(t.price - t.sl), 2)} R`)] : []), row('Result', money(t.profit, t.currency), tone(t.profit))));
    body.append(el('h4', {}, 'Note'), note, el('div', { class: 'p-actions' },
      ...(t && t.account !== 'mt5' ? [button('Delete…', () => confirmDialog('Delete trade', 'This trade and its note will be deleted for good.', 'Delete', () => { delete saved.notes[t.id]; if (own) saved.own = saved.own.filter((x) => x.id !== t.id); else deleteTrade(t.id); save(); end(); }), 'btn danger')] : []),
      ...(t ? [button('Show on chart', () => { end(); void jump(t.symbol, t.opened, t.closed); })] : []),
      button('Save', () => {
        let target = t?.id ?? id();
        if (own) {
          const n = (i: HTMLInputElement) => Number(i.value.replace('−', '-').replace(',', '.')), from = new Date(opened.value).getTime(), to = new Date(closed.value).getTime(), market = app.market.find(symbol.value.toUpperCase().replace('/', ''))?.id ?? symbol.value.trim();
          if (!market || !(n(lots) > 0) || !(n(price) > 0) || !(n(exit) > 0) || !profit.value.trim() || !Number.isFinite(n(profit)) || !(to >= from)) return app.toast('Fill in market, lots, entry, exit, result, and a closing time after the opening time.', 'error');
          const entry: Entry = { id: target, account: 'own', symbol: market, side: side.value as Entry['side'], lots: n(lots), opened: from, closed: to, price: n(price), exit: n(exit), sl: null, tp: null, profit: n(profit), currency: currency.value.trim().toUpperCase() || 'USD', about: '' };
          saved.own = [...saved.own.filter((x) => x.id !== target), entry];
        }
        if (note.value.trim()) saved.notes[target] = note.value.trim(); else delete saved.notes[target];
        save();
        end();
      }, 'btn primary')));
  });
}
const editNote = (n: ChartNote) => askText('Journal note', n.text, 'Save', (text) => { n.text = text; if (!saved.onChart.includes(n)) saved.onChart.push(n); save(); });

function exportCsv(list: Entry[]): void {
  const cell = (v: string | number | null) => { const s = String(v ?? ''); return /[",\n;]/.test(s) || /^[=+@]/.test(s) ? `"${s.replace(/^([=+@])/, "'$1").replaceAll('"', '""')}"` : s; };
  const rows = [['Account', 'Market', 'Side', 'Lots', 'Opened', 'Closed', 'Entry', 'Exit', 'Stop loss', 'Take profit', 'Result', 'Currency', 'Note'], ...list.map((t) => [t.account, t.symbol, t.side, t.lots, new Date(t.opened).toISOString(), new Date(t.closed).toISOString(), t.price, t.exit, t.sl, t.tp, t.profit, t.currency, saved.notes[t.id] ?? t.about])];
  saveFile('pulse-journal.csv', rows.map((r) => r.map(cell).join(',')).join('\n'), 'text/csv');
}

registerWidgetAction({
  id: 'pulse.note', target: 'context:body', icon: 'pulse-journal', order: 4, label: 'Journal note here…', when: (c) => c.pointer?.price != null && c.pointer.time != null,
  run: (c) => { const { price, time } = c.pointer!; editNote({ id: id(), symbol: app.symbol, time: time!, price: price!, text: '' }); },
});
registerRendererLayer({
  id: 'pulse.notes', placement: 'above-data',
  create: () => {
    let canvas: HTMLCanvasElement;
    return {
      mount(c) { canvas = c; },
      render(args) {
        const { coords, scale, bounds } = args, cell = app.ws?.cells().find((c) => c.host.contains(canvas)), symbol = cell ? plain(cell.symbol) : '', mine = saved.onChart.filter((n) => n.symbol === symbol);
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds), { ground, text, accent } = app.theme;
        ctx.font = `11px ${FONT}`;
        ctx.textBaseline = 'middle';
        for (const n of mine) {
          const x = coords.timeToX(n.time), y = coords.priceToY(n.price, scale, bounds), label = n.text.length > 34 ? `${n.text.slice(0, 32)}…` : n.text, w = ctx.measureText(label).width + 14;
          if (x < -w || x > coords.width) continue;
          ctx.strokeStyle = legible(accent, ground);
          ctx.fillStyle = mix(ground, text, 0.1);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + 8, y - 14);
          ctx.stroke();
          ctx.beginPath();
          ctx.roundRect(x + 8, y - 24, w, 20, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = text;
          ctx.fillText(label, x + 15, y - 13.5);
        }
        ctx.restore();
      },
      destroy() {},
    };
  },
});
