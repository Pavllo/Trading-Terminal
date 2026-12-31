// Simulated market for the "Try demo" button and for the test fixture. Prices are a pure function of
// symbol and time, so every timeframe and every reload agrees without storing anything.
import { TF_SECONDS, type Bar, type BookLevel, type PeriodOpen, type RawTick, type Status, type SymbolInfo, type Tick, type Timeframe } from '../shared/protocol.ts';
import { CROSSES, MAJORS } from '../shared/markets.ts';
import { ruleOffset } from '../shared/time.ts';
import { BridgeError, type BarsQuery, type BarsResult, type MarketData } from './bridge.ts';

const DAY = 86400;
const MONDAY = 4 * DAY;
const WEEK = 7 * DAY;
const DEMO_START = Date.UTC(2005, 0, 3) / 1000;

const USD_VALUE: Record<string, number> = {
  EUR: 1.0932, GBP: 1.2874, AUD: 0.6621, NZD: 0.6043, USD: 1, CAD: 0.7312, CHF: 1.1385, JPY: 0.006674,
  XAU: 2648.4, NDX: 21240, // only used by the test fixture
};

function noise(seed: number, i: number): number {
  let h = Math.imul(seed ^ i, 0x9e3779b1) ^ Math.imul(i + seed, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
  return ((h ^ (h >>> 13)) >>> 0) / 0x80000000 - 1;
}
const PERIODS = Array.from({ length: 21 }, (_, k) => 5 * 2 ** k); // 5 seconds to about two months
const AMPLITUDES = PERIODS.map((p) => 0.0000095 * Math.sqrt(p));

function wander(seed: number, t: number): number {
  let sum = 0;
  for (let k = 0; k < PERIODS.length; k++) {
    const x = t / PERIODS[k]! + k * 0.37;
    const i = Math.floor(x);
    const f = x - i;
    const a = noise(seed + k * 7919, i);
    sum += AMPLITUDES[k]! * (a + (noise(seed + k * 7919, i + 1) - a) * f);
  }
  return sum;
}
const hash = (s: string) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261);

/** Trading time, so Friday's close runs straight into Monday's open. */
function marketTime(t: number): number {
  const s = t - MONDAY;
  const week = Math.floor(s / WEEK);
  return week * 5 * DAY + Math.min(s - week * WEEK, 5 * DAY);
}

export interface DemoMarket { base: string; quote: string; digits: number }
export function demoPrice(m: DemoMarket, t: number): number {
  const value = (c: string) => (USD_VALUE[c] ?? 1) * Math.exp(c === 'USD' ? 0 : wander(hash(c), marketTime(t)));
  return Number((value(m.base) / value(m.quote)).toFixed(m.digits));
}

