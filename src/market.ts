// One source of prices, live MT5 or the demo: broker symbols, the broker clock, candles and quotes.
// It also is the data provider that the charts load from.
import { DataUnavailableError, type BarRange, type DataProvider, type OHLCV, type SymbolDescriptor, type SymbolInfo as VelaSymbolInfo } from '@luxalgo/vela';
import { VELA_FRAMES, toMt5 } from '../shared/frames.ts';
import { MARKETS, marketById, resolve, type Market as Known } from '../shared/markets.ts';
import { isDateBased, type Bar, type BarsReply, type QuotesReply, type Source, type Status, type SymbolInfo, type SymbolsReply, type Tick, type Timeframe } from '../shared/protocol.ts';
import { brokerToUtc, resolveRule, ruleOffset, type BrokerRule, type BrokerSetting } from '../shared/time.ts';
import { ApiFailure, createRequest, pooled, type Request } from './api.ts';
import { saveSettings, settings } from './store.ts';

const PAGE = 5000;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type Kind = 'Forex' | 'Metals' | 'Indices' | 'Energies' | 'Crypto' | 'Stocks' | 'Other';
/** Something that can be charted. The id is what charts, drawings and alerts are saved under. */
export interface Instrument {
  id: string;
  name: string;
  kind: Kind;
  known: Known | null;
  info: SymbolInfo;
}

/** The tabs of the symbol search. */
const PICKER_TYPES: Record<Kind, string> = { Forex: 'forex', Metals: 'commodity', Energies: 'commodity', Indices: 'index', Crypto: 'crypto', Stocks: 'stock', Other: 'other' };
const CRYPTO = /BTC|ETH|XRP|LTC|SOL|ADA|DOGE|CRYPTO/;
function kindOf(s: SymbolInfo, known: Known | null): Kind {
  if (known && known.kind !== 'other') return 'Forex';
  const text = `${s.path} ${s.name} ${s.description}`.toUpperCase();
  if (CRYPTO.test(text)) return 'Crypto';
  if (/XAU|XAG|XPT|XPD|GOLD|SILVER|METAL/.test(text)) return 'Metals';
  if (/OIL|BRENT|WTI|NGAS|NATGAS|ENERG/.test(text)) return 'Energies';
  if (/INDEX|INDICES|INDIC|US30|US500|NAS|NDX|USTEC|GER|DAX|UK100|JP225|SPX/.test(text)) return 'Indices';
  if (s.calcMode === 0 || s.calcMode === 5 || /FOREX|FX/.test(text)) return 'Forex';
  if (/STOCK|SHARE|EQUIT|NYSE|NASDAQ/.test(text) || s.calcMode === 32) return 'Stocks';
  return 'Other';
}

type QuoteListener = (tick: Tick) => void;

export class MarketSource implements DataProvider {
  readonly source: Source;
  readonly request: Request;
  status: Status | null = null;
  instruments = new Map<string, Instrument>();
  /** Known pairs that have several contracts to choose from, and those the broker lacks. */
  undecided = new Map<string, SymbolInfo[]>();
  missing = new Set<string>();
  rule: BrokerRule = { kind: 'ny' };
  readonly ticks = new Map<string, Tick>();
  onStatus: (status: Status | null) => void = () => {};
  /** A chart asked for a pair whose contract still has to be chosen. */
  onUndecided: (id: string) => void = () => {};
  private symbols: SymbolInfo[] = [];
  private readonly watchers = new Map<string, Set<QuoteListener>>();
  private quoteTimer = 0;

  constructor(source: Source, request: Request = createRequest()) {
    this.source = source;
    this.request = pooled(request);
  }

  // Connection

  setStatus(status: Status | null): void {
    this.status = status;
    this.onStatus(status);
  }
  /** Reads the broker's symbols and settles the broker clock. Throws while MT5 is not connected. */
  async connect(): Promise<void> {
    const reply = await this.request<SymbolsReply>('symbols', this.source, {});
    this.symbols = reply.symbols;
    this.setStatus(reply.status);
    this.resolveAll();
    this.rule = resolveRule(this.clockSetting, reply.status.offset, Date.now() / 1000);
  }
  get server(): string { return this.status?.broker?.server ?? ''; }
  get clockSetting(): BrokerSetting { return settings.brokerTime[this.server] ?? 'auto'; }

