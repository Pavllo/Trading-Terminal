// Everything that is remembered between visits lives in this browser's local storage.
import { isTimeframe, type Source, type Timeframe } from '../shared/protocol.ts';
import { MAJORS, marketById } from '../shared/markets.ts';
import type { BrokerSetting } from '../shared/time.ts';
import type { Drawing } from './drawings.ts';

export interface Settings {
  market: string;
  tf: Timeframe;
  favorites: string[];
  zone: 'Europe/Zagreb' | 'UTC';
  watchlist: boolean;
  others: boolean;
  volume: boolean;
  ema: boolean;
  emaPeriod: number;
  weeklyOpen: boolean;
  monthlyOpen: boolean;
  /** Broker server name, then market id, then the contract chosen for it. */
  contracts: Record<string, Record<string, string>>;
  brokerTime: Record<string, BrokerSetting>;
}

const DEFAULTS: Settings = {
  market: 'EURUSD', tf: 'M15', favorites: MAJORS.map((m) => m.id), zone: 'Europe/Zagreb',
  watchlist: true, others: false, volume: false, ema: false, emaPeriod: 50, weeklyOpen: false, monthlyOpen: false,
  contracts: {}, brokerTime: {},
};

function read<T>(key: string, fallback: T): T {
  try {
    const text = localStorage.getItem(key);
    return text === null ? fallback : (JSON.parse(text) as T);
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window or full storage */ }
}

export function loadSettings(): Settings {
  const s: Settings = { ...structuredClone(DEFAULTS), ...read<Partial<Settings>>('pulse.settings', {}) };
  if (!marketById(s.market)) s.market = DEFAULTS.market;
  if (!isTimeframe(s.tf)) s.tf = DEFAULTS.tf;
  if (!(s.emaPeriod >= 2 && s.emaPeriod <= 500)) s.emaPeriod = DEFAULTS.emaPeriod;
  s.favorites = s.favorites.filter((id) => marketById(id));
  return s;
}
export const saveSettings = (s: Settings) => write('pulse.settings', s);

const drawingKey = (source: Source, symbol: string) => `pulse.drawings.${source}.${symbol}`;
export const loadDrawings = (source: Source, symbol: string) => read<Drawing[]>(drawingKey(source, symbol), []);
export const saveDrawings = (source: Source, symbol: string, list: Drawing[]) => write(drawingKey(source, symbol), list);
