// Wires the page together: connection, chart, watchlist, search and settings.
import { ApiFailure, createRequest } from './api.ts';
import { PriceChart } from './chart.ts';
import { ChartFeed } from './feed.ts';
import { loadDrawings, loadSettings, saveDrawings, saveSettings } from './store.ts';
import { CROSSES, MAJORS, MARKETS, OTHERS, formatSpread, marketById, resolve, searchMarkets, type Market, type Resolution } from '../shared/markets.ts';
import {
  TIMEFRAMES, isDateBased, type Bar, type BarsReply, type CopierStatus, type QuotesReply, type Source, type Status, type SymbolInfo, type SymbolsReply, type Tick, type Timeframe,
} from '../shared/protocol.ts';
import { brokerToDisplay, formatOffset, resolveRule, ruleOffset, type BrokerRule, type BrokerSetting } from '../shared/time.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function el(tag: string, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('aria-') || k === 'class') node.setAttribute(k, String(v));
    else Object.assign(node, { [k]: v });
  }
  node.append(...children);
  return node;
}

const request = createRequest();
const settings = loadSettings();
const save = () => saveSettings(settings);
const narrow = matchMedia('(max-width: 760px)');

let source: Source = 'live';
let status: Status | null = null;
let serviceDown = false;
/** Broker symbols, and the server they came from. Null until MT5 has sent them. */
let catalog: { server: string; symbols: SymbolInfo[] } | null = null;
let open: { market: Market; symbol: SymbolInfo } | null = null;
let tick: Tick | null = null;
/** Seconds between the last quote and the broker clock, and when we measured that. */
let quoteAge: { seconds: number; at: number } | null = null;
let hovered: number | null = null;
let bars: readonly Bar[] = [];
let digits = 5;
const quotes = new Map<string, Tick>();
const beats: boolean[] = [];

// ---- Chart and feed -------------------------------------------------------------------------------

const chart = new PriceChart($('chart'), {
  needOlder: () => void feed.loadOlder(),
  hover: (i) => { hovered = i; renderLegend(); },
  atLatest: (yes) => { $('latest').hidden = yes || !bars.length; },
});

const feed = new ChartFeed(request, {
  bars(next, change, n, d) {
    bars = next;
    digits = d;
    if (change === 'older' && hovered !== null) hovered += n;
    if (hovered !== null && hovered >= bars.length) hovered = null;
    chart.setBars(next, settings.tf, d, change, n);
    if (change !== 'update') {
      const missing = chart.drawings.barsMissing();
      if (missing) void feed.loadOlder(Math.min(5000, missing + 50));
    }
    renderLegend();
  },
  reply(reply: BarsReply) {
    if (reply.tick) setTick(reply.tick, reply.status);
    beats.push(reply.tick !== null && beatChanged);
    if (beats.length > 60) beats.shift();
    beatChanged = false;
    chart.drawings.setOpens(settings.weeklyOpen ? reply.opens.W1 ?? null : null, settings.monthlyOpen ? reply.opens.MN1 ?? null : null);
    renderFooter();
  },
  status: applyStatus,
  problem: showNotice,
}, () => document.hidden);

let beatChanged = false;
function setTick(next: Tick, at: Status): void {
  if (next.timeMsc !== tick?.timeMsc || next.bid !== tick.bid || next.ask !== tick.ask) {
    beatChanged = tick !== null;
    if (beatChanged) {
      const mark = document.querySelector('.brand svg')!;
      mark.classList.remove('beat');
      requestAnimationFrame(() => mark.classList.add('beat'));
    }
  }
  tick = next;
  quoteAge = next.timeMsc && at.serverTime ? { seconds: Math.max(0, at.serverTime - next.timeMsc / 1000), at: Date.now() } : null;
  quotes.set(next.symbol, next);
  renderQuote();
  renderWatchQuotes();
}

// ---- Connection -----------------------------------------------------------------------------------

const brokerSetting = (): BrokerSetting => (source === 'demo' ? 'ny' : settings.brokerTime[catalog?.server ?? ''] ?? 'auto');
const brokerRule = (): BrokerRule => resolveRule(brokerSetting(), status?.offset ?? null, Date.now() / 1000);