  private resolveAll(): void {
    this.instruments.clear();
    this.undecided.clear();
    this.missing.clear();
    const chosen = settings.contracts[this.server] ?? {}, used = new Set<string>();
    for (const m of MARKETS) {
      const r = resolve(m, this.symbols, chosen[m.id]);
      if (r.state === 'ready') {
        this.instruments.set(m.id, { id: m.id, name: m.label, kind: kindOf(r.symbol, m), known: m, info: r.symbol });
        used.add(r.symbol.name);
      } else if (r.state === 'choose') this.undecided.set(m.id, r.options);
      else this.missing.add(m.id);
    }
    for (const s of this.symbols) {
      if (used.has(s.name) || this.instruments.has(s.name) || s.tradeMode === 0) continue;
      this.instruments.set(s.name, { id: s.name, name: s.description || s.name, kind: kindOf(s, null), known: null, info: s });
    }
  }
  choose(id: string, contract: string): void {
    (settings.contracts[this.server] ??= {})[id] = contract;
    saveSettings();
    this.resolveAll();
  }
  options(id: string): SymbolInfo[] {
    const m = marketById(id);
    if (!m) return [];
    const r = resolve(m, this.symbols);
    return r.options;
  }

  /** Accepts "EURUSD", "mt5:EURUSD" and the broker's own name. */
  find(ticker: string): Instrument | null {
    const id = ticker.replace(/^(mt5|demo):/i, '');
    return this.instruments.get(id) ?? [...this.instruments.values()].find((i) => i.info.name === id) ?? null;
  }

  // Time. Daily and larger candles are dates; smaller ones are moments.

  toChart(brokerTime: number, tf: Timeframe): number {
    return (isDateBased(tf) ? brokerTime : brokerToUtc(this.rule, brokerTime)) * 1000;
  }
  toBroker(ms: number, tf: Timeframe): number {
    const s = Math.floor(ms / 1000);
    return isDateBased(tf) ? s : s + ruleOffset(this.rule, s);
  }
  /** Now, on the broker's clock, in seconds. */
  brokerNow(): number {
    const utc = Date.now() / 1000;
    return this.source === 'demo' && this.status?.serverTime ? this.status.serverTime : utc + ruleOffset(this.rule, utc);
  }

  // Data provider

  info() {
    return { name: this.source, displayName: this.source === 'demo' ? 'Demo' : 'MT5', supportedTimeframes: VELA_FRAMES, capabilities: {} } as never;
  }
  async listSymbols(): Promise<SymbolDescriptor[]> {
    const list: SymbolDescriptor[] = [...this.instruments.values()].map((i) => ({
      ticker: i.id, type: PICKER_TYPES[i.kind],
      description: i.known && i.info.name !== i.id ? `${i.name} · ${i.info.name}` : i.name,
    }));
    for (const id of this.undecided.keys()) list.push({ ticker: id, type: marketById(id)!.kind === 'other' ? 'other' : 'forex', description: `${marketById(id)!.label} · choose a contract` });
    return list;
  }
  async getSymbolInfo(ticker: string): Promise<VelaSymbolInfo | undefined> {
    const i = this.find(ticker);
    if (!i) return undefined;
    const point = 10 ** -i.info.digits, forex = i.kind === 'Forex';
    return {
      ticker: i.id, description: i.name, type: forex ? 'forex' : i.kind.toLowerCase(),
      currency: i.info.profit || 'USD', basecurrency: i.info.base, mintick: point, pricescale: 10 ** i.info.digits, minmov: 1, pointvalue: 1, mincontract: Math.min(1, i.info.lotStep * i.info.contract) || undefined,
      ...(forex && { pipsize: i.info.profit === 'JPY' ? 0.01 : 0.0001 }),
      timezone: 'Etc/UTC', session: '24x7', volumetype: 'tick',
      timeframes: { finest: '1', default: '15', list: VELA_FRAMES },
    } as unknown as VelaSymbolInfo;
  }
  resolveSymbolIcon(s: SymbolDescriptor): string | undefined {
    const i = this.find(s.ticker);
    return i ? pairIcon(i) : undefined;
  }

