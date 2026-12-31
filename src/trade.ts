// Practice trading: the order panel, the positions under the charts, and their lines on the chart.
// Everything here stays in this browser. Pulse Charts has no way to send an order to MetaTrader 5.
import { registerIcon, registerRendererLayer, registerSidePanel, registerWidgetAction, registerWidgetAttachment, type DockedStrip, type WidgetContext } from '@luxalgo/vela/plugin';
import type { OHLCV } from '@luxalgo/vela';
import { close, entryPrice, exitPrice, lotsForRisk, marginOf, money, newAccount, onCandle, onQuote, open, openProfit, pipValue, problem, profitOf, roundLots, type Account, type Contract, type Happened, type Order, type OrderType, type Position, type Quote, type Side } from '../shared/paper.ts';
import { announce } from './alerts.ts';
import { app, plain } from './app.ts';
import { ICONS, button, confirmDialog, el, field, fixed, iconButton, id, openDialog, select, signed, svg, tone } from './dom.ts';
import { isLeader, onOtherWindow } from './leader.ts';
import { barsOf } from './series.ts';
import { begin } from './sky.ts';
import { keyFor, read, write } from './store.ts';
import { alpha, legible, mix } from './theme.ts';

const key = () => keyFor(app.market.source, 'paper');
let account: Account = newAccount();
/** While a chart is being replayed, trades go to an account of their own that starts with every replay. */
let practice: Account | null = null;
export const current = (): Account => practice ?? account;
export const inReplay = () => !!practice;
const load = () => { account = { ...newAccount(), ...read<Partial<Account>>(key(), {}) }; };
export function commit(): void {
  if (!practice) write(key(), account);
  app.emit('trades', undefined);
}

/** What the journal wants to see on the charts besides open positions. */
export const marks: { practice: boolean; list: { symbol: string; side: Side; opened: number; closed: number; price: number; exit: number; profit: number }[] } = { practice: true, list: [] };
export const practiceAccount = () => account;
export function deleteTrade(tradeId: string): void { account.trades = account.trades.filter((t) => t.id !== tradeId); commit(); }

// Contracts, prices and currencies

const SIZES: Record<string, number> = { Forex: 100_000, Metals: 100 };
export function contractOf(symbol: string): Contract | null {
  const i = app.market.find(symbol);
  if (!i) return null;
  const { digits, contract, lotStep, profit } = i.info;
  return { symbol: i.id, digits, profit: profit || 'USD', size: contract || (i.info.base === 'XAG' ? 5000 : SIZES[i.kind] ?? 1), step: lotStep || 0.01, pip: 10 ** -digits * (i.kind === 'Forex' && digits % 2 ? 10 : 1) };
}
/** Quote for trading: live, or the replayed candle with today's spread. */
export function quoteOf(symbol: string): Quote | null {
  const q = app.market.quote(symbol);
  if (!practice) return q?.bid ? q : null;
  const bar = replayed.get(symbol);
  return bar ? { bid: bar.close, ask: bar.close + (q ? q.ask - q.bid : 0) } : null;
}
const watched = new Map<string, () => void>();
function want(symbol: string): void {
  const name = app.market.find(symbol)?.info.name;
  if (name && !watched.has(symbol)) watched.set(symbol, app.market.watch(name, () => { tick(symbol); }));
}
export function rate(currency: string): number | null {
  const own = current().currency;
  if (currency === own) return 1;
  for (const [pair, flip] of [[currency + own, false], [own + currency, true]] as const) {
    if (!app.market.find(pair)) continue;
    want(pair);
    const bid = app.market.quote(pair)?.bid;
    if (bid) return flip ? 1 / bid : bid;
  }
  // Neither side is quoted against the account currency, so go through the dollar.
  if (own !== 'USD' && currency !== 'USD') { const a = usd(currency), b = usd(own); return a && b ? a / b : null; }
  return null;
}
function usd(currency: string): number | null {
  for (const [pair, flip] of [[`${currency}USD`, false], [`USD${currency}`, true]] as const) {
    if (!app.market.find(pair)) continue;
    want(pair);
    const bid = app.market.quote(pair)?.bid;
    if (bid) return flip ? 1 / bid : bid;
  }
  return null;
}
export function totals() {
  const a = current(), floating = openProfit(a, quoteOf, contractOf, rate);
  const margin = a.positions.reduce((s, p) => { const c = contractOf(p.symbol); return c ? s + marginOf(p, c, a, rate) : s; }, 0);
  return { floating, equity: a.balance + floating, margin, free: a.balance + floating - margin };
}

// Prices arriving

