// Order book: depth, a price ladder, and the latest price changes. What a broker does not publish is said, not invented.
import { defineHeatmap, registerIcon, registerSidePanel } from '@luxalgo/vela/plugin';
import { rowOf, tickReader, type Trade } from '../shared/flow.ts';
import type { BookLevel, BookReply, TicksReply } from '../shared/protocol.ts';
import { brokerToUtc } from '../shared/time.ts';
import { ApiFailure } from './api.ts';
import { app, plain } from './app.ts';
import { ICONS, el, fixed, select, svg } from './dom.ts';
import { read, write } from './store.ts';
import { current, prepare } from './trade.ts';

type Tab = 'Book' | 'DOM' | 'Trades';
const view = { tab: 'Book' as Tab, group: {} as Record<string, number>, least: 0, ...read<object>('pulse.book', {}) };
const save = () => write('pulse.book', view);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Levels put together into wider price steps. Asks round up and bids round down, so the spread never shrinks. */
export function grouped(levels: readonly BookLevel[], step: number, digits: number): { asks: BookLevel[]; bids: BookLevel[] } {
  const sides = { sell: new Map<number, number>(), buy: new Map<number, number>() };
  for (const l of levels) {
    const row = l.side === 'sell' ? Math.ceil(l.price / step - 1e-7) : rowOf(l.price, step);
    sides[l.side].set(row, (sides[l.side].get(row) ?? 0) + l.volume);
  }
  const list = (side: 'sell' | 'buy') => [...sides[side]].map(([row, volume]): BookLevel => ({ side, price: Number((row * step).toFixed(digits)), volume }));
  return { asks: list('sell').sort((a, b) => a.price - b.price), bids: list('buy').sort((a, b) => b.price - a.price) };
}