  private convert = (tf: Timeframe) => ([t, open, high, low, close, volume]: Bar): OHLCV => ({ time: this.toChart(t, tf), open, high, low, close, volume });

  async getBars(ticker: string, timeframe: string, range: BarRange): Promise<OHLCV[]> {
    const tf = toMt5(timeframe);
    if (!tf) throw new DataUnavailableError({ reason: 'timeframe', symbol: ticker, timeframe, finest: '1', default: '15' });
    return (await this.candles(ticker, tf, range)).map(this.convert(tf));
  }
  /** Candles with MT5's own times. Loads page by page, and waits a little while MT5 is still downloading. */
  async candles(ticker: string, tf: Timeframe, range: { from?: number; to?: number; limit?: number }): Promise<Bar[]> {
    const id = ticker.replace(/^(mt5|demo):/i, '');
    if (this.undecided.has(id)) { this.onUndecided(id); return []; }
    const symbol = this.find(ticker)?.info.name;
    if (!symbol) return [];
    const from = range.from === undefined ? -Infinity : this.toBroker(range.from, tf);
    const limit = range.limit ?? (range.from === undefined ? 1000 : 100_000);
    let before = range.to === undefined || range.to >= Date.now() + 6e5 ? null : this.toBroker(range.to, tf);
    let bars: Bar[] = [], waits = 0, offline = 0;
    while (bars.length < limit) {
      const count = Math.min(PAGE, limit - bars.length);
      let reply: BarsReply;
      try {
        reply = await this.request<BarsReply>('bars', this.source, { symbol, tf, count, ...(before !== null && { before }) });
      } catch (e) {
        // The chart gives up on older candles after one failure, so wait here until MT5 is back.
        if (before === null || !(e instanceof ApiFailure) || offline++ > 100) throw e;
        await pause(3000);
        continue;
      }
      this.take(reply);
      const older = bars.length ? reply.bars.filter((b) => b[0] < bars[0]![0]) : reply.bars;
      if (older.length < count && !reply.synced && waits < 6) { waits++; await pause(700); continue; }
      bars = [...older, ...bars];
      if (older.length < count || bars[0]![0] <= from) break;
      before = bars[0]![0] - 1;
    }
    return bars.filter((b) => b[0] >= from);
  }

  /** New and changed candles, once per second. After a lost connection it brings whatever was missed. */
  subscribe(ticker: string, timeframe: string, onBar: (bar: OHLCV) => void): () => void {
    const tf = toMt5(timeframe), symbol = this.find(ticker)?.info.name;
    if (!tf || !symbol) return () => {};
    const convert = this.convert(tf);
    return this.follow(symbol, tf, (bars) => { for (const b of bars) onBar(convert(b)); });
  }
  follow(symbol: string, tf: Timeframe, onBars: (changed: Bar[]) => void, interval = 1000): () => void {
    const stop = new AbortController(), { signal } = stop;
    const seen = new Map<number, string>();
    let newest: number[] = [], heal = true, healed = 0, online = true;
    void (async () => {
      while (!signal.aborted) {
        try {
          const deep: boolean = heal || Date.now() - healed > 30_000;
          const since: number | null = newest.length ? newest.at(deep ? 0 : -1)! : null;
          const reply: BarsReply = await this.request<BarsReply>('bars', this.source, since === null ? { symbol, tf, count: 10 } : { symbol, tf, since }, signal);
          if (signal.aborted) return;
          if (deep) healed = Date.now();
          const connected = reply.status.broker?.connected ?? true;
          heal = connected && !online;
          online = connected;
          this.take(reply);
          const changed = reply.bars.filter((b) => seen.get(b[0]) !== b.join());
          for (const b of changed) seen.set(b[0], b.join());
          newest = [...seen.keys()].sort((a, b) => a - b).slice(-10);
          for (const t of seen.keys()) if (t < newest[0]!) seen.delete(t);
          if (changed.length) onBars(changed);
        } catch (e) {
          if (signal.aborted) return;
          heal = true;
          if (e instanceof ApiFailure) this.setStatus(e.status);
        }
        const next = document.hidden && interval < 2000 ? 2000 : interval;
        await pause(Math.max(50, next - (Date.now() % next)));
      }
    })();
    return () => stop.abort();
  }