const held = (a: Account) => new Set([...a.positions.map((p) => p.symbol), ...a.orders.map((o) => o.symbol)]);
function tell(events: Happened[]): void { for (const e of events) announce(e.symbol, `${practice ? 'Replay: ' : 'Practice: '}${e.text}`, { sound: true, popup: !practice }); }
let ready = false;
function tick(symbol: string): void {
  app.emit('prices', symbol);
  if (!ready || practice || !isLeader() || !held(account).has(symbol)) return;
  const c = contractOf(symbol), q = app.market.quote(symbol);
  if (!c || !q?.bid || rate(c.profit) === null) return;
  const events = onQuote(account, c, q, Date.now(), rate);
  const wasLong = Date.now() - account.seen > 15_000;
  account.seen = Date.now();
  if (events.length || wasLong || account.positions.some((p) => p.trail !== null)) commit();
  tell(events);
}
/** Works through the minutes that passed while no window was open. */
async function catchUp(): Promise<void> {
  const from = account.seen, symbols = [...held(account)];
  if (isLeader() && from && symbols.length && Date.now() - from > 90_000) {
    const all: { symbol: string; bar: OHLCV }[] = [];
    for (const symbol of symbols) {
      try { all.push(...(await app.market.getBars(symbol, '1', { from, limit: 5000 })).map((bar) => ({ symbol, bar }))); } catch { /* live prices take over */ }
    }
    for (const { symbol, bar } of all.sort((a, b) => a.bar.time - b.bar.time)) {
      const c = contractOf(symbol), q = app.market.quote(symbol);
      if (c && rate(c.profit) !== null) tell(onCandle(account, c, bar, q ? q.ask - q.bid : 0, rate));
    }
    account.seen = Date.now();
    commit();
  }
  ready = true;
}

const replayed = new Map<string, OHLCV>();
function onReplayBar(symbol: string, bar: OHLCV): void {
  const c = contractOf(symbol), before = replayed.get(symbol);
  replayed.set(symbol, { ...bar });
  if (!practice || !c) return;
  const q = app.market.quote(symbol), spread = q ? q.ask - q.bid : 0;
  if (!before || before.time !== bar.time) tell(onCandle(practice, c, bar, spread, rate));
  else {
    // The same candle, a little further along: only what is new can trigger anything.
    for (const p of [bar.low < before.low ? bar.low : null, bar.high > before.high ? bar.high : null, bar.close]) if (p !== null) tell(onQuote(practice, c, { bid: p, ask: p + spread }, bar.time, rate));
  }
  app.emit('trades', undefined);
}

// Actions

export function place(o: { symbol: string; side: Side; type: OrderType; lots: number; price: number; sl: number | null; tp: number | null; trail: number | null; note?: string }): boolean {
  const a = current(), q = quoteOf(o.symbol), c = contractOf(o.symbol);
  if (!q || !c) { app.toast('There is no price for this market yet.', 'error'); return false; }
  const wrong = problem(o, q);
  if (wrong) { app.toast(wrong, 'error'); return false; }
  if (o.type === 'market') {
    const cost = marginOf({ lots: o.lots, price: entryPrice(o.side, q) }, c, a, rate);
    if (cost > totals().free) { app.toast(`Not enough free margin: this needs ${fixed(cost, 0)} ${a.currency}.`, 'error'); return false; }
  }
  const at = practice ? replayed.get(o.symbol)?.time ?? Date.now() : Date.now(), order = { id: id(), symbol: o.symbol, side: o.side, lots: o.lots, price: o.price, sl: o.sl, tp: o.tp, trail: o.trail, created: at, note: o.note ?? '' };
  if (o.type === 'market') open(a, order, entryPrice(o.side, q), at); else a.orders.push({ ...order, type: o.type });
  if (!practice) a.seen = Date.now();
  want(o.symbol);
  commit();
  app.toast(`Practice ${o.side} ${o.type === 'market' ? '' : `${o.type} `}${o.lots} ${app.market.find(o.symbol)?.name ?? o.symbol} placed.`, 'success');
  return true;
}
export function closePosition(p: Position, lots = Infinity): void {
  const q = quoteOf(p.symbol), c = contractOf(p.symbol);
  if (!q || !c) return app.toast('There is no price for this market right now.', 'error');
  const t = close(current(), p.id, exitPrice(p.side, q), practice ? replayed.get(p.symbol)?.time ?? Date.now() : Date.now(), c, rate, 'manual', lots, id());
  commit();
  if (t) app.toast(`Closed: ${money(t.profit, current().currency)}`, t.profit >= 0 ? 'success' : 'info');
}
function reverse(p: Position): void {
  const { symbol, lots, side } = p;
  closePosition(p);
  place({ symbol, lots, side: side === 'buy' ? 'sell' : 'buy', type: 'market', price: 0, sl: null, tp: null, trail: null });
}
export function cancelOrder(o: Order): void { const a = current(); a.orders = a.orders.filter((x) => x.id !== o.id); commit(); }

// Order panel