let clockKey = '';
function syncClock(): void {
  const rule = brokerRule();
  const key = JSON.stringify([rule, settings.zone]);
  if (key === clockKey) return;
  clockKey = key;
  chart.setClock({ rule, zone: settings.zone });
}

function applyStatus(next: Status | null): void {
  serviceDown = next === null;
  if (next) status = next;
  if (next?.source === source && next.broker && catalog && next.broker.server !== catalog.server && next.bridge === 'connected') {
    // The terminal logged in somewhere else, so symbols and candles from before no longer apply.
    feed.stop();
    feed.forget();
    catalog = null;
    open = null;
  }
  syncClock();
  renderSetup();
  renderFooter();
}

/** Runs whenever no chart is polling: waits for MT5, then loads the broker's symbols. */
let connecting: AbortController | null = null;
async function connect(): Promise<void> {
  if (connecting || feed.active) return;
  const attempt = (connecting = new AbortController());
  const from = source;
  try {
    const next = await request<Status>('status', from, {}, attempt.signal);
    if (attempt.signal.aborted) return;
    applyStatus(next);
    if (!catalog && (next.bridge === 'connected' || next.bridge === 'busy')) {
      const { symbols } = await request<SymbolsReply>('symbols', from, {}, attempt.signal);
      if (attempt.signal.aborted) return;
      if (symbols.length) {
        catalog = { server: next.broker?.server ?? '', symbols };
        showNotice(null);
        quotes.clear();
        openMarket(marketById(settings.market)!);
        renderWatchlist();
        void refreshQuotes();
      } else showNotice('MT5 is connected but has no symbols yet. Check that it is logged in to your broker.');
      renderSetup();
    }
  } catch (e) {
    if (!attempt.signal.aborted && e instanceof ApiFailure) {
      applyStatus(e.status);
      if (e.kind !== 'offline') showNotice(e.message);
    }
  } finally {
    if (connecting === attempt) connecting = null;
  }
}

function setSource(next: Source): void {
  source = next;
  connecting?.abort();
  connecting = null;
  feed.stop();
  catalog = null;
  open = null;
  tick = null;
  quoteAge = null;
  status = null;
  bars = [];
  beats.length = 0;
  quotes.clear();
  $('demo-badge').hidden = next !== 'demo';
  showNotice(null);
  renderQuote();
  renderWatchlist();
  void connect();
}

// ---- Opening markets ------------------------------------------------------------------------------

const resolution = (m: Market): Resolution | null =>
  catalog && resolve(m, catalog.symbols, settings.contracts[catalog.server]?.[m.id]);

function openMarket(market: Market): void {
  if (!catalog) {
    // Not connected yet: remember the choice and open it as soon as MT5 answers.
    settings.market = market.id;
    save();
    renderWatchlist();
    renderHeader();
    return;
  }
  const r = resolution(market)!;
  if (r.state === 'unavailable') {
    toast(`Your broker does not offer ${market.label}.`);
    if (!open && market.id !== 'EURUSD') openMarket(MAJORS[0]!);
    return;
  }
  if (r.state === 'choose') return pickContract(market, r.options);
  settings.market = market.id;
  save();
  open = { market, symbol: r.symbol };
  openChart();
  if (narrow.matches) toggleWatchlist(false);
}

function openChart(): void {
  if (!open) return;
  if (tick?.symbol !== open.symbol.name) {
    tick = quotes.get(open.symbol.name) ?? null;
    quoteAge = null;
    beats.length = 0;
  }
  hovered = null;
  const { name } = open.symbol;
  const at = source;
  chart.drawings.setOpens(null, null);
  chart.drawings.onChange = (list) => saveDrawings(at, name, list);
  chart.drawings.setDrawings(loadDrawings(at, name));
  feed.open({ source, symbol: name, tf: settings.tf });
  renderHeader();
  renderQuote();
  renderWatchlist();
  renderSetup();
}

function setTimeframe(tf: Timeframe): void {
  settings.tf = tf;
  save();
  if (open) openChart();
  else renderHeader();
}

