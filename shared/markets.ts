// The instruments Pulse Charts knows about and how they map to broker symbols.
import type { SymbolInfo } from './protocol.ts';

export interface Market {
  /** Stable id used in local storage, e.g. EURUSD, GOLD, NAS100. */
  id: string;
  label: string;
  kind: 'major' | 'cross' | 'other';
  base: string;
  quote: string;
}

const forex = (kind: Market['kind'], list: string): Market[] =>
  list.trim().split(/\s+/).map((label) => {
    const [base = '', quote = ''] = label.split('/');
    return { id: base + quote, label, kind, base, quote };
  });

export const MAJORS = forex('major', 'EUR/USD GBP/USD USD/JPY USD/CHF AUD/USD USD/CAD NZD/USD');
export const CROSSES = forex('cross', `
  EUR/GBP EUR/JPY EUR/CHF EUR/AUD EUR/CAD EUR/NZD
  GBP/JPY GBP/CHF GBP/AUD GBP/CAD GBP/NZD
  AUD/JPY AUD/CAD AUD/CHF AUD/NZD
  CAD/JPY CAD/CHF CHF/JPY NZD/JPY NZD/CAD NZD/CHF`);
export const OTHERS: Market[] = [
  { id: 'GOLD', label: 'Gold', kind: 'other', base: 'XAU', quote: 'USD' },
  { id: 'NAS100', label: 'Nasdaq 100', kind: 'other', base: '', quote: 'USD' },
];
export const MARKETS = [...MAJORS, ...CROSSES, ...OTHERS];
export const marketById = (id: string) => MARKETS.find((m) => m.id === id);

const normalize = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Accepts EURUSD, EUR/USD, eur usd, "gold", "nasdaq". */
export function searchMarkets(query: string): Market[] {
  const q = normalize(query);
  if (!q) return MARKETS;
  const aliases: Record<string, string> = { GOLD: 'XAUUSD', NAS100: 'NASDAQUS100USTECNDX' };
  const starts = MARKETS.filter((m) => m.id.startsWith(q));
  const contains = MARKETS.filter(
    (m) => !starts.includes(m) && (m.id + ' ' + normalize(m.label) + ' ' + (aliases[m.id] ?? '')).includes(q),
  );
  return [...starts, ...contains];
}

const FOREX_CALC_MODES = [0, 5]; // SYMBOL_CALC_MODE_FOREX, SYMBOL_CALC_MODE_FOREX_NO_LEVERAGE
const GOLD = /XAU|GOLD/;
const NASDAQ = /NAS(DAQ)?[ ._-]*100|US[ ._-]*(TECH)?[ ._-]*100|USTEC|NDX|NQ100|NASDAQ|^NAS|^NQ/;

/** Every broker contract that could stand for this market, best first. */
export function candidates(market: Market, symbols: SymbolInfo[]): SymbolInfo[] {
  let found: SymbolInfo[];
  if (market.kind === 'other') {
    const pattern = market.id === 'GOLD' ? GOLD : NASDAQ;
    found = symbols.filter((s) => pattern.test(s.name.toUpperCase()) || pattern.test(s.description.toUpperCase()));
  } else {
    found = symbols.filter(
      (s) =>
        s.name.toUpperCase() === market.id ||
        (s.base === market.base && s.profit === market.quote &&
          (FOREX_CALC_MODES.includes(s.calcMode) || normalize(s.name).includes(market.id))),
    );
  }
  const rank = (s: SymbolInfo) => (s.name === market.id ? 0 : s.name.toUpperCase() === market.id ? 1 : 2) + (s.tradeMode === 0 ? 10 : 0);
  return found.sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name));
}

export type Resolution =
  | { state: 'ready'; symbol: SymbolInfo; options: SymbolInfo[] }
  | { state: 'choose'; options: SymbolInfo[] }
  | { state: 'unavailable'; options: [] };

/**
 * Remembered choice first, then an exact name, then a single metadata match.
 * Gold and Nasdaq always need an explicit choice, because names such as GOLD can also be a share.
 */
export function resolve(market: Market, symbols: SymbolInfo[], remembered?: string): Resolution {
  const options = candidates(market, symbols);
  if (!options.length) return { state: 'unavailable', options: [] };
  const chosen = options.find((s) => s.name === remembered);
  if (chosen) return { state: 'ready', symbol: chosen, options };
  if (market.kind === 'other') return { state: 'choose', options };
  const first = options[0]!;
  // An exact name the broker has disabled is usually a leftover next to the real contract.
  const exact = first.name.toUpperCase() === market.id && first.tradeMode !== 0;
  if (exact || options.length === 1) return { state: 'ready', symbol: first, options };
  return { state: 'choose', options };
}

/** Pip size for forex pairs, or null for instruments that have no agreed pip. */
export const pipSize = (market: Market): number | null =>
  market.kind === 'other' ? null : market.quote === 'JPY' ? 0.01 : 0.0001;

export function formatSpread(market: Market, bid: number, ask: number, digits: number): string {
  const pip = pipSize(market);
  return pip === null ? (ask - bid).toFixed(digits) : `${((ask - bid) / pip).toFixed(1)} pips`;
}