const ticket = { side: 'buy' as Side, type: 'market' as OrderType, size: 'lots' as 'lots' | 'percent' | 'money', amount: 0.1, price: '', slOn: false, tpOn: false, sl: '', tp: '', trail: false, note: '' };
let fill: () => void = () => {};
/** Opens the ticket with a price already filled in. */
export function prepare(side: Side, type: OrderType, price: number): void {
  Object.assign(ticket, { side, type, price: price.toFixed(contractOf(app.symbol)?.digits ?? 5) });
  app.ws.context().togglePanel('pulse.order', true);
  fill();
}
const num = (text: string) => { const n = Number(text.replace(',', '.')); return text.trim() && Number.isFinite(n) ? n : null; };

registerIcon('pulse-order', svg(ICONS.order));
registerSidePanel({
  id: 'pulse.order', title: 'Practice order', icon: 'pulse-order', order: 3, width: 290, minWidth: 250, maxWidth: 440, resizable: true, placement: 'column',
  mount(_ctx, body) {
    body.classList.add('p-body', 'p-order');
    const sell = el<HTMLButtonElement>('button', { type: 'button', class: 'side sell' }), buy = el<HTMLButtonElement>('button', { type: 'button', class: 'side buy' }), facts = el('div', { class: 'facts' }), form = el('div'), send = el<HTMLButtonElement>('button', { type: 'button', class: 'send' });
    const input = (k: 'price' | 'sl' | 'tp', label: string) => {
      let before = num(ticket[k]);
      const i = el<HTMLInputElement>('input', { type: 'text', inputMode: 'decimal', value: ticket[k], 'aria-label': label, oninput: () => { ticket[k] = i.value; numbers(); }, onchange: () => {
        // The stop and target keep their distance when the entry moves.
        const now = num(i.value);
        if (k !== 'price' || now === null || before === null) return;
        for (const level of ['sl', 'tp'] as const) { const v = num(ticket[level]); if (v !== null) ticket[level] = (v + now - before).toFixed(contractOf(app.symbol)?.digits ?? 5); }
        before = now;
        draw();
      } });
      return i;
    };
    const entry = () => { const q = quoteOf(app.symbol); return ticket.type === 'market' ? (q ? entryPrice(ticket.side, q) : null) : num(ticket.price); };
    /** Everything the ticket stands for right now. */
    const values = () => {
      const c = contractOf(app.symbol), at = entry(), a = current(), sl = ticket.slOn ? num(ticket.sl) : null, tp = ticket.tpOn ? num(ticket.tp) : null;
      const risk = ticket.size === 'percent' ? (a.balance * ticket.amount) / 100 : ticket.amount;
      const lots = !c ? 0 : ticket.size === 'lots' ? roundLots(ticket.amount, c.step) : at !== null && sl !== null ? lotsForRisk(risk, at, sl, c, rate) : 0;
      return { c, at, sl, tp, lots };
    };
    const numbers = () => {
      const { c, at, sl, tp, lots } = values(), a = current(), q = quoteOf(app.symbol), digits = c?.digits ?? 5;
      for (const [node, side] of [[sell, 'sell'], [buy, 'buy']] as const) {
        node.replaceChildren(el('small', {}, side === 'sell' ? 'Sell' : 'Buy'), el('b', { class: 'num' }, q ? fixed(entryPrice(side, q), digits) : '–'));
        node.setAttribute('aria-pressed', String(ticket.side === side));
      }
      const line = (name: string, v: string, cls = '') => el('div', {}, el('span', {}, name), el('b', { class: `num ${cls}` }, v));
      const loss = c && at !== null && sl !== null ? profitOf(ticket.side, lots, at, sl, c, rate) : null, gain = c && at !== null && tp !== null ? profitOf(ticket.side, lots, at, tp, c, rate) : null;
      facts.replaceChildren(
        ...(ticket.size !== 'lots' ? [line('Size', lots ? `${lots} lots` : 'Set a stop loss first')] : []),
        line('Pip value', c ? `${fixed(pipValue(lots, c, rate), 2)} ${a.currency}` : '–'), line('Margin', c && at ? `${fixed(marginOf({ lots, price: at }, c, a, rate), 2)} ${a.currency}` : '–'),
        ...(loss !== null ? [line('If the stop is hit', money(loss, a.currency), tone(loss))] : []), ...(gain !== null ? [line('If the target is hit', money(gain, a.currency), tone(gain))] : []),
        ...(loss && gain && loss < 0 ? [line('Reward to risk', `${fixed(gain / -loss, 2)} : 1`)] : []),
      );
      send.textContent = `${ticket.side === 'buy' ? 'Buy' : 'Sell'} ${lots || ''} ${ticket.type === 'market' ? 'at market' : `${ticket.type} ${ticket.price}`}`.replace(/ +/g, ' ');
      send.className = `send ${ticket.side}`;
    };
    /** A stop or target 20 pips away when it is first switched on. */
    const suggest = (k: 'sl' | 'tp') => {
      const c = contractOf(app.symbol), at = entry();
      if (c && at !== null && num(ticket[k]) === null) ticket[k] = (at + (k === 'tp' ? 2 : -1) * (ticket.side === 'buy' ? 1 : -1) * 20 * c.pip).toFixed(c.digits);
    };
    const pick = (side: Side) => { if (ticket.side !== side) { ticket.side = side; ticket.sl = ticket.tp = ''; if (ticket.slOn) suggest('sl'); if (ticket.tpOn) suggest('tp'); } draw(); };
    sell.onclick = () => pick('sell');
    buy.onclick = () => pick('buy');
    send.onclick = () => {
      const { c, sl, tp, lots, at } = values();
      if (!c) return;
      if ((ticket.slOn && sl === null) || (ticket.tpOn && tp === null)) return app.toast('Enter a price for the stop loss and take profit, or switch them off.', 'error');
      if (place({ symbol: app.symbol, side: ticket.side, type: ticket.type, lots, price: num(ticket.price) ?? 0, sl, tp, trail: ticket.trail && sl !== null && at !== null ? Math.abs(at - sl) : null, note: ticket.note })) { ticket.note = ''; showStrip(true); draw(); }
    };
    const draw = () => {
      const c = contractOf(app.symbol), tabs = el('div', { class: 'p-tabs' }, ...(['market', 'limit', 'stop'] as const).map((t) => el('button', { type: 'button', 'aria-pressed': ticket.type === t, onclick: () => { ticket.type = t; const q = quoteOf(app.symbol); if (t !== 'market' && q && c && num(ticket.price) === null) ticket.price = entryPrice(ticket.side, q).toFixed(c.digits); draw(); } }, t[0]!.toUpperCase() + t.slice(1))));
      const amount = el<HTMLInputElement>('input', { type: 'number', min: '0', step: ticket.size === 'lots' ? String(c?.step ?? 0.01) : ticket.size === 'percent' ? '0.25' : '10', value: String(ticket.amount), 'aria-label': 'Size', oninput: () => { ticket.amount = Number(amount.value); numbers(); } });
      const unit = select([['lots', 'Lots'], ['percent', '% risk'], ['money', `${current().currency} risk`]], ticket.size, (v) => { ticket.size = v; ticket.amount = v === 'lots' ? 0.1 : v === 'percent' ? 1 : 500; if (v !== 'lots' && !ticket.slOn) { ticket.slOn = true; suggest('sl'); } draw(); }, 'Size is given in');
      const level = (k: 'sl' | 'tp', label: string) => {
        const flag = k === 'sl' ? 'slOn' : 'tpOn', box = el<HTMLInputElement>('input', { type: 'checkbox', checked: ticket[flag], onchange: () => { ticket[flag] = box.checked; if (box.checked) suggest(k); draw(); } });
        return el('div', { class: 'field' }, el('label', {}, box, ' ', label), ticket[flag] ? input(k, label) : null);
      };
      const trail = el<HTMLInputElement>('input', { type: 'checkbox', checked: ticket.trail, onchange: () => { ticket.trail = trail.checked; } });
      const note = el<HTMLInputElement>('input', { type: 'text', value: ticket.note, maxLength: 300, placeholder: 'Why this trade?', class: 'wide', 'aria-label': 'Note for the journal', oninput: () => { ticket.note = note.value; } });
      form.replaceChildren(tabs, ...(ticket.type === 'market' ? [] : [field('Price', input('price', 'Price'))]), el('div', { class: 'field' }, el('span', {}, 'Size'), el('span', { class: 'p-inline' }, amount, unit)),
        level('sl', 'Stop loss'), level('tp', 'Take profit'), ...(ticket.slOn ? [field('Trail the stop at this distance', trail)] : []), note);
      name.textContent = `${app.market.find(app.symbol)?.name ?? app.symbol}`;
      shownFor = practice;
      banner.textContent = practice ? 'Replay account. It starts again with every replay.' : 'Practice account. Nothing is sent to MetaTrader 5.';
      numbers();
      drawAccount();
    };
    const drawAccount = () => {
      const a = current(), t = totals(), line = (n: string, v: string, cls = '') => el('div', {}, el('span', {}, n), el('b', { class: `num ${cls}` }, v));
      summary.replaceChildren(line('Balance', `${fixed(a.balance, 2)} ${a.currency}`), line('Equity', `${fixed(t.equity, 2)} ${a.currency}`), line('Open result', money(t.floating, a.currency), tone(t.floating)));
    };
    let shownFor = practice;
    const name = el('h3'), banner = el('p', { class: 'note' }), summary = el('div', { class: 'facts' });
    body.append(name, banner, el('div', { class: 'sides' }, sell, buy), form, facts, send, el('h4', {}, 'Account'), summary, el('div', { class: 'p-actions start' }, button('Positions', () => showStrip(!strip)), button('Account…', accountDialog)));
    fill = draw;
    let last = app.symbol;
    const market = () => { want(app.symbol); if (last !== app.symbol) { last = app.symbol; ticket.price = ticket.sl = ticket.tp = ''; if (ticket.slOn) suggest('sl'); if (ticket.tpOn) suggest('tp'); } draw(); };
    const offs = [app.on('market', market), app.on('trades', () => { if (shownFor !== practice) draw(); else { numbers(); drawAccount(); } }), app.on('prices', (s) => { if (s === app.symbol || held(current()).has(s)) { numbers(); drawAccount(); } })];
    setTimeout(market);
    return { onOpen: draw, destroy: () => offs.forEach((f) => f()) };
  },
});