function pickContract(market: Market, options: SymbolInfo[]): void {
  $('picker-title').textContent = `Which contract is ${market.label}?`;
  $('picker-options').replaceChildren(...options.map((s) =>
    el('button', {
      class: 'option',
      onclick: () => {
        (settings.contracts[catalog!.server] ??= {})[market.id] = s.name;
        save();
        $<HTMLDialogElement>('picker').close();
        openMarket(market);
      },
    }, el('b', {}, s.name), el('span', {}, [s.description, s.path, s.tradeMode === 0 ? 'disabled by broker' : ''].filter(Boolean).join(' · ')))));
  $<HTMLDialogElement>('picker').showModal();
}

// ---- Watchlist ------------------------------------------------------------------------------------

const majorIds = MAJORS.map((m) => m.id);
function favorites(): Market[] {
  const order = (id: string) => (majorIds.includes(id) ? majorIds.indexOf(id) : 100 + settings.favorites.indexOf(id));
  return [...settings.favorites].sort((a, b) => order(a) - order(b)).map((id) => marketById(id)!);
}
function toggleFavorite(id: string): void {
  settings.favorites = settings.favorites.includes(id) ? settings.favorites.filter((f) => f !== id) : [...settings.favorites, id];
  save();
  renderWatchlist();
  void refreshQuotes();
}
const star = (m: Market) => {
  const on = settings.favorites.includes(m.id);
  const b = el('button', { class: 'star', 'aria-pressed': on, 'aria-label': `${on ? 'Remove' : 'Add'} ${m.label} ${on ? 'from' : 'to'} favorites` });
  b.innerHTML = '<svg><use href="#i-star"/></svg>';
  return b;
};

interface Row { market: Market; symbol: string; bid: HTMLElement; ask: HTMLElement }
let rows: Row[] = [];
function watchRow(m: Market, withStar: boolean): HTMLElement {
  const r = resolution(m);
  const row = el('div', { class: `row${open?.market.id === m.id ? ' active' : ''}${r?.state === 'unavailable' ? ' off' : ''}` });
  const name = el('button', { class: 'open', onclick: () => openMarket(m) }, m.label);
  const s = withStar ? star(m) : el('span');
  if (withStar) s.onclick = () => toggleFavorite(m.id);
  row.append(s, name);
  if (r?.state === 'unavailable') row.append(el('span', { class: 'wide' }, 'Unavailable'));
  else if (r?.state === 'choose') row.append(el('span', { class: 'wide' }, 'Choose contract'));
  else {
    const bid = el('span', { class: 'num' }, '–'), ask = el('span', { class: 'num' }, '–');
    row.append(bid, ask);
    if (r) rows.push({ market: m, symbol: r.symbol.name, bid, ask });
  }
  return row;
}
function renderWatchlist(): void {
  rows = [];
  $('favorites').replaceChildren(...favorites().filter((m) => m.kind !== 'other').map((m) => watchRow(m, true)));
  const offered = catalog ? OTHERS.filter((m) => resolution(m)!.state !== 'unavailable') : [];
  $('others').hidden = !offered.length;
  $('others-toggle').setAttribute('aria-expanded', String(settings.others));
  $('others-rows').replaceChildren(...(settings.others ? offered.map((m) => watchRow(m, false)) : []));
  document.body.classList.toggle('no-watch', !settings.watchlist);
  $('watch-toggle').setAttribute('aria-expanded', String(settings.watchlist));
  renderWatchQuotes();
}
function renderWatchQuotes(): void {
  for (const { symbol, bid, ask } of rows) {
    const q = quotes.get(symbol);
    bid.textContent = q?.bid ? q.bid.toFixed(q.digits) : '–';
    ask.textContent = q?.ask ? q.ask.toFixed(q.digits) : '–';
  }
}
function toggleWatchlist(show = !settings.watchlist): void {
  settings.watchlist = show;
  if (!narrow.matches) save(); // the drawer on a narrow screen is not a lasting preference
  renderWatchlist();
  if (show) void refreshQuotes();
}