/** Candle open times the way MT5 stamps them: W1 on Sunday, MN1 on the first of the month. */
export function openTime(tf: Timeframe, t: number): number {
  if (tf === 'MN1') {
    const d = new Date(t * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  }
  if (tf === 'W1') return Math.floor((t - 3 * DAY) / WEEK) * WEEK + 3 * DAY;
  return Math.floor(t / TF_SECONDS[tf]) * TF_SECONDS[tf];
}
export function nextOpen(tf: Timeframe, open: number): number {
  return tf === 'MN1' ? openTime('MN1', open + 32 * DAY) : open + TF_SECONDS[tf];
}
const isWeekend = (t: number) => (((t - MONDAY) % WEEK) + WEEK) % WEEK >= 5 * DAY;

export function demoBar(m: DemoMarket, tf: Timeframe, open: number, now: number): Bar {
  const end = Math.min(nextOpen(tf, open), now + 1);
  const step = Math.max(5, Math.round((nextOpen(tf, open) - open) / 120));
  const first = demoPrice(m, open);
  const close = demoPrice(m, end);
  let high = Math.max(first, close), low = Math.min(first, close), volume = 0;
  for (let t = open; t < end; t += step) {
    const p = demoPrice(m, t);
    high = Math.max(high, p);
    low = Math.min(low, p);
    const hour = (t / 3600) % 24;
    if (!isWeekend(t)) volume += step * (0.35 + 0.9 * Math.exp(-(((hour - 15) / 5) ** 2))) * (0.7 + 0.3 * noise(77, Math.floor(t / 300)));
  }
  return [open, first, high, low, close, Math.max(1, Math.round(volume))];
}

export function demoBars(m: DemoMarket, tf: Timeframe, now: number, pick: { before?: number; since?: number; count: number }): Bar[] {
  const opens: number[] = [];
  let t = openTime(tf, Math.min(now, pick.before ?? now));
  const stop = Math.max(DEMO_START, pick.since ?? -Infinity);
  while (t >= stop && opens.length < pick.count) {
    if (tf === 'W1' || tf === 'MN1' || !isWeekend(t)) opens.push(t);
    t = openTime(tf, t - 1);
  }
  return opens.reverse().map((o) => demoBar(m, tf, o, now));
}

export function demoTick(m: DemoMarket, symbol: string, now: number): Tick {
  const at = Math.floor(now) - (noise(hash(symbol), Math.floor(now)) > 0.4 ? 1 : 0);
  const bid = demoPrice(m, at + 1);
  const point = 10 ** -m.digits;
  const spread = Math.round(8 + 5 * Math.abs(noise(hash(symbol), Math.floor(now / 7)))) * point;
  return { symbol, bid, ask: Number((bid + spread).toFixed(m.digits)), timeMsc: at * 1000, digits: m.digits };
}

/** Simulated ticks: the price once per second, and quiet seconds left out. */
export function demoTicks(m: DemoMarket, symbol: string, from: number, until: number, max = 10_000): { ticks: RawTick[]; complete: boolean } {
  const ticks: RawTick[] = [], seed = hash(symbol);
  let t = Math.ceil(from / 1000), last = 0;
  for (; t * 1000 < until && ticks.length < max; t++) {
    if (isWeekend(t)) { t = MONDAY + (Math.floor((t - MONDAY) / WEEK) + 1) * WEEK - 1; continue; }
    if (noise(seed, t) > 0.55) continue;
    const { bid, ask } = demoTick(m, symbol, t);
    if (bid === last) continue;
    last = bid;
    ticks.push([t * 1000 + Math.round(400 + 390 * noise(seed + 5, t)), bid, ask, 0, 0, 6]);
  }
  return { ticks, complete: t * 1000 >= until };
}
/** Simulated depth. Round prices attract more orders, and every level breathes a little. */
export function demoBook(m: DemoMarket, symbol: string, now: number): BookLevel[] {
  const tick = demoTick(m, symbol, now), step = 10 ** -(m.digits - 1), levels: BookLevel[] = [];
  for (const [side, from, dir] of [['sell', tick.ask, 1], ['buy', tick.bid, -1]] as const) {
    for (let i = 0; i < 20; i++) {
      const index = (dir > 0 ? Math.ceil(from / step - 1e-9) : Math.floor(from / step + 1e-9)) + dir * i, price = Number((index * step).toFixed(m.digits));
      const size = 3 + 2.2 * i ** 0.6 + (index % 10 === 0 ? 14 : index % 5 === 0 ? 5 : 0);
      levels.push({ side, price, volume: Number((size * (1 + 0.45 * noise(hash(symbol) + index, Math.floor(now / 3)))).toFixed(1)) });
    }
  }
  return levels.sort((a, b) => b.price - a.price);
}

const DEMO_MARKETS = new Map([...MAJORS, ...CROSSES].map((m) => [m.id, { base: m.base, quote: m.quote, digits: m.quote === 'JPY' ? 3 : 5 }]));

export class Demo implements MarketData {
  /** Broker clock. On weekends it runs two days behind, so the demo always moves. */
  private now(): number {
    const utc = Date.now() / 1000;
    const broker = utc + ruleOffset({ kind: 'ny' }, utc);
    return isWeekend(broker) ? broker - 2 * DAY : broker;
  }
  private market(symbol: string): DemoMarket {
    const m = DEMO_MARKETS.get(symbol);
    if (!m) throw new BridgeError('mt5', `The demo does not include ${symbol}.`);
    return m;
  }
  status(): Status {
    const utc = Date.now() / 1000;
    return {
      source: 'demo', bridge: 'connected',
      broker: { server: 'Simulated prices', company: 'Pulse demo', connected: true },
      serverTime: Math.floor(this.now()), offset: ruleOffset({ kind: 'ny' }, utc), ea: 'demo',
    };
  }
  async symbols(): Promise<SymbolInfo[]> {
    return [...DEMO_MARKETS].map(([name, m]) => ({
      name, base: m.base, profit: m.quote, calcMode: 0, tradeMode: 4, digits: m.digits,
      description: 'Simulated, not market data', path: 'Demo', contract: 100_000, lotStep: 0.01,
    }));
  }
  async bars(q: BarsQuery): Promise<BarsResult> {
    const m = this.market(q.symbol);
    const now = this.now();
    const pick = { count: q.count, ...(q.mode === 'before' && { before: q.time }), ...(q.mode === 'since' && { since: q.time }) };
    const opens: BarsResult['opens'] = {};
    if (q.opens) for (const tf of ['W1', 'MN1'] as const) opens[tf] = periodOpen(m, tf, now);
    return { digits: m.digits, synced: true, bars: demoBars(m, q.tf, now, pick), tick: q.tick ? demoTick(m, q.symbol, now) : null, opens };
  }
  async book(symbol: string) {
    const m = this.market(symbol), now = this.now();
    return { levels: demoBook(m, symbol, now), tick: demoTick(m, symbol, now) };
  }
  async ticks(symbol: string, from: number, until: number) { return demoTicks(this.market(symbol), symbol, Math.max(from, DEMO_START * 1000), Math.min(until, this.now() * 1000)); }
  async deals() { return { account: null, deals: [] }; }
  async quotes(symbols: string[]): Promise<Tick[]> {
    const now = this.now();
    return symbols.map((s) => demoTick(this.market(s), s, now));
  }
}

export function periodOpen(m: DemoMarket, tf: 'W1' | 'MN1', now: number): PeriodOpen {
  const time = openTime(tf, now);
  return { time, open: demoPrice(m, time) };
}