function accountDialog(): void {
  const a = current();
  openDialog(practice ? 'Replay account' : 'Practice account', (body, end) => {
    const start = el<HTMLInputElement>('input', { type: 'number', min: '100', step: '1000', value: String(a.start) }), commission = el<HTMLInputElement>('input', { type: 'number', min: '0', step: '0.5', value: String(a.commission) });
    const currency = select(['USD', 'EUR', 'GBP', 'CHF', 'JPY'].map((c): [string, string] => [c, c]), a.currency, () => {}), leverage = select(['10', '20', '30', '50', '100', '200', '500'].map((l): [string, string] => [l, `1:${l}`]), String(a.leverage), () => {});
    body.append(field('Starting balance', start), field('Currency', currency), field('Leverage', leverage), field('Commission per lot and side', commission),
      el('p', { class: 'note' }, 'Leverage and commission can change at any time. A new balance or currency starts the account again.'),
      el('div', { class: 'p-actions' }, button('Start again…', () => confirmDialog('Start again', `All practice positions, orders and ${a.trades.length} closed trades of this account will be deleted for good.`, 'Delete and start again', () => {
        const fresh = newAccount(a.name, Math.max(100, Number(start.value) || 100_000), currency.value, Number(leverage.value), Math.max(0, Number(commission.value) || 0));
        if (practice) practice = fresh; else account = fresh;
        commit();
        end();
      }), 'btn danger'), button('Save', () => { a.leverage = Number(leverage.value); a.commission = Math.max(0, Number(commission.value) || 0); commit(); end(); }, 'btn primary')));
  });
}