let quoting = false;
async function refreshQuotes(): Promise<void> {
  if (quoting || !catalog || !settings.watchlist || document.hidden) return;
  const names = [...new Set(rows.map((r) => r.symbol))].filter((s) => s !== open?.symbol.name);
  if (!names.length) return;
  quoting = true;
  const from = source;
  try {
    const reply = await request<QuotesReply>('quotes', from, { symbol: names });
    if (from !== source) return;
    for (const q of reply.quotes) if (q.symbol !== open?.symbol.name) quotes.set(q.symbol, q);
    renderWatchQuotes();
  } catch { /* the chart feed reports connection problems */ } finally {
    quoting = false;
  }
}

// ---- Search ---------------------------------------------------------------------------------------

const search = $<HTMLDialogElement>('search');
const searchInput = $<HTMLInputElement>('search-input');
let cursor = 0;
let results: Market[] = [];
function openSearch(): void {
  if (document.querySelector('dialog[open]')) return;
  searchInput.value = '';
  cursor = 0;
  search.showModal();
  renderSearch();
  searchInput.focus();
}
function renderSearch(): void {
  const query = searchInput.value;
  const found = searchMarkets(query);
  const groups: [string, Market[]][] = query.trim()
    ? [['', found]]
    : [['Majors', MAJORS], ['Crosses', CROSSES], ['Gold and Nasdaq', OTHERS]];
  results = groups.flatMap(([, list]) => list);
  cursor = Math.max(0, Math.min(cursor, results.length - 1));
  const nodes = groups.flatMap(([title, list]) => [
    ...(title ? [el('h3', {}, title)] : []),
    ...list.map((m) => {
      const r = resolution(m);
      const note = !r ? '' : r.state === 'ready' ? r.symbol.name : r.state === 'choose' ? 'Choose contract' : 'Unavailable';
      const s = m.kind === 'other' ? '' : star(m);
      if (s) s.onclick = () => { toggleFavorite(m.id); renderSearch(); };
      return el('div', { class: `result${results[cursor] === m ? ' cursor' : ''}${r?.state === 'unavailable' ? ' off' : ''}` },
        s, el('button', { class: 'open', tabIndex: -1, onclick: () => chooseResult(m) }, m.label), el('span', { class: 'note' }, note));
    }),
  ]);
  $('search-results').replaceChildren(...(results.length ? nodes : [el('p', {}, 'No market matches that. Try a pair such as EURUSD.')]));
  $('search-results').querySelector('.cursor')?.scrollIntoView({ block: 'nearest' });
}
function chooseResult(m: Market): void {
  search.close();
  openMarket(m);
}
searchInput.addEventListener('input', () => { cursor = 0; renderSearch(); });
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    cursor += e.key === 'ArrowDown' ? 1 : -1;
    renderSearch();
  } else if (e.key === 'Enter' && results[cursor]) chooseResult(results[cursor]!);
});

// ---- Rendering ------------------------------------------------------------------------------------

function renderHeader(): void {
  const market = open?.market ?? marketById(settings.market)!;
  $('pair-name').textContent = market.label;
  $('legend-pair').textContent = market.label;
  $('legend-tf').textContent = settings.tf;
  $('legend-symbol').textContent = open?.symbol.name ?? '';
  $('legend').hidden = !open;
  document.title = `${market.label} ${settings.tf} · Pulse Charts`;
  for (const b of $('timeframes').children) b.setAttribute('aria-pressed', String(b.textContent === settings.tf));
  $<HTMLSelectElement>('timeframe-select').value = settings.tf;
}

function renderQuote(): void {
  const has = !!open && !!tick?.bid;
  $('bid').textContent = has ? tick!.bid.toFixed(tick!.digits) : '–';
  $('ask').textContent = has ? tick!.ask.toFixed(tick!.digits) : '–';
  $('spread').textContent = has ? formatSpread(open!.market, tick!.bid, tick!.ask, tick!.digits) : '–';
}