registerIcon('pulse-book', svg(ICONS.book));
registerSidePanel({
  id: 'pulse.book', title: 'Order book', icon: 'pulse-book', order: 4, width: 270, minWidth: 230, maxWidth: 480, resizable: true, placement: 'column',
  mount(_ctx, body) {
    body.classList.add('p-body', 'p-book');
    const head = el('div'), list = el('div', { class: 'rows' }), foot = el('div', { class: 'foot' });
    body.append(head, list, foot);
    let symbol = '', book: BookReply | null = null, trades: Trade[] = [], reader = tickReader(), next = 0, problem = '', round = 0, center = 0;
    const info = () => app.market.find(symbol)?.info, size = (v: number) => (Number.isInteger(v) || v >= 100 ? fixed(v, 0) : fixed(v, 1));
    const point = () => 10 ** -(info()?.digits ?? 5), step = () => (view.group[symbol] ?? ((info()?.digits ?? 5) % 2 ? 10 : 1)) * point();

    const drawHead = () => {
      const i = info(), pipBased = (i?.digits ?? 5) % 2 === 1, options = [1, 2, 5, 10, 20, 50, 100, 250, 500].map((n): [string, string] => [String(n), pipBased ? `${n / 10} pip${n === 10 ? '' : 's'}` : fixed(n * point(), i?.digits ?? 2)]);
      head.replaceChildren(el('h3', {}, app.market.find(symbol)?.name ?? symbol), el('div', { class: 'bar' },
        el('div', { class: 'p-tabs' }, ...(['Book', 'DOM', 'Trades'] as const).map((t) => el('button', { type: 'button', 'aria-pressed': view.tab === t, onclick: () => { view.tab = t; center = 0; save(); drawHead(); draw(); } }, t))),
        view.tab === 'Trades' ? null : select(options, String(Math.round(step() / point())), (v) => { view.group[symbol] = Number(v); center = 0; save(); draw(); }, 'Group prices by')));
    };
    const spread = (tick: { bid: number; ask: number }) => { const d = info()?.digits ?? 5; return `Spread ${d % 2 ? `${fixed((tick.ask - tick.bid) * 10 ** (d - 1), 1)} pips` : fixed(tick.ask - tick.bid, d)}`; };
    const draw = () => {
      const digits = info()?.digits ?? 5, tick = app.market.quote(symbol) ?? book?.tick;
      foot.replaceChildren();
      if (problem) { list.replaceChildren(el('p', { class: 'empty' }, problem)); return; }
      if (view.tab === 'Trades') return drawTrades(digits);
      if (!book || !tick) { list.replaceChildren(el('p', { class: 'empty' }, 'Loading…')); return; }
      const { asks, bids } = grouped(book.levels, step(), digits), empty = !book.levels.length;
      const share = () => {
        const sum = (l: BookLevel[]) => l.reduce((s, x) => s + x.volume, 0), buy = sum(bids), sell = sum(asks), p = buy + sell ? (buy / (buy + sell)) * 100 : 50;
        foot.append(el('div', { class: 'share', style: `--buy:${p}%` }, el('span', { class: 'num up' }, `Buy ${fixed(p, 0)}%`), el('span', { class: 'num down' }, `${fixed(100 - p, 0)}% Sell`)));
      };
      if (view.tab === 'Book') {
        if (empty) { list.replaceChildren(el('p', { class: 'empty' }, `Your broker does not publish an order book for ${app.market.find(symbol)?.name ?? symbol}. That is usual for spot forex, which has no central exchange. “DOM” and “Trades” still work.`)); return; }
        const rows = Math.max(4, Math.floor((list.clientHeight - 30) / 2 / 20)), a = asks.slice(0, rows), b = bids.slice(0, rows), most = Math.max(...a.map((x) => x.volume), ...b.map((x) => x.volume));
        let sum = 0;
        const line = (l: BookLevel) => { sum += l.volume; return el('div', { class: `level ${l.side}`, style: `--size:${((l.volume / most) * 100).toFixed(1)}%` }, el('span', { class: 'num price' }, fixed(l.price, digits)), el('span', { class: 'num' }, size(l.volume)), el('small', { class: 'num' }, size(sum))); };
        const top = a.map(line).reverse();
        sum = 0;
        list.replaceChildren(el('div', { class: 'level names' }, el('small', {}, 'Price'), el('small', {}, 'Lots'), el('small', {}, 'Total')), ...top, el('div', { class: 'spread num' }, el('b', {}, fixed(tick.bid, digits)), el('small', {}, spread(tick))), ...b.map(line));
        share();
        return;
      }
      // Ladder: every price in order, with the market in the middle. It moves only when the market reaches its edge.
      const s = step(), half = Math.max(4, Math.floor((list.clientHeight - 22) / 21 / 2)), now = rowOf(tick.bid, s);
      if (!center || Math.abs(now - center) > half * 0.6) center = now;
      const at = new Map([...asks, ...bids].map((l) => [`${l.side}${Math.round(l.price / s)}`, l.volume])), most = Math.max(1, ...at.values()), mine = current();
      const marks = (row: number) => [...mine.positions.map((p) => ({ p: p.price, t: 'Position' })), ...mine.orders.map((o) => ({ p: o.price, t: 'Order' }))].filter((m, n) => ([...mine.positions, ...mine.orders][n]!.symbol === symbol && rowOf(m.p, s) === row)).map((m) => m.t).join(', ');
      list.replaceChildren(el('div', { class: 'rung names' }, el('small', {}, 'Buyers'), el('small', {}, 'Price'), el('small', {}, 'Sellers')), ...Array.from({ length: half * 2 + 1 }, (_, n) => {
        const row = center + half - n, price = Number((row * s).toFixed(digits)), buy = at.get(`buy${row}`), sell = at.get(`sell${row}`), mark = marks(row), click = (side: 'buy' | 'sell') => () => prepare(side, (price - tick.bid) * (side === 'buy' ? 1 : -1) < 0 ? 'limit' : 'stop', price);
        const slot = (side: 'buy' | 'sell', v: number | undefined) => el('button', { type: 'button', class: `slot num ${side}`, style: `--size:${v ? ((v / most) * 100).toFixed(1) : 0}%`, title: `Practice ${side} order at ${fixed(price, digits)}`, onclick: click(side) }, v ? size(v) : '');
        return el('div', { class: `rung ${row === now ? 'now' : ''} ${row === rowOf(tick.ask, s) ? 'ask' : ''} ${mark ? 'mine' : ''}` }, slot('buy', buy), el('span', { class: 'num price', title: mark }, fixed(price, digits)), slot('sell', sell));
      }));
      foot.append(el('div', { class: 'between' }, el('small', {}, spread(tick)), el('small', {}, empty ? 'No depth from this broker' : 'Click a side for a practice order')));
      if (!empty) share();
    };
    const drawTrades = (digits: number) => {
      const real = trades.some((t) => t.amount !== 1), shown = trades.filter((t) => t.amount >= view.least), clock = new Intl.DateTimeFormat('en-GB', { timeZone: app.cell.displayTimezone || 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      list.replaceChildren(el('div', { class: 'level names' }, el('small', {}, 'Price'), el('small', {}, real ? 'Volume' : 'Pips'), el('small', {}, 'Time')), ...shown.slice(-120).reverse().map((t) => {
        const before = trades[trades.indexOf(t) - 1], moved = before ? (t.price - before.price) * 10 ** (digits - (digits % 2 ? 1 : 0)) : 0;
        return el('div', { class: `level ${t.up ? 'buy' : 'sell'}` }, el('span', { class: 'num price' }, fixed(t.price, digits)), el('span', { class: 'num' }, real ? size(t.amount) : moved ? fixed(moved, 1).replace('-', '−') : '·'), el('small', { class: 'num' }, clock.format(brokerToUtc(app.market.rule, t.time / 1000) * 1000)));
      }), ...(shown.length ? [] : [el('p', { class: 'empty' }, 'No price changes in the last minutes.')]));
      const minute = trades.filter((t) => t.time > (trades.at(-1)?.time ?? 0) - 60_000), up = minute.filter((t) => t.up).reduce((s, t) => s + t.amount, 0), all = minute.reduce((s, t) => s + t.amount, 0), p = all ? (up / all) * 100 : 50;
      foot.append(el('div', { class: 'between' }, el('small', {}, real ? 'Last minute' : `${all} changes in the last minute`)), el('div', { class: 'share', style: `--buy:${p}%` }, el('span', { class: 'num up' }, `Up ${fixed(p, 0)}%`), el('span', { class: 'num down' }, `${fixed(100 - p, 0)}% Down`)));
    };
    const reset = () => { symbol = app.symbol; book = null; trades = []; reader = tickReader(); next = 0; problem = ''; center = 0; round++; if (symbol) { drawHead(); draw(); } };
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      while (body.isConnected && body.clientWidth) {
        const mine = round, name = info()?.name;
        if (name && !document.hidden) {
          try {
            if (view.tab === 'Trades') {
              const now = app.market.brokerNow() * 1000, reply = await app.market.request<TicksReply>('ticks', app.market.source, { symbol: name, from: next || Math.round(now - 300_000), until: Math.round(now + 60_000) });
              if (mine !== round) continue;
              for (const t of reply.ticks) { next = Math.max(next, t[0] + 1); const trade = reader(t); if (trade) trades.push(trade); }
              trades = trades.slice(-2000);
            } else { const reply = await app.market.request<BookReply>('book', app.market.source, { symbol: name }); if (mine !== round) continue; book = reply; }
            problem = '';
          } catch (e) { if (mine === round) problem = e instanceof ApiFailure ? e.message : 'The order book could not be read.'; }
          if (!list.matches(':has(button:active)')) draw();
        }
        await pause(problem ? 3000 : 700);
      }
      running = false;
    };
    const offs = [app.on('market', () => { if (app.symbol !== symbol) reset(); })];
    setTimeout(() => { reset(); void run(); });
    return { onOpen: () => setTimeout(() => { reset(); void run(); }), destroy: () => offs.forEach((f) => f()) };
  },
});

// The same depth over time, as a heatmap behind the candles. It starts when it is switched on: MT5 keeps no history of it.
defineHeatmap({
  type: 'pulse.depth', title: 'Order Book Heatmap', shortTitle: 'Depth heatmap',
  inputs: [
    { key: 'rows', title: 'Row height in points (0 = automatic)', type: 'int', defval: 0, min: 0, max: 10_000 },
    { key: 'palette', title: 'Colours', type: 'string', defval: 'inferno', options: ['inferno', 'viridis', 'magma', 'ice', 'fire', 'mono'] },
    { key: 'least', title: 'Hide levels smaller than (lots)', type: 'float', defval: 0, min: 0 },
  ],
  grid: { rows: { step: 0.0001 }, maxColumns: 7200, columnMs: 2000 },
  view: (i) => ({ mark: 'tiles', opacity: 0.75, scale: { palette: i.palette as 'inferno', transform: 'sqrt', ...(Number(i.least) > 0 && { min: Number(i.least), below: 'hide' as const }) }, extendLast: true, colorbar: true }),
  source: (ctx) => {
    const i = app.market.find(plain(ctx.symbol))?.info;
    let stopped = !i;
    const points = (inputs: Record<string, unknown>) => (Number(inputs.rows) || (i && i.digits % 2 ? 10 : 1)) * 10 ** -(i?.digits ?? 5);
    ctx.grid.setRows({ step: points(ctx.inputs) });
    void (async () => {
      while (!stopped) {
        if (!document.hidden && !app.ws?.replay?.state.active) {
          try {
            const reply = await app.market.request<BookReply>('book', app.market.source, { symbol: i!.name });
            if (!stopped && reply.levels.length) ctx.grid.add({ time: Math.floor(Date.now() / 2000) * 2000, levels: reply.levels.flatMap((l) => [l.price, l.volume]) });
          } catch { /* asked again in a moment */ }
        }
        await pause(2000);
      }
    })();
    return { stop: () => { stopped = true; } };
  },
});