/** Stop, target, size and note of something already open. */
function editDialog(p: Position | Order): void {
  const c = contractOf(p.symbol)!, isOrder = 'type' in p;
  openDialog(`${p.side === 'buy' ? 'Buy' : 'Sell'} ${p.lots} ${app.market.find(p.symbol)?.name ?? p.symbol}`, (body, end) => {
    const box = (v: number | null) => el<HTMLInputElement>('input', { type: 'text', inputMode: 'decimal', value: v === null ? '' : v.toFixed(c.digits), placeholder: 'None' });
    const price = box(p.price), sl = box(p.sl), tp = box(p.tp), trail = el<HTMLInputElement>('input', { type: 'number', min: '0', step: '1', value: p.trail === null ? '' : String(Number((p.trail / c.pip).toFixed(1))), placeholder: 'Off' });
    const part = el<HTMLInputElement>('input', { type: 'number', min: String(c.step), max: String(p.lots), step: String(c.step), value: String(roundLots(p.lots / 2, c.step) || p.lots) }), note = el<HTMLInputElement>('input', { type: 'text', value: p.note, maxLength: 300 });
    body.append(...(isOrder ? [field('Price', price)] : []), field('Stop loss', sl), field('Take profit', tp), field('Trailing stop (pips)', trail), field('Note', note),
      ...(isOrder ? [] : [el('div', { class: 'field' }, el('span', {}, 'Close a part (lots)'), el('span', { class: 'p-inline' }, part, button('Close it', () => { end(); closePosition(p as Position, Number(part.value)); })))]),
      el('div', { class: 'p-actions' }, button('Cancel', end), button('Save', () => {
        const next = { price: isOrder ? num(price.value) ?? 0 : p.price, sl: num(sl.value), tp: num(tp.value) }, q = quoteOf(p.symbol);
        const wrong = q && changeProblem(p, next, q);
        if (wrong) return app.toast(wrong, 'error');
        Object.assign(p, next, { trail: num(trail.value) ? num(trail.value)! * c.pip : null, note: note.value });
        commit();
        end();
      }, 'btn primary')));
  });
}
/** A moved stop may lock in profit, so for open positions it is checked against the price now. */
function changeProblem(p: Position | Order, next: { price: number; sl: number | null; tp: number | null }, q: Quote): string | null {
  if ('type' in p) return problem({ side: p.side, type: p.type, lots: p.lots, ...next }, q);
  const s = p.side === 'buy' ? 1 : -1, now = exitPrice(p.side, q);
  if (next.sl !== null && (now - next.sl) * s <= 0) return `The stop loss must be ${s > 0 ? 'below' : 'above'} the current price.`;
  if (next.tp !== null && (next.tp - now) * s <= 0) return `The take profit must be ${s > 0 ? 'above' : 'below'} the current price.`;
  return null;
}

// Positions and orders under the charts