function renderLegend(): void {
  const i = hovered ?? bars.length - 1;
  const bar = bars[i];
  if (!bar) return $('ohlc').replaceChildren();
  const [, o, h, l, c, v] = bar;
  const item = (label: string, value: string, cls = c >= o ? '' : 'down') => el('span', { class: cls }, `${label} `, el('b', {}, value));
  const ema = chart.emaAt(i);
  $('ohlc').replaceChildren(
    item('O', o.toFixed(digits)), item('H', h.toFixed(digits)), item('L', l.toFixed(digits)), item('C', c.toFixed(digits)),
    item('Ticks', v.toLocaleString('en-US'), 'vol'),
    ...(ema === null ? [] : [item(`EMA ${settings.emaPeriod}`, ema.toFixed(digits), 'ema')]),
  );
}

const two = (n: number) => String(n).padStart(2, '0');
function renderFooter(): void {
  let state = 'waiting', text = 'Waiting for MT5';
  if (serviceDown) [state, text] = ['down', 'Service stopped'];
  else if (source === 'demo') [state, text] = ['demo', 'Demo feed'];
  else if (status?.bridge === 'connected') [state, text] = ['connected', 'Bridge connected'];
  else if (status?.bridge === 'busy') [state, text] = ['busy', 'MT5 is loading history'];
  else if (status?.bridge === 'lost') [state, text] = ['lost', 'MT5 disconnected'];
  $('bridge').dataset.state = state;
  $('bridge').lastElementChild!.textContent = text;
  const live = state === 'connected';
  $('broker').textContent = live && status?.broker ? (status.broker.connected ? status.broker.server : `${status.broker.server}: no broker connection`) : '';
  $('quote').classList.toggle('stale', !live && state !== 'demo');

  if (!tick?.timeMsc || !open) $('last-quote').textContent = open ? 'No quote yet' : '';
  else {
    const d = new Date(brokerToDisplay(brokerRule(), settings.zone, tick.timeMsc / 1000) * 1000);
    const age = quoteAge ? quoteAge.seconds + (Date.now() - quoteAge.at) / 1000 : null;
    const ago = age === null ? '' : age < 90 ? `, ${Math.round(age)} s ago` : age < 5400 ? `, ${Math.round(age / 60)} min ago` : age < 172800 ? `, ${Math.round(age / 3600)} h ago` : `, ${Math.round(age / 86400)} days ago`;
    $('last-quote').textContent = `Last quote ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}${ago}`;
  }
  for (const b of document.querySelectorAll<HTMLElement>('#zones button')) b.setAttribute('aria-pressed', String(b.dataset.zone === settings.zone));
  drawBeats();
}

/** One minute of feed activity: a spike for every second that brought a new tick. */
function drawBeats(): void {
  const canvas = $<HTMLCanvasElement>('beats');
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 240, 32);
  ctx.strokeStyle = '#f0b64c';
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 20);
  const offset = 60 - beats.length;
  beats.forEach((hit, i) => {
    const x = (i + offset) * 4;
    if (hit) { ctx.lineTo(x, 20); ctx.lineTo(x + 1, 5); ctx.lineTo(x + 2.5, 28); ctx.lineTo(x + 4, 20); }
  });
  ctx.lineTo(240, 20);
  ctx.stroke();
}

/** Display only. The copier runs inside MT5 and is switched on and off there. */
async function refreshCopier(): Promise<void> {
  if (document.hidden || serviceDown) return;
  const { lead, followers } = await request<CopierStatus>('copier', 'live', {}).catch((): CopierStatus => ({ lead: null, followers: [] }));
  const live = followers.some((f) => f.live);
  const copies = followers.reduce((n, f) => n + f.copies, 0);
  $('copier').hidden = !lead && !followers.length;
  $('copier').dataset.state = lead && live ? 'connected' : 'busy';
  $('copier').title = followers.map((f) => `${f.login}: ${f.note}`).join('\n');
  $('copier').lastElementChild!.textContent = !lead ? 'Copier: no Lead account'
    : !followers.length ? 'Copier: no follower'
    : live ? `Copier live, ${copies} open` : 'Copier dry run';
}