  private take(reply: BarsReply): void {
    this.setStatus(reply.status);
    if (reply.tick) this.tick(reply.tick);
  }

  // Quotes

  private tick(tick: Tick): void {
    const old = this.ticks.get(tick.symbol);
    if (old && old.timeMsc === tick.timeMsc && old.bid === tick.bid && old.ask === tick.ask) return;
    this.ticks.set(tick.symbol, tick);
    this.watchers.get(tick.symbol)?.forEach((f) => f(tick));
  }
  /** Follows a broker symbol's quotes. Everything watched is asked for in one batch every two seconds. */
  watch(symbol: string, listener: QuoteListener): () => void {
    let set = this.watchers.get(symbol);
    if (!set) this.watchers.set(symbol, (set = new Set()));
    set.add(listener);
    // Never from inside this call: a listener may ask to watch something itself.
    queueMicrotask(() => {
      const known = this.ticks.get(symbol);
      if (known && set.has(listener)) listener(known);
    });
    if (!this.quoteTimer) {
      const run = async () => {
        const symbols = [...this.watchers.keys()];
        for (let i = 0; i < symbols.length; i += 60) {
          try {
            const reply = await this.request<QuotesReply>('quotes', this.source, { symbol: symbols.slice(i, i + 60) });
            this.setStatus(reply.status);
            reply.quotes.forEach((q) => this.tick(q));
          } catch (e) {
            if (e instanceof ApiFailure) this.setStatus(e.status);
          }
        }
        this.quoteTimer = this.watchers.size ? window.setTimeout(run, 2000) : 0;
      };
      this.quoteTimer = window.setTimeout(run, 50);
    }
    return () => {
      set.delete(listener);
      if (!set.size) this.watchers.delete(symbol);
    };
  }
  quote(ticker: string): Tick | null {
    const i = this.find(ticker);
    return i ? this.ticks.get(i.info.name) ?? null : null;
  }
}

const COINS: Record<string, [string, string, string]> = {
  EUR: ['#2b4ea2', '#ffd84d', '€'], USD: ['#2f7d4f', '#ffffff', '$'], GBP: ['#7a2f4b', '#ffffff', '£'], JPY: ['#f2f2f2', '#c8102e', '¥'],
  CHF: ['#c8202f', '#ffffff', '₣'], AUD: ['#1d3d7c', '#ffffff', 'A'], CAD: ['#d8343f', '#ffffff', 'C'], NZD: ['#20304f', '#ffffff', 'N'],
  XAU: ['#c79a2b', '#1b1404', 'Au'], XAG: ['#9aa3ab', '#15191c', 'Ag'],
};
const icons = new Map<string, string>();
/** Two overlapping coins, drawn here so that nothing has to be downloaded. */
export function pairIcon(i: Instrument): string {
  const known = icons.get(i.id);
  if (known) return known;
  const coin = (code: string, x: number, r: number) => {
    const [ground, ink, sign] = COINS[code] ?? ['#46505a', '#ffffff', code.slice(0, 2) || i.id.slice(0, 2)];
    return `<circle cx="${x}" cy="${x}" r="${r}" fill="${ground}"/><text x="${x}" y="${x}" dy=".36em" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="600" font-size="${sign.length > 1 ? r * 0.95 : r * 1.25}" fill="${ink}">${sign.replace(/[^\w€$£¥₣]/g, '')}</text>`;
  };
  const pair = i.known?.base && i.known.quote;
  const body = pair ? coin(i.known!.quote, 21, 10.5) + `<circle cx="11.5" cy="11.5" r="12" fill="#000"/>` + coin(i.known!.base, 11.5, 10.5) : coin(i.known?.id === 'NAS100' ? 'NQ' : i.info.base in COINS && i.kind !== 'Forex' ? i.info.base : i.id, 16, 15);
  const url = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${body}</svg>`);
  icons.set(i.id, url);
  return url;
}
