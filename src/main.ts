import { VelaWorkspace, type ChartCell, type VelaWorkspaceOptions } from '@luxalgo/vela/workspace';
import { VELA_FRAMES } from '../shared/frames.ts';
import type { Source } from '../shared/protocol.ts';
import { ApiFailure } from './api.ts';
import { app } from './app.ts';
import { $, el } from './dom.ts';
import { keepDrawings } from './drawings.ts';
import { MarketSource } from './market.ts';
import './sky.ts';
import './lazy.ts';
import './capture.ts';
import './favorites.ts';
import './layouts.ts';
import './opens.ts';
import './orderflow.ts';
import './replay.ts';
import { growOnScroll } from './history.ts';
import { barsOf } from './series.ts';
import { chooseContract } from './status.ts';
import { settings } from './store.ts';
import './templates.ts';
import './trade.ts';
import './journal.ts';
import './book.ts';
import './pine.ts';
import './quant.ts';
import { toVela } from './theme.ts';
import { adoptTheme, firstTheme, paintCandles, paintVolume } from './themes.ts';
import './alerts.ts';
import './watchlist.ts';
import { openWorkspaces } from './workspaces.ts';

firstTheme();
const source: Source = sessionStorage.getItem('pulse.demo') ? 'demo' : 'live';
app.market = new MarketSource(source);

// Before the charts: wait for MetaTrader 5, or for "Try demo".