function renderSetup(): void {
  const show = source === 'live' && !catalog && !bars.length;
  $('setup').hidden = !show;
  if (!show) return;
  const seen = status !== null && status.bridge !== 'waiting';
  $('setup-title').textContent = seen ? 'Waiting for MetaTrader 5' : 'Connect MetaTrader 5';
  $('setup-status').textContent = serviceDown
    ? 'The Pulse Charts service is not running. Start it again with npm start.'
    : status?.bridge === 'connected' ? 'MT5 is connected. Reading your broker’s symbols…'
    : status?.bridge === 'lost' ? 'MT5 was connected and stopped answering. Check that it is open and PulseBridge is still on a chart.'
    : 'Waiting for MT5. Your chart opens here as soon as it connects.';
}

function showNotice(message: string | null): void {
  $('notice').hidden = !message || !$('setup').hidden;
  $('notice').textContent = (message ?? '') + (message && bars.length ? ' Showing the last candles received.' : '');
}
let toastTimer = 0;
function toast(message: string): void {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { $('toast').hidden = true; }, 4000);
}

function renderDetails(): void {
  if (!open || !status) return;
  const { market, symbol } = open;
  const rule = brokerRule();
  const now = Date.now() / 1000;
  const expected = ruleOffset(rule, now);
  const auto = resolveRule('auto', status.offset, now);
  $('details-title').textContent = `${market.label}, ${settings.tf}`;
  const facts: [string, string][] = [
    ['Broker symbol', symbol.name], ['Description', symbol.description || '–'], ['Price digits', String(digits)],
    ['Broker', status.broker?.company ?? '–'], ['Server', status.broker?.server ?? '–'],
    ['MT5 clock now', status.offset === null ? '–' : formatOffset(status.offset)],
    ['Candles loaded', bars.length.toLocaleString('en-US')],
  ];
  $('details-list').replaceChildren(...facts.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
  const select = $<HTMLSelectElement>('broker-time');
  const names: Record<BrokerRule['kind'], string> = { ny: 'New York close', eet: 'Eastern Europe', fixed: 'fixed' };
  const choices: [BrokerSetting, string][] = [
    ['auto', `Automatic (${names[auto.kind]}, ${formatOffset(ruleOffset(auto, now))})`],
    ['ny', 'New York close: UTC+2/+3, US summer time'],
    ['eet', 'Eastern Europe: UTC+2/+3, EU summer time'],
    ...Array.from({ length: 27 }, (_, i): [BrokerSetting, string] => [`fixed:${i - 12}`, `Always ${formatOffset((i - 12) * 3600)}`]),
  ];
  select.replaceChildren(...choices.map(([value, label]) => el('option', { value }, label)));
  select.value = brokerSetting();
  select.disabled = source === 'demo';
  $('broker-time-note').textContent = status.offset !== null && expected !== status.offset
    ? `This does not match MT5, which is at ${formatOffset(status.offset)} right now.`
    : isDateBased(settings.tf) ? 'Daily, weekly and monthly candles keep the broker’s dates.' : 'Used to turn broker candle times into your timezone.';
  const options = resolution(market)?.options ?? [];
  $('change-contract').hidden = options.length < 2;
  $('change-contract').onclick = () => { $<HTMLDialogElement>('details').close(); pickContract(market, options); };
}

// ---- Controls -------------------------------------------------------------------------------------

$('timeframes').append(...TIMEFRAMES.map((tf) => el('button', { onclick: () => setTimeframe(tf) }, tf)));
$('timeframe-select').append(...TIMEFRAMES.map((tf) => el('option', { value: tf }, tf)));
$('timeframe-select').onchange = (e) => setTimeframe((e.target as HTMLSelectElement).value as Timeframe);
$('watch-toggle').onclick = () => toggleWatchlist();
$('scrim').onclick = () => toggleWatchlist(false);
$('pair').onclick = openSearch;
$('add-market').onclick = openSearch;
$('others-toggle').onclick = () => { settings.others = !settings.others; save(); renderWatchlist(); void refreshQuotes(); };
$('fit').onclick = () => chart.fit();
$('latest').onclick = () => chart.latest();
$('demo-start').onclick = () => setSource('demo');
$('demo-exit').onclick = () => setSource('live');
$('setup-url').textContent = location.origin.replace('localhost', '127.0.0.1');
$('setup-copy').onclick = () => void navigator.clipboard.writeText($('setup-url').textContent!).then(() => { $('setup-copy').textContent = 'Copied'; });
$('details-open').onclick = () => { renderDetails(); $<HTMLDialogElement>('details').showModal(); };
$('broker-time').onchange = (e) => {
  settings.brokerTime[catalog?.server ?? ''] = (e.target as HTMLSelectElement).value as BrokerSetting;
  save();
  syncClock();
  renderDetails();
  renderFooter();
};
$('zones').onclick = (e) => {
  const zone = (e.target as HTMLElement).dataset.zone;
  if (!zone) return;
  settings.zone = zone as typeof settings.zone;
  save();
  syncClock();
  renderFooter();
};
// Clicking outside a dialog closes it.
for (const d of document.querySelectorAll('dialog')) d.addEventListener('pointerdown', (e) => {
  const b = d.getBoundingClientRect();
  if (e.target === d && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)) d.close();
});

