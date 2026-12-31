// The watchlist: the seven majors first, then whatever else is added. One click opens a market.
import { registerIcon, registerSidePanel } from '@luxalgo/vela/plugin';
import { MAJORS, marketById } from '../shared/markets.ts';
import type { Tick } from '../shared/protocol.ts';
import { app } from './app.ts';
import { ICONS, el, fixed, iconButton, openDialog, openMenu, select, signed, svg, tone } from './dom.ts';
import { chooseContract } from './status.ts';
import { pairIcon, type Kind } from './market.ts';
import { read, saveSettings, settings, write } from './store.ts';

type Tab = 'All' | 'Gainers' | 'Losers';
type Column = 'chart' | 'price' | 'change' | 'percent' | 'spread' | 'volume' | 'week' | 'month' | 'range';
const COLUMNS: [Column, string][] = [['chart', '1M chart'], ['price', 'Price'], ['change', 'Change'], ['percent', 'Chg %'], ['spread', 'Spread'], ['volume', 'Volume'], ['week', 'Week %'], ['month', 'Month %'], ['range', 'Day range']];
interface View { tab: Tab; columns: Column[]; group: boolean; sort: Column | 'name' | ''; down: boolean }
const view: View = { tab: 'All', columns: ['price', 'percent', 'chart'], group: false, sort: '', down: true, ...read<Partial<View>>('pulse.watchlist', {}) };
const saveView = () => write('pulse.watchlist', view);

/** Daily candles behind the change, the small chart and the volume. */
interface Row { id: string; daily: [time: number, open: number, high: number, low: number, close: number, volume: number][]; tick: Tick | null; stop: (() => void)[] }
const rows = new Map<string, Row>();
const last = (r: Row) => r.tick?.bid || r.daily.at(-1)?.[4] || 0;
/** Against yesterday's close, as on a daily chart. */
const change = (r: Row) => { const base = r.daily.at(-2)?.[4] ?? 0; return base ? last(r) - base : 0; };
const percent = (r: Row) => { const base = r.daily.at(-2)?.[4] ?? 0; return base ? ((last(r) - base) / base) * 100 : 0; };
const since = (r: Row, days: number) => { const base = r.daily.at(-1 - days)?.[4] ?? 0; return base ? ((last(r) - base) / base) * 100 : 0; };
const spreadOf = (r: Row) => (r.tick ? ((r.tick.ask - r.tick.bid) * 10 ** r.tick.digits) / (r.tick.digits % 2 ? 10 : 1) : 0);

function value(r: Row, c: Column): number {
  if (c === 'price') return last(r);
  if (c === 'change') return change(r);
  if (c === 'percent' || c === 'chart') return percent(r);
  if (c === 'spread') return spreadOf(r);
  if (c === 'week') return since(r, 5);
  if (c === 'month') return since(r, 21);
  if (c === 'range') { const d = r.daily.at(-1); return d && d[2] > d[3] ? (last(r) - d[3]) / (d[2] - d[3]) : 0; }
  return r.daily.at(-1)?.[5] ?? 0;
}
function cell(r: Row, c: Column): HTMLElement {
  const digits = app.market.find(r.id)?.info.digits ?? 5, v = value(r, c);
  if (!r.daily.length && !r.tick) return el('span', { class: 'num' }, '–');
  if (c === 'chart') return sparkline(r);
  if (c === 'price') {
    const text = fixed(v, digits);
    // The last digit of a five digit quote is a tenth of a pip.
    return el('span', { class: 'num price' }, digits % 2 ? text.slice(0, -1) : text, digits % 2 ? el('sup', {}, text.slice(-1)) : null);
  }
  if (c === 'change') return el('span', { class: `num ${tone(v)}` }, signed(v, digits));
  if (c === 'percent' || c === 'week' || c === 'month') return el('span', { class: `num ${tone(v)}` }, signed(v, 2) + '%');
  if (c === 'spread') return el('span', { class: 'num' }, fixed(v, 1));
  if (c === 'range') return el('span', { class: 'range', title: 'Where the price is between today’s low and high' }, el('i', { style: `left:${Math.round(Math.max(0, Math.min(1, v)) * 100)}%` }));
  return el('span', { class: 'num' }, v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1000 ? `${(v / 1000).toFixed(1)}K` : String(v));
}
function sparkline(r: Row): HTMLElement {
  const closes = r.daily.slice(-22).map((b) => b[4]);
  if (closes.length) closes[closes.length - 1] = last(r);
  const low = Math.min(...closes), high = Math.max(...closes), span = high - low || 1;
  const d = closes.map((v, i) => `${i ? 'L' : 'M'}${((i / Math.max(1, closes.length - 1)) * 60).toFixed(1)} ${(17 - ((v - low) / span) * 15).toFixed(1)}`).join('');
  const s = el('span', { class: `spark ${tone(closes.at(-1)! - closes[0]!)}` });
  s.innerHTML = `<svg viewBox="0 0 60 18" aria-hidden="true"><path d="${d}"/></svg>`;
  return s;
}

