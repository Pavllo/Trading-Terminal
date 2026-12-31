// Wires the page together: connection, charts, watchlist, search and settings.
import { ApiFailure, createRequest, pooled } from './api.ts';
import { $, el } from './dom.ts';
import type { Tool } from './drawings.ts';
import { Ladders } from './ladder.ts';
import { buildLayoutMenu, cellStyle, gridStyle } from './layout-ui.ts';
import { buildLazySettings } from './lazy-ui.ts';
import { Pane, type PaneEvents } from './pane.ts';
import { checkPeriod, loadSettings, saveDrawings, saveSettings, type Indicators, type SyncKey } from './store.ts';
import { applyToPage } from './theme.ts';
import { Themes } from './theme-ui.ts';
import { layoutById, nextChart } from '../shared/layout.ts';
import { CROSSES, MAJORS, MARKETS, OTHERS, formatSpread, marketById, resolve, searchMarkets, type Market, type Resolution } from '../shared/markets.ts';
import { TIMEFRAMES, isDateBased, type CopierStatus, type QuotesReply, type Source, type Status, type SymbolInfo, type SymbolsReply, type Tick, type Timeframe } from '../shared/protocol.ts';
import { brokerToDisplay, formatOffset, resolveRule, ruleOffset, type BrokerRule, type BrokerSetting } from '../shared/time.ts';

const request = pooled(createRequest());
const settings = loadSettings();
const save = () => saveSettings(settings);
const narrow = matchMedia('(max-width: 760px)');
const hidden = () => document.hidden;

let source: Source = 'live';
let status: Status | null = null;
let serviceDown = false;
/** Broker symbols, and the server they came from. Null until MT5 has sent them. */
let catalog: { server: string; symbols: SymbolInfo[] } | null = null;
const quotes = new Map<string, Tick>();

// ---- Charts ---------------------------------------------------------------------------------------

const themes = new Themes(settings.theme, (paint, id) => {
  settings.theme = id;
  save();
  applyToPage(paint);
  for (const p of panes) p.chart.setPaint(paint);
  drawBeats();
});
const ladders = new Ladders(request, (symbol) => {
  for (const p of panes) if (p.open?.symbol.name === symbol) p.refreshLevels();
}, hidden);

/** The charts on screen, in the order of settings.charts. The active one takes the header's commands. */
let panes: Pane[] = [];
let active: Pane;
/** The chart that was last touched. Only that one leads the others when the scroll position is shared. */
let leader: Pane | null = null;
const others = (pane: Pane) => panes.filter((p) => p !== pane);

const events: PaneEvents = {
  activate(pane) {
    leader = pane;
    if (pane !== active) activate(pane);
  },
  tick(pane, tick, fresh) {
    quotes.set(tick.symbol, tick);
    if (pane === active) {
      if (fresh) {
        const mark = document.querySelector('.brand svg')!;
        mark.classList.remove('beat');
        requestAnimationFrame(() => mark.classList.add('beat'));
      }
      renderQuote();
      renderFooter();
    }
    renderWatchQuotes();
  },
  status: (next) => applyStatus(next),
  changed: () => { if (!$('setup').hidden) renderSetup(); },
  crosshair(pane, time, price) {
    if (!settings.sync.crosshair) return;
    for (const p of others(pane)) p.ghost(time, p.open?.symbol.name === pane.open?.symbol.name ? price : null);
  },
  moved(pane) {
    if (!settings.sync.time || pane !== leader) return;
    const at = pane.chart.window();
    if (at) for (const p of others(pane)) p.chart.follow(at);
  },
  drawings(pane, list, done) {
    const name = pane.open?.symbol.name;
    if (!name) return;
    for (const p of others(pane)) if (p.open?.symbol.name === name) p.chart.drawings.adopt(list);
    if (done) saveDrawings(source, name, list);
  },
  tool(tool) { if (tool === null && toolInUse) setTool(null); },
  details(pane) {
    activate(pane);
    renderDetails();
    $<HTMLDialogElement>('details').showModal();
  },
};

function activate(pane: Pane): void {
  active = pane;
  settings.active = settings.charts.indexOf(pane.config);
  save();
  for (const p of panes) p.setActive(p === pane);
  renderHeader();
  renderQuote();
  renderFooter();
  renderIndicators();
  renderWatchlist();
}