let context: WidgetContext, strip: HTMLElement | null = null, undock: DockedStrip | null = null, stripTab: 'Positions' | 'Orders' | 'History' = 'Positions', offStrip = () => {};
export function showStrip(on: boolean): void {
  if (on === !!strip) return;
  write('pulse.positions', on);
  if (!on) { undock?.(); offStrip(); strip = undock = null; app.ws?.refreshActions(); return; }
  strip = el('div', { class: 'p-strip p-positions' });
  undock = context.dockStrip(strip);
  const offs = [app.on('trades', drawStrip), app.on('prices', (s) => { if (held(current()).has(s)) drawStrip(); })];
  offStrip = () => offs.forEach((f) => f());
  drawStrip();
  app.ws?.refreshActions();
}
function drawStrip(): void {
  if (!strip || strip.matches(':has(button:active)')) return;
  const a = current(), t = totals(), scroll = strip.querySelector('.table')?.scrollTop ?? 0, name = (s: string) => el('button', { type: 'button', class: 'link', onclick: () => app.show(s) }, app.market.find(s)?.name ?? s);
  const price = (s: string, v: number | null) => (v === null ? '–' : fixed(v, contractOf(s)?.digits ?? 5)), day = (ms: number) => new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const table = (head: string[], rows: (Node | string)[][]) => el('div', { class: 'table' }, rows.length ? el('table', {}, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', { class: 'num' }, c)))))) : el('p', { class: 'empty' }, stripTab === 'Positions' ? 'No open positions.' : stripTab === 'Orders' ? 'No waiting orders.' : 'No closed trades yet.'));
  const result = (v: number) => el('span', { class: tone(v) }, signed(v, 2));
  const content = stripTab === 'Positions' ? table(['Market', 'Side', 'Lots', 'Entry', 'Now', 'Stop loss', 'Take profit', 'Result', ''], a.positions.map((p) => {
    const q = quoteOf(p.symbol), c = contractOf(p.symbol), now = q && exitPrice(p.side, q);
    return [name(p.symbol), el('span', { class: p.side === 'buy' ? 'up' : 'down' }, p.side === 'buy' ? 'Buy' : 'Sell'), String(p.lots), price(p.symbol, p.price), price(p.symbol, now), price(p.symbol, p.sl) + (p.trail ? ' (trailing)' : ''), price(p.symbol, p.tp), now && c ? result(profitOf(p.side, p.lots, p.price, now, c, rate)) : '–',
      el('span', { class: 'acts' }, button('Change', () => editDialog(p), 'link'), button('Reverse', () => reverse(p), 'link'), button('Close', () => closePosition(p), 'link'))];
  })) : stripTab === 'Orders' ? table(['Market', 'Order', 'Lots', 'Price', 'Stop loss', 'Take profit', 'Placed', ''], a.orders.map((o) => [name(o.symbol), `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.type}`, String(o.lots), price(o.symbol, o.price), price(o.symbol, o.sl), price(o.symbol, o.tp), day(o.created),
    el('span', { class: 'acts' }, button('Change', () => editDialog(o), 'link'), button('Cancel', () => cancelOrder(o), 'link'))]))
    : table(['Market', 'Side', 'Lots', 'Entry', 'Exit', 'Opened', 'Closed', 'Closed by', 'Result'], [...a.trades].reverse().slice(0, 100).map((x) => [name(x.symbol), x.side === 'buy' ? 'Buy' : 'Sell', String(x.lots), price(x.symbol, x.price), price(x.symbol, x.exit), day(x.opened), day(x.closed), x.reason, result(x.profit)]));
  const fact = (n: string, v: string, cls = '') => el('span', {}, `${n} `, el('b', { class: `num ${cls}` }, v));
  strip.replaceChildren(el('div', { class: 'bar' }, el('b', {}, practice ? 'Replay account' : 'Practice account'), el('span', { class: 'p-tabs' }, ...(['Positions', 'Orders', 'History'] as const).map((k) => el('button', { type: 'button', 'aria-pressed': stripTab === k, onclick: () => { stripTab = k; drawStrip(); } }, `${k}${k === 'Positions' && a.positions.length ? ` (${a.positions.length})` : k === 'Orders' && a.orders.length ? ` (${a.orders.length})` : ''}`))),
    el('span', { class: 'gap' }), fact('Balance', fixed(a.balance, 2)), fact('Equity', fixed(t.equity, 2)), fact('Margin', fixed(t.margin, 2)), fact('Free', fixed(t.free, 2)), fact('Open result', money(t.floating, a.currency), tone(t.floating)),
    a.positions.length > 1 ? button('Close all', () => confirmDialog('Close all positions', `${a.positions.length} practice positions will be closed at the current prices.`, 'Close all', () => { for (const p of [...current().positions]) closePosition(p); })) : null,
    iconButton(ICONS.close, 'Hide', () => showStrip(false))), content);
  strip.querySelector('.table')!.scrollTop = scroll;
}
registerIcon('pulse-panel', svg(ICONS.panel));
registerWidgetAction({ id: 'pulse.positions', target: 'sidebar', icon: 'pulse-panel', label: 'Positions and orders', active: () => !!strip, run: () => showStrip(!strip) });

// From the chart

const orderAt = (side: Side) => (ctx: WidgetContext) => {
  const price = ctx.pointer?.price, q = quoteOf(app.symbol);
  if (price == null || !q) return;
  prepare(side, (price - entryPrice(side, q)) * (side === 'buy' ? 1 : -1) < 0 ? 'limit' : 'stop', price);
};
for (const target of ['context:body', 'context:price-axis'] as const) for (const side of ['buy', 'sell'] as const) registerWidgetAction({
  id: `pulse.${side}.${target}`, target, icon: 'pulse-order', order: side === 'buy' ? 2 : 3, label: `Practice ${side} order here…`, when: (c) => c.pointer?.price != null && c.pointer.paneKind !== 'study', run: orderAt(side),
});

interface Handle { y: number; x: number; w: number; what: 'price' | 'sl' | 'tp' | 'close'; item: Position | Order }
interface Shown { handles: Handle[]; toPrice(y: number): number }
/** What each chart shows, so that the pointer can find it again. */
const shown = new Map<HTMLCanvasElement, Shown>();
let drag: { item: Position | Order; what: 'price' | 'sl' | 'tp'; price: number } | null = null;

registerRendererLayer({
  id: 'pulse.trades', placement: 'above-data',
  create: () => {
    let canvas: HTMLCanvasElement;
    return {
      mount(c) { canvas = c; },
      render(args) {
        const { coords, scale, bounds } = args, cell = app.ws?.cells().find((c) => c.host.contains(canvas)), symbol = cell ? plain(cell.symbol) : '', a = current(), c = symbol ? contractOf(symbol) : null;
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds), handles: Handle[] = [];
        shown.set(canvas, { handles, toPrice: (y) => coords.yToPrice(y, scale, bounds) });
        const q = c ? quoteOf(symbol) : null, { ground, text, up, down } = app.theme;
        ctx.textBaseline = 'middle';
        const line = (item: Position | Order, what: 'price' | 'sl' | 'tp', price: number, label: string, color: string, dashed: boolean) => {
          const p = drag && drag.item.id === item.id && drag.what === what ? drag.price : price, y = Math.round(coords.priceToY(p, scale, bounds)) + 0.5;
          if (y < bounds.top || y > bounds.top + bounds.height) return;
          ctx.strokeStyle = alpha(color, 0.9);
          ctx.setLineDash(dashed ? [5, 4] : []);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(coords.width, y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = '600 11px system-ui, sans-serif';
          const w = ctx.measureText(label).width + 14, x = Math.max(4, coords.width * 0.5 - w / 2), cross = what === 'price' ? 20 : 0;
          ctx.fillStyle = mix(ground, text, 0.1);
          ctx.strokeStyle = color;
          ctx.beginPath();
          ctx.roundRect(x, y - 10, w + cross, 20, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = text;
          ctx.fillText(label, x + 7, y + 0.5);
          if (cross) {
            ctx.beginPath();
            for (const [dx, dy] of [[-3.5, -3.5], [3.5, -3.5]] as const) { ctx.moveTo(x + w + 7 + dx, y + dy); ctx.lineTo(x + w + 7 - dx, y - dy); }
            ctx.strokeStyle = text;
            ctx.stroke();
            handles.push({ y, x: x + w - 3, w: cross, what: 'close', item });
          }
          if (what !== 'price' || 'type' in item) handles.push({ y, x, w, what, item });
        };
        if (c) for (const item of [...a.positions, ...a.orders]) {
          if (item.symbol !== symbol) continue;
          const isOrder = 'type' in item, own = legible(item.side === 'buy' ? '#4c8dff' : '#e2705f', ground), good = legible('#4db6a0', ground), bad = legible('#e2705f', ground), at = (to: number) => money(profitOf(item.side, item.lots, item.price, to, c, rate), a.currency);
          line(item, 'price', item.price, `${item.side === 'buy' ? 'Buy' : 'Sell'} ${isOrder ? `${item.type} ` : ''}${item.lots}${isOrder || !q ? '' : `  ${at(exitPrice(item.side, q))}`}`, own, isOrder);
          if (item.sl !== null) line(item, 'sl', item.sl, `Stop loss  ${at(drag?.item.id === item.id && drag.what === 'sl' ? drag.price : item.sl)}`, bad, true);
          if (item.tp !== null) line(item, 'tp', item.tp, `Take profit  ${at(drag?.item.id === item.id && drag.what === 'tp' ? drag.price : item.tp)}`, good, true);
        }
        // Where past trades began and ended.
        if (c) for (const t of [...(marks.practice || practice ? a.trades.slice(-200) : []), ...(practice ? [] : marks.list)]) {
          if (t.symbol !== symbol) continue;
          const x1 = coords.timeToX(t.opened), x2 = coords.timeToX(t.closed), y1 = coords.priceToY(t.price, scale, bounds), y2 = coords.priceToY(t.exit, scale, bounds);
          if (x2 < 0 || x1 > coords.width) continue;
          ctx.strokeStyle = legible(t.profit >= 0 ? up : down, ground);
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.setLineDash([]);
          for (const [x, y, dir, color] of [[x1, y1, t.side === 'buy' ? 1 : -1, t.side === 'buy' ? '#4c8dff' : '#e2705f'], [x2, y2, t.side === 'buy' ? -1 : 1, t.profit >= 0 ? '#4db6a0' : '#e2705f']] as const) {
            ctx.fillStyle = legible(color, ground);
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x - 5, y + 9 * dir);
            ctx.lineTo(x + 5, y + 9 * dir);
            ctx.fill();
          }
        }
        ctx.restore();
      },
      destroy() { shown.delete(canvas); },
    };
  },
});
export const repaint = () => app.ws?.cells().forEach((c) => c.chart.resize());

registerWidgetAttachment({
  id: 'pulse.trades',
  mount(ctx) {
    context = ctx;
    load();
    onOtherWindow(key(), () => { load(); app.emit('trades', undefined); });
    const find = (e: PointerEvent) => {
      for (const [canvas, s] of shown) {
        if (!canvas.isConnected) { shown.delete(canvas); continue; }
        const box = canvas.getBoundingClientRect(), x = e.clientX - box.x, y = e.clientY - box.y;
        if (x < 0 || y < 0 || x > box.width || y > box.height || !(e.target as HTMLElement).closest?.('.vela-cell, [class*="cell"], canvas')) continue;
        const handle = s.handles.find((h) => Math.abs(h.y - y) < 11 && x >= h.x && x <= h.x + h.w);
        if (handle) return { handle, canvas, s };
      }
      return null;
    };
    const down = (e: PointerEvent) => {
      const hit = e.button === 0 ? find(e) : null;
      if (!hit) return;
      e.stopPropagation();
      e.preventDefault();
      const { handle, canvas, s } = hit, item = handle.item;
      if (handle.what === 'close') { if ('type' in item) cancelOrder(item); else closePosition(item); return; }
      const what = handle.what, digits = contractOf(item.symbol)?.digits ?? 5, startY = e.clientY;
      drag = { item, what, price: item[what]! };
      const move = (m: PointerEvent) => { m.stopPropagation(); drag!.price = Number(s.toPrice(m.clientY - canvas.getBoundingClientRect().y).toFixed(digits)); repaint(); };
      const up = (m: PointerEvent) => {
        removeEventListener('pointermove', move, true);
        removeEventListener('pointerup', up, true);
        const price = drag!.price;
        drag = null;
        if (Math.abs(m.clientY - startY) < 3) { repaint(); return editDialog(item); }
        const next = { price: item.price, sl: item.sl, tp: item.tp, [what]: price }, q = quoteOf(item.symbol), wrong = q && changeProblem(item, next, q);
        if (wrong) { app.toast(wrong, 'error'); return repaint(); }
        Object.assign(item, next);
        commit();
      };
      addEventListener('pointermove', move, true);
      addEventListener('pointerup', up, true);
    };
    const hover = (e: PointerEvent) => { if (!e.buttons) ctx.host.classList.toggle('p-over-order', shown.size > 0 && !!find(e)); };
    ctx.host.addEventListener('pointerdown', down, true);
    ctx.host.addEventListener('mousedown', (e) => { if (find(e as PointerEvent)) e.stopPropagation(); }, true);
    ctx.host.addEventListener('pointermove', hover);
    app.on('trades', () => { repaint(); ctx.sidebar.setBadge('pulse.positions', current().positions.length || null); });
    app.on('prices', (s) => { if (held(current()).has(s)) repaint(); });
    app.on('market', () => { if (app.symbol) want(app.symbol); });
    setTimeout(() => {
      held(account).forEach(want);
      setTimeout(() => void catchUp(), 2500);
      const { replay } = app.ws;
      replay.on('replay:start', () => { practice = newAccount('Replay', account.start, account.currency, account.leverage, account.commission); replayed.clear(); for (const c of app.ws.cells()) { const b = barsOf(c.chart).at(-1); if (b) replayed.set(plain(c.symbol), b); } app.emit('trades', undefined); });
      replay.on('replay:end', () => { practice = null; replayed.clear(); app.emit('trades', undefined); });
      const listen = (cid: string) => { const cell = app.ws.cell(cid)!; cell.chart.on('bar', (bar) => { if (app.ws.replay.state.active && cell === app.ws.active) onReplayBar(plain(cell.symbol), bar); }); };
      app.ws.cells().forEach((c) => listen(c.id));
      app.ws.on('cell:created', ({ id: cid }) => listen(cid));
      if (read('pulse.positions', false)) showStrip(true);
      app.emit('trades', undefined);
    });
    return () => {};
  },
});