const ORDER: Kind[] = ['Forex', 'Metals', 'Indices', 'Energies', 'Crypto', 'Stocks', 'Other'];

registerIcon('pulse-list', svg(ICONS.list));
registerSidePanel({
  id: 'pulse.watchlist', title: 'Watchlist', icon: 'pulse-list', order: 1, width: 300, minWidth: 210, maxWidth: 720, resizable: true, placement: 'column',
  mount(_ctx, body, header) {
    body.classList.add('p-body', 'p-watch');
    const list = el('div', { class: 'rows' }), head = el('div', { class: 'head' });
    let timer = 0;
    const soon = () => { if (!timer) timer = window.setTimeout(() => { timer = 0; draw(); }, 200); };

    const follow = () => {
      for (const id of settings.watchlist) {
        if (rows.has(id)) continue;
        const r: Row = { id, daily: [], tick: null, stop: [] }, name = app.market.find(id)?.info.name;
        rows.set(id, r);
        if (!name) continue;
        r.stop.push(app.market.watch(name, (t) => { r.tick = t; soon(); }));
        const load = async () => { try { r.daily = await app.market.candles(id, 'D1', { limit: 30 }); soon(); } catch { /* tried again with the next refresh */ } };
        void load();
        const again = setInterval(load, 60_000);
        r.stop.push(() => clearInterval(again));
      }
      for (const [id, r] of rows) if (!settings.watchlist.includes(id)) { r.stop.forEach((f) => f()); rows.delete(id); }
    };
    const changed = () => { saveSettings(); follow(); draw(); };

    let dragged = '';
    const line = (r: Row) => {
      const i = app.market.find(r.id), known = marketById(r.id), choose = app.market.undecided.get(r.id);
      const open = () => (i ? app.show(r.id) : choose ? chooseContract(r.id, choose, () => { rows.get(r.id)?.stop.forEach((f) => f()); rows.delete(r.id); follow(); app.show(r.id); }) : undefined);
      const node = el('div', {
        class: `row${r.id === app.symbol ? ' on' : ''}${i || choose ? '' : ' off'}`, role: 'button', tabIndex: 0, draggable: true, title: i ? `${i.name} · ${i.info.name}` : '',
        onclick: open, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && e.target === node) open(); },
        oncontextmenu: (e: MouseEvent) => {
          e.preventDefault();
          openMenu(e, [
            { id: 'open', label: 'Open in the active chart', run: open },
            { id: 'top', label: 'Move to the top', run: () => { settings.watchlist = [r.id, ...settings.watchlist.filter((x) => x !== r.id)]; changed(); } },
            { id: 'info', label: 'Symbol details', run: () => { open(); details.hidden = false; drawDetails(); } },
            { id: 'remove', label: 'Remove from watchlist', separatorBefore: true, run: () => { settings.watchlist = settings.watchlist.filter((x) => x !== r.id); changed(); } },
          ]);
        },
        ondragstart: () => { dragged = r.id; }, ondragover: (e: DragEvent) => { if (dragged) e.preventDefault(); },
        ondrop: (e: DragEvent) => {
          e.preventDefault();
          if (!dragged || dragged === r.id) return;
          const l = settings.watchlist.filter((x) => x !== dragged);
          l.splice(l.indexOf(r.id), 0, dragged);
          settings.watchlist = l;
          view.sort = '';
          dragged = '';
          changed();
        },
      }, i ? el('img', { src: pairIcon(i), alt: '', width: 20, height: 20 }) : el('span'), el('span', { class: 'name' }, known?.label ?? i?.id ?? r.id));
      if (!i) node.append(el('small', { style: `grid-column: span ${view.columns.length}` }, choose ? 'Choose a contract' : 'Unavailable at this broker'));
      else for (const c of view.columns) node.append(cell(r, c));
      return node;
    };
    const draw = () => {
      if (!body.isConnected) return;
      const columns = `20px minmax(64px, 1fr) ${view.columns.map((c) => (c === 'chart' ? '60px' : c === 'range' ? '56px' : 'minmax(52px, max-content)')).join(' ')}`;
      list.style.gridTemplateColumns = columns;
      head.replaceChildren(el('span'), sorter('name', 'Symbol'), ...COLUMNS.filter(([c]) => view.columns.includes(c)).map(([c, t]) => sorter(c, t)));
      view.columns = COLUMNS.map(([c]) => c).filter((c) => view.columns.includes(c));
      let shown = settings.watchlist.map((id) => rows.get(id)).filter((r): r is Row => !!r);
      if (view.tab !== 'All') shown = shown.filter((r) => (view.tab === 'Gainers' ? percent(r) > 0 : percent(r) < 0)).sort((a, b) => (view.tab === 'Gainers' ? percent(b) - percent(a) : percent(a) - percent(b)));
      if (view.sort) shown.sort((a, b) => (view.sort === 'name' ? a.id.localeCompare(b.id) : value(a, view.sort as Column) - value(b, view.sort as Column)) * (view.down ? -1 : 1));
      const nodes: HTMLElement[] = [head];
      if (view.group) {
        for (const kind of ORDER) {
          const part = shown.filter((r) => (app.market.find(r.id)?.kind ?? (marketById(r.id)?.kind === 'other' ? 'Other' : 'Forex')) === kind);
          if (part.length) nodes.push(el('h4', {}, kind), ...part.map(line));
        }
      } else nodes.push(...shown.map(line));
      if (nodes.length === 1) nodes.push(el('p', { class: 'empty' }, view.tab === 'All' ? 'The list is empty. Add a symbol with +.' : `No ${view.tab.toLowerCase()} right now.`));
      list.replaceChildren(...nodes);
      drawDetails();
    };
    const sorter = (c: Column | 'name', text: string) => el('button', {
      type: 'button', class: view.sort === c ? 'sorted' : '', onclick: () => {
        if (view.sort !== c) { view.sort = c; view.down = c !== 'name'; } else if (view.down === (c !== 'name')) view.down = !view.down; else view.sort = '';
        saveView(); draw();
      },
    }, text + (view.sort === c ? (view.down ? ' ↓' : ' ↑') : ''));

    const details = el('div', { class: 'details', hidden: !read('pulse.watchlist.details', true) });
    const drawDetails = () => {
      const i = app.market.find(app.symbol), r = rows.get(app.symbol);
      if (details.hidden || !i) return details.replaceChildren();
      const d = r?.daily.at(-1), t = app.market.quote(app.symbol), digits = i.info.digits;
      const item = (name: string, v: string, cls = '') => el('div', {}, el('span', {}, name), el('b', { class: `num ${cls}` }, v));
      details.replaceChildren(el('h3', {}, el('img', { src: pairIcon(i), alt: '', width: 24, height: 24 }), i.name), el('small', {}, [i.info.name, i.kind, i.info.description].filter(Boolean).join(' · ')),
        ...(t ? [item('Bid', fixed(t.bid, digits)), item('Ask', fixed(t.ask, digits))] : []),
        ...(r && d ? [item('Day', `${signed(change(r), digits)} (${signed(percent(r), 2)}%)`, tone(change(r))), item('Open', fixed(d[1], digits)), item('High', fixed(d[2], digits)), item('Low', fixed(d[3], digits)), item('Week', signed(since(r, 5), 2) + '%', tone(since(r, 5))), item('Month', signed(since(r, 21), 2) + '%', tone(since(r, 21))), item('Tick volume', d[5].toLocaleString('en-US'))]
          : [item('Not on the watchlist', '')]));
    };

    header.slot.append(
      iconButton(ICONS.plus, 'Add a symbol', () => addSymbols(changed)),
      iconButton(ICONS.gear, 'Watchlist options', (e) => openMenu(e, [
        ...COLUMNS.map(([c, text]) => ({ id: c, label: text, checked: view.columns.includes(c), run: () => { view.columns = view.columns.includes(c) ? view.columns.filter((x) => x !== c) : [...view.columns, c]; saveView(); draw(); } })),
        { id: 'group', label: 'Group by asset class', checked: view.group, separatorBefore: true, run: () => { view.group = !view.group; saveView(); draw(); } },
        { id: 'details', label: 'Symbol details', checked: !details.hidden, run: () => { details.hidden = !details.hidden; write('pulse.watchlist.details', !details.hidden); drawDetails(); } },
        { id: 'majors', label: 'Reset to the seven majors', separatorBefore: true, run: () => { settings.watchlist = MAJORS.map((m) => m.id); view.sort = ''; saveView(); changed(); } },
      ])));
    const tabs = el('div', { class: 'p-tabs' });
    const drawTabs = () => tabs.replaceChildren(...(['All', 'Gainers', 'Losers'] as Tab[]).map((t) => el('button', { type: 'button', 'aria-pressed': view.tab === t, onclick: () => { view.tab = t; saveView(); drawTabs(); draw(); } }, t)));
    body.append(tabs, list, details);
    drawTabs();
    follow();
    const offs = [app.on('market', draw), app.on('watchlist', () => { follow(); draw(); })];
    setTimeout(draw);
    return { onOpen: draw, destroy: () => offs.forEach((f) => f()) };
  },
});