/** Makes the charts on screen match the chosen layout. A narrow window shows only the active chart. */
function applyLayout(): void {
  const layout = layoutById(narrow.matches ? '1x1' : settings.layout);
  while (settings.charts.length < layout.cells.length) {
    settings.charts.push({ ...nextChart(settings.charts), show: { ...settings.charts[0]!.show } });
  }
  const shown = narrow.matches ? [settings.charts[settings.active] ?? settings.charts[0]!] : settings.charts.slice(0, layout.cells.length);
  const kept = new Map(panes.map((p) => [p.config, p]));
  const fresh: Pane[] = [];
  panes = shown.map((config) => {
    const known = kept.get(config);
    kept.delete(config);
    if (known) return known;
    const pane = new Pane(config, { request, paint: themes.paint, ladders, lazy: () => settings.lazy, hidden }, events);
    pane.setClock({ rule: brokerRule(), zone: settings.zone });
    fresh.push(pane);
    return pane;
  });
  for (const p of kept.values()) p.destroy();
  $('charts').setAttribute('style', gridStyle(layout));
  $('charts').replaceChildren(...panes.map((p) => p.element));
  panes.forEach((p, i) => {
    p.element.setAttribute('style', cellStyle(layout.cells[i]!));
    p.chart.showLogo(i === 0);
  });
  for (const p of fresh) openPane(p);
  activate(panes.find((p) => p.config === settings.charts[settings.active]) ?? panes[0]!);
  leader = active;
  syncLadders();
}

function syncLadders(): void {
  ladders.want(source, panes.flatMap((p) => (p.open ? [{ symbol: p.open.symbol.name, tfs: p.ladderNeeds() }] : [])), settings.lazy.lookback);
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
  for (const p of panes) p.setClock({ rule, zone: settings.zone });
}

function applyStatus(next: Status | null): void {
  serviceDown = next === null;
  if (next) status = next;
  if (next?.source === source && next.broker && catalog && next.broker.server !== catalog.server && next.bridge === 'connected') {
    // The terminal logged in somewhere else, so symbols and candles from before no longer apply.
    catalog = null;
    for (const p of panes) {
      p.clear();
      p.feed.forget();
    }
    ladders.clear();
  }
  syncClock();
  renderSetup();
  renderFooter();
}

/** Something MT5 said while no chart was open yet. */
let setupNote = '';
/** Runs whenever no chart is polling: waits for MT5, then loads the broker's symbols. */
let connecting: AbortController | null = null;
async function connect(): Promise<void> {
  if (connecting || panes.some((p) => p.feed.active)) return;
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
        setupNote = '';
        quotes.clear();
        for (const p of panes) openPane(p);
        syncLadders();
        renderHeader();
        renderWatchlist();
        void refreshQuotes();
      } else setupNote = 'MT5 is connected but has no symbols yet. Check that it is logged in to your broker.';
      renderSetup();
    }
  } catch (e) {
    if (!attempt.signal.aborted && e instanceof ApiFailure) {
      if (e.kind !== 'offline' && e.kind !== 'service') setupNote = e.message;
      applyStatus(e.status);
    }
  } finally {
    if (connecting === attempt) connecting = null;
  }
}

function setSource(next: Source): void {
  source = next;
  connecting?.abort();
  connecting = null;
  for (const p of panes) p.clear();
  ladders.clear();
  catalog = null;
  status = null;
  quotes.clear();
  $('demo-badge').hidden = next !== 'demo';
  setupNote = '';
  renderSetup();
  renderQuote();
  renderWatchlist();
  void connect();
}

// ---- Opening markets ------------------------------------------------------------------------------

const resolution = (m: Market): Resolution | null =>
  catalog && resolve(m, catalog.symbols, settings.contracts[catalog.server]?.[m.id]);

/** Opens the market a chart is set to. Returns false when the broker lacks it or a contract must be chosen. */
function openPane(pane: Pane): boolean {
  if (!catalog) return false;
  const market = marketById(pane.config.market)!;
  const r = resolution(market)!;
  if (r.state !== 'ready') {
    pane.clear();
    if (pane === active && r.state === 'choose') pickContract(market, r.options);
    pane.say(r.state === 'choose' ? `Your broker has several contracts for ${market.label}. Select it in the watchlist to choose one.` : `Your broker does not offer ${market.label}.`);
    return false;
  }
  pane.show(market, r.symbol, source, quotes.get(r.symbol.name) ?? null);
  return true;
}
const targets = (key: SyncKey) => (settings.sync[key] ? panes : [active]);