const layer = chart.drawings;
$('tool-level').onclick = () => layer.setTool($('tool-level').ariaPressed === 'true' ? null : 'level');
$('tool-trend').onclick = () => layer.setTool($('tool-trend').ariaPressed === 'true' ? null : 'trend');
layer.onTool = (tool) => {
  $('tool-level').ariaPressed = String(tool === 'level');
  $('tool-trend').ariaPressed = String(tool === 'trend');
};
layer.onSelect = (d) => {
  $('selection').hidden = !d;
  if (d) $('selection-text').textContent = d.type === 'level' ? `Level ${d.price.toFixed(digits)}` : `Trendline ${d.a.price.toFixed(digits)} to ${d.b.price.toFixed(digits)}`;
};
$('selection-delete').onclick = () => layer.deleteSelected();

function applyOverlays(): void {
  $<HTMLInputElement>('o-volume').checked = settings.volume;
  $<HTMLInputElement>('o-ema').checked = settings.ema;
  $<HTMLInputElement>('o-ema-period').value = String(settings.emaPeriod);
  $<HTMLInputElement>('o-week').checked = settings.weeklyOpen;
  $<HTMLInputElement>('o-month').checked = settings.monthlyOpen;
  chart.setOverlays({ volume: settings.volume, emaPeriod: settings.ema ? settings.emaPeriod : 0 });
  feed.wantOpens = settings.weeklyOpen || settings.monthlyOpen;
  renderLegend();
}
$('overlay-menu').addEventListener('change', () => {
  settings.volume = $<HTMLInputElement>('o-volume').checked;
  settings.ema = $<HTMLInputElement>('o-ema').checked;
  const period = Math.round(Number($<HTMLInputElement>('o-ema-period').value));
  if (period >= 2 && period <= 500) settings.emaPeriod = period;
  settings.weeklyOpen = $<HTMLInputElement>('o-week').checked;
  settings.monthlyOpen = $<HTMLInputElement>('o-month').checked;
  save();
  applyOverlays();
  feed.wake();
});

document.addEventListener('keydown', (e) => {
  const typing = (e.target as HTMLElement).matches('input, select, textarea');
  if (typing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  if (e.key === '/') { e.preventDefault(); openSearch(); }
  else if (e.key === 'Escape') layer.cancel();
  else if (e.key === 'Delete' || e.key === 'Backspace') layer.deleteSelected();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) { feed.wake(); void refreshQuotes(); } });

if (narrow.matches) settings.watchlist = false;
applyOverlays();
renderHeader();
renderWatchlist();
renderQuote();
renderSetup();
renderFooter();
void connect();
setInterval(() => { renderFooter(); void connect(); }, 1000);
setInterval(() => void refreshQuotes(), 3000);
void refreshCopier();
setInterval(() => void refreshCopier(), 5000);

// Read-only handle for the browser tests.
Object.assign(window, { pulse: { chart, feed, settings, markets: MARKETS } });