function addSymbols(changed: () => void): void {
  openDialog('Add symbols', (body) => {
    let query = '', kind: Kind | 'All' = 'All';
    const all = [...app.market.instruments.values()], out = el('div', { class: 'p-list tall' });
    const draw = () => out.replaceChildren(...all.filter((i) => (kind === 'All' || i.kind === kind) && `${i.id} ${i.name} ${i.info.name} ${i.info.description}`.toLowerCase().includes(query)).slice(0, 200).map((i) => {
      const on = settings.watchlist.includes(i.id);
      return el('button', { type: 'button', class: 'p-row p-main pair', onclick: () => { settings.watchlist = on ? settings.watchlist.filter((x) => x !== i.id) : [...settings.watchlist, i.id]; changed(); draw(); } },
        el('img', { src: pairIcon(i), alt: '', width: 22, height: 22 }), el('b', {}, i.name), el('small', {}, `${i.info.name} · ${i.kind}`), el('span', { class: 'mark' }, on ? 'Added' : 'Add'));
    }));
    const search = el<HTMLInputElement>('input', { type: 'search', placeholder: 'EUR/USD, gold, US100…', class: 'wide', oninput: () => { query = search.value.toLowerCase().replace('/', ''); draw(); } });
    body.append(el('div', { class: 'p-inline' }, search, select<Kind | 'All'>([['All', 'All markets'], ...ORDER.filter((k) => all.some((i) => i.kind === k)).map((k): [Kind, string] => [k, k])], kind, (k) => { kind = k; draw(); }, 'Market')), out);
    draw();
    setTimeout(() => search.focus(), 50);
  });
}