function openMarket(market: Market): void {
  if (catalog) {
    const r = resolution(market)!;
    if (r.state === 'unavailable') return toast(`Your broker does not offer ${market.label}.`);
    if (r.state === 'choose') return pickContract(market, r.options);
  } // Not connected yet: remember the choice and open it as soon as MT5 answers.
  for (const p of targets('market')) {
    p.config.market = market.id;
    openPane(p);
  }
  opened();
  if (narrow.matches) toggleWatchlist(false);
}
function setTimeframe(tf: Timeframe): void {
  for (const p of targets('tf')) {
    p.config.tf = tf;
    openPane(p);
  }
  opened();
}
function opened(): void {
  save();
  syncLadders();
  renderHeader();
  renderQuote();
  renderWatchlist();
  renderSetup();
}

function pickContract(market: Market, options: SymbolInfo[]): void {
  $('picker-title').textContent = `Which contract is ${market.label}?`;
  $('picker-options').replaceChildren(...options.map((s) =>
    el('button', {
      class: 'option',
      onclick: () => {
        (settings.contracts[catalog!.server] ??= {})[market.id] = s.name;
        $<HTMLDialogElement>('picker').close();
        openMarket(market);
        // Other charts may have been waiting for the same choice.
        for (const p of panes) if (p.config.market === market.id && p.open?.symbol.name !== s.name) openPane(p);
        syncLadders();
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
  const row = el('div', { class: `row${active.config.market === m.id ? ' active' : ''}${r?.state === 'unavailable' ? ' off' : ''}` });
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
  const onScreen = new Set(panes.map((p) => p.open?.symbol.name)); // these charts bring their own quotes
  const names = [...new Set(rows.map((r) => r.symbol))].filter((s) => !onScreen.has(s));
  if (!names.length) return;
  quoting = true;
  const from = source;
  try {
    const reply = await request<QuotesReply>('quotes', from, { symbol: names });
    if (from !== source) return;
    for (const q of reply.quotes) quotes.set(q.symbol, q);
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
  const { config } = active;
  const market = marketById(config.market)!;
  $('pair-name').textContent = market.label;
  document.title = `${market.label} ${config.tf} · Pulse Charts`;
  for (const b of $('timeframes').children) b.setAttribute('aria-pressed', String(b.textContent === config.tf));
  $<HTMLSelectElement>('timeframe-select').value = config.tf;
}

function renderQuote(): void {
  const { tick, open } = active;
  const has = open && tick?.bid;
  $('bid').textContent = has ? tick.bid.toFixed(tick.digits) : '–';
  $('ask').textContent = has ? tick.ask.toFixed(tick.digits) : '–';
  $('spread').textContent = has ? formatSpread(open.market, tick.bid, tick.ask, tick.digits) : '–';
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

  const { tick, open, quoteAge } = active;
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
  ctx.strokeStyle = themes.paint.drawing;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 20);
  const { beats } = active;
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
  const show = source === 'live' && !catalog && !panes.some((p) => p.bars.length);
  $('setup').hidden = !show;
  if (!show) return;
  const seen = status !== null && status.bridge !== 'waiting';
  $('setup-title').textContent = seen ? 'Waiting for MetaTrader 5' : 'Connect MetaTrader 5';
  $('setup-status').textContent = serviceDown
    ? 'The Pulse Charts service is not running. Start it again with npm start.'
    : status?.bridge === 'connected' && setupNote ? setupNote
    : status?.bridge === 'connected' ? 'MT5 is connected. Reading your broker’s symbols…'
    : status?.bridge === 'lost' ? 'MT5 was connected and stopped answering. Check that it is open and PulseBridge is still on a chart.'
    : 'Waiting for MT5. Your chart opens here as soon as it connects.';
}

let toastTimer = 0;
function toast(message: string): void {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { $('toast').hidden = true; }, 4000);
}

function renderDetails(): void {
  if (!active.open || !status) return;
  const { open: { market, symbol }, config: { tf }, bars, digits } = active;
  const rule = brokerRule();
  const now = Date.now() / 1000;
  const expected = ruleOffset(rule, now);
  const auto = resolveRule('auto', status.offset, now);
  $('details-title').textContent = `${market.label}, ${tf}`;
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
    : isDateBased(tf) ? 'Daily, weekly and monthly candles keep the broker’s dates.' : 'Used to turn broker candle times into your timezone.';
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
$('fit').onclick = () => active.chart.fit();
$('demo-start').onclick = () => setSource('demo');
$('demo-exit').onclick = () => setSource('live');
$('setup-url').textContent = location.origin.replace('localhost', '127.0.0.1');
$('setup-copy').onclick = () => void navigator.clipboard.writeText($('setup-url').textContent!).then(() => { $('setup-copy').textContent = 'Copied'; });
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

/** A tool works in whichever chart is clicked next. */
let toolInUse: Tool = null;
function setTool(tool: Tool): void {
  toolInUse = tool;
  $('tool-level').ariaPressed = String(tool === 'level');
  $('tool-trend').ariaPressed = String(tool === 'trend');
  for (const p of panes) if (p.chart.drawings.tool !== tool) p.chart.drawings.setTool(tool);
}
$('tool-level').onclick = () => setTool(toolInUse === 'level' ? null : 'level');
$('tool-trend').onclick = () => setTool(toolInUse === 'trend' ? null : 'trend');

const FLAGS = { levels: 'o-levels', zigzag: 'o-zigzag', volume: 'o-volume', ema: 'o-ema', weeklyOpen: 'o-week', monthlyOpen: 'o-month' } as const;
function renderIndicators(): void {
  const { show } = active.config;
  for (const [key, id] of Object.entries(FLAGS)) $<HTMLInputElement>(id).checked = show[key as keyof typeof FLAGS];
  $<HTMLInputElement>('o-ema-period').value = String(show.emaPeriod);
}
function setIndicators(show: Indicators): void {
  for (const p of targets('show')) {
    p.config.show = { ...show };
    p.applyIndicators();
  }
  save();
  syncLadders();
  renderIndicators();
}
$('indicator-menu').addEventListener('change', () => {
  const show = { ...active.config.show };
  for (const [key, id] of Object.entries(FLAGS)) show[key as keyof typeof FLAGS] = $<HTMLInputElement>(id).checked;
  const period = Math.round(Number($<HTMLInputElement>('o-ema-period').value));
  if (checkPeriod(period)) show.emaPeriod = period;
  setIndicators(show);
});
buildLazySettings(settings.lazy, () => {
  save();
  syncLadders();
  for (const p of panes) p.refreshLevels();
});
$('lazy-open').onclick = () => { $('indicator-menu').hidePopover(); $<HTMLDialogElement>('lazy').showModal(); };
$('lazy-close').onclick = () => $<HTMLDialogElement>('lazy').close();

buildLayoutMenu(() => settings.layout, settings.sync, (id) => {
  settings.layout = id;
  if (settings.active >= layoutById(id).cells.length) settings.active = 0;
  applyLayout();
  save();
}, (key) => {
  save();
  // Turning a switch on brings the other charts in line with the active one.
  if (!settings.sync[key]) {
    if (key === 'crosshair') for (const p of others(active)) p.ghost(null, null);
  } else if (key === 'market') openMarket(marketById(active.config.market)!);
  else if (key === 'tf') setTimeframe(active.config.tf);
  else if (key === 'show') setIndicators(active.config.show);
  else if (key === 'time') { leader = active; events.moved(active); }
});

document.addEventListener('keydown', (e) => {
  const typing = (e.target as HTMLElement).matches('input, select, textarea');
  if (typing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  if (e.key === '/') { e.preventDefault(); openSearch(); }
  else if (e.key === 'Escape') { setTool(null); for (const p of panes) p.chart.drawings.cancel(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') active.chart.drawings.deleteSelected();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  for (const p of panes) p.feed.wake();
  void refreshQuotes();
});
narrow.addEventListener('change', () => {
  settings.watchlist = !narrow.matches;
  applyLayout();
});

if (narrow.matches) settings.watchlist = false;
applyToPage(themes.paint);
applyLayout();
renderSetup();
void connect();
setInterval(() => { renderFooter(); void connect(); }, 1000);
setInterval(() => void refreshQuotes(), 3000);
void refreshCopier();
setInterval(() => void refreshCopier(), 5000);

// Read-only handle for the browser tests.
Object.assign(window, { pulse: { get panes() { return panes; }, get active() { return active; }, settings, ladders, markets: MARKETS } });