async function waitForMarket(): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      await app.market.connect();
      if (app.market.instruments.size) return;
      setup('MT5 is connected but has no symbols yet. Check that it is logged in to your broker.');
    } catch (e) {
      const failure = e instanceof ApiFailure ? e : null, bridge = failure?.status?.bridge;
      if (tries > 0 || bridge === 'waiting' || failure?.kind === 'service') {
        setup(failure?.kind === 'service' ? failure.message
          : bridge === 'waiting' ? 'Waiting for the first signal from MT5…'
          : bridge === 'lost' ? 'MT5 was connected before, but it does not answer now. Open MetaTrader 5 with the PulseBridge chart.' : failure?.message ?? 'Waiting for MT5…');
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}
function setup(note: string): void {
  $('setup').hidden = false;
  $('setup-status').textContent = note;
}
$('setup-url').textContent = `http://127.0.0.1:${location.port || '80'}`;
$('setup-copy').onclick = async () => {
  await navigator.clipboard.writeText($('setup-url').textContent!);
  $('setup-copy').textContent = 'Copied';
};
$('demo-start').onclick = () => { sessionStorage.setItem('pulse.demo', '1'); location.reload(); };

function start(): void {
  $('setup').hidden = true;
  const { key, storage } = openWorkspaces(source);
  const first = (id: string) => (app.market.instruments.has(id) || app.market.undecided.has(id) ? id : null);
  const options: VelaWorkspaceOptions = {
    layout: '1',
    providers: { [source === 'demo' ? 'demo' : 'mt5']: () => app.market },
    symbol: first('EURUSD') ?? [...app.market.instruments.keys()][0]!,
    timeframe: '15',
    timeframes: VELA_FRAMES,
    bars: 500,
    live: true,
    timezone: settings.zone,
    theme: toVela(app.theme),
    persist: key,
    storage,
    sidebar: { top: ['pulse.watchlist', 'pulse.alerts', '|', 'pulse.order', 'pulse.book', 'pulse.journal', '|', 'pulse.pine', 'pulse.quant', '|', 'panels'], bottom: ['objects', 'dataWindow', '|', 'pulse.themes', 'actions'] },
    drawings: { clearOnSymbolChange: true },
    sync: { drawings: true },
    formatters: { price: (value, ctx) => (ctx.surface !== 'statusLine' && ctx.surface !== 'drawing' && isStudyValue(value, ctx.mintick) ? readable(value) : ctx.fallback()) },
  };
  const ws = (app.ws = new VelaWorkspace('#app', options));
  keepDrawings(ws, source);
  // "/" finds a market. The library has it on the indicators, which move to Cmd or Ctrl and "/".
  ws.keymap.rebind('indicators.open', 'mod+/');
  ws.keymap.register({ id: 'pulse.search', keys: '/', label: 'Find a market', run: () => { setTimeout(() => ws.context().openSymbolSearch()); } }); // later, or the key itself is typed into it
  document.addEventListener('keydown', (e) => { if (e.target === document.body) ws.keymap.handleKeydown(e); }); // before the first click on a chart
  const fresh = storage.get(key) === null;
  const dress = (id: string) => {
    const { chart } = ws.cell(id)!;
    paintCandles(chart);
    growOnScroll(chart);
    adoptTheme(chart);
    chart.on('indicator:added', () => paintVolume(chart));
  };
  Object.assign(window, { pulse: app }); // for the browser console
  ws.cells().forEach((c) => dress(c.id));
  ws.on('cell:created', ({ id }) => {
    dress(id);
    if (addedBefore(id)) return;
    otherTimeframe(id);
    void addDefaults(id);
  });
  if (fresh) {
    ws.cells().forEach((c) => void addDefaults(c.id));
    if (innerWidth >= 900) ws.context().togglePanel('pulse.watchlist', true);
  }
  const room = new Map<string, number>();
  adjustRoom(room);
  ws.on('layout:changed', () => requestAnimationFrame(() => adjustRoom(room)));
  app.emit('market', undefined);
  app.market.onUndecided = (id) => chooseContract(id, app.market.undecided.get(id) ?? [], () => app.show(id));
}
/** The library writes every number like a price, so that an RSI on EUR/USD reads 50.66509. */
function isStudyValue(value: number, mintick: number | undefined): boolean {
  if (!mintick || mintick >= 0.01 || !app.ws || (Math.abs(value) < 0.01 && value !== 0)) return false;
  return !app.ws.cells().some((c) => { const price = barsOf(c.chart).at(-1)?.close; return price && value > price * 0.4 && value < price * 2.5; });
}
function readable(v: number): string {
  const a = Math.abs(v), digits = a >= 1000 || Number.isInteger(v) ? 0 : a >= 1 ? 2 : 4;
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
const addedBefore = (id: string) => app.ws.cell(id)!.chart.presentNativeIndicators().some((t) => t.startsWith('pulse.'));
/** Another chart of the same market is most useful on a timeframe that is not on screen yet. */
function otherTimeframe(id: string): void {
  const cell = app.ws.cell(id)!, others = app.ws.cells().filter((c) => c.id !== id && c.symbol === cell.symbol);
  if (!others.some((c) => c.timeframe === cell.timeframe)) return;
  const free = ['15', '60', '240', '1D', '1W', '5', '30', '1M', '1', '120', '480', '10', '3', '180', '720'].find((tf) => !others.some((c) => c.timeframe === tf));
  if (free) cell.setTimeframe(free);
}
const SMALL = 420;
/** Candles left free at the right for the level labels: most in a large chart, few in one of sixteen. */
const roomFor = (cell: ChartCell) => Math.max(4, Math.min(34, Math.round(cell.host.clientWidth / 24)));
/** Keeps that room right when charts change size, unless it was changed in the chart settings. */
function adjustRoom(sizes: Map<string, number>): void {
  for (const cell of app.ws.cells()) {
    const now = roomFor(cell), before = sizes.get(cell.id);
    if (before !== undefined && before !== now && (cell.chart.renderer.getConfig() as { margins: { right: number } }).margins.right === before) cell.chart.renderer.applyConfig({ margins: { right: now } });
    sizes.set(cell.id, now);
    foldList(cell);
  }
}
/** The list of indicators would cover half of a small chart, so it starts folded there. */
const folded = new Set<string>();
function foldList(cell: ChartCell, tries = 30): void {
  const small = cell.host.clientWidth < SMALL, button = cell.host.querySelector<HTMLButtonElement>('.vela-ind-fold');
  cell.host.classList.toggle('p-small', small);
  if (small === folded.has(cell.id) || app.ws.cell(cell.id) !== cell) return;
  if (!button?.offsetParent) { if (tries) setTimeout(() => foldList(cell, tries - 1), 400); return; } // not drawn yet
  if ((button.getAttribute('aria-label') === 'Hide indicator legend') === small) button.click();
  if (small) folded.add(cell.id); else folded.delete(cell.id);
}
/** A new chart starts with what version 1.1 showed: Lazy Levels and the weekly and monthly open. */
async function addDefaults(id: string): Promise<void> {
  const cell = app.ws.cell(id);
  await cell?.chart.ready();
  await cell?.chart.historyComplete(); // when its timeframe was changed right away, "ready" comes before the candles
  if (!cell || app.ws.cell(id) !== cell) return;
  // As on TradingView, the scale follows the candles; lines far away do not squeeze them.
  cell.chart.renderer.applyConfig({ margins: { right: roomFor(cell) }, priceScale: { priceOnly: true } });
  for (const type of ['volume', 'pulse.lazy', 'pulse.opens']) if (!cell.chart.presentNativeIndicators().includes(type)) cell.addNative(type);
  const bars = barsOf(cell.chart), last = bars.at(-1), before = bars.at(-2);
  if (cell.host.clientWidth < SMALL && last && before) cell.chart.setVisibleRange({ from: bars.at(-50)?.time ?? bars[0]!.time, to: last.time + roomFor(cell) * (last.time - before.time) });
}

void waitForMarket().then(start).catch((e: unknown) => {
  setup(`Pulse Charts could not start: ${e instanceof Error ? e.message : String(e)}`);
  $('setup').append(el('pre', {}, e instanceof Error ? e.stack ?? '' : ''));
});
