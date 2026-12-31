// Everything that is remembered between visits lives in this browser's local storage.
import { LADDER, LAZY_DEFAULTS, type LazyOptions } from '../shared/lazy.ts';
import { MAJORS, marketById } from '../shared/markets.ts';
import { isTimeframe, type Source, type Timeframe } from '../shared/protocol.ts';
import type { BrokerSetting } from '../shared/time.ts';
import type { Drawing } from './drawings.ts';
import { BUILT_IN, checkTheme, type Theme } from './theme.ts';

export interface Indicators {
  levels: boolean;
  zigzag: boolean;
  volume: boolean;
  ema: boolean;
  emaPeriod: number;
  weeklyOpen: boolean;
  monthlyOpen: boolean;
}
export interface ChartConfig { market: string; tf: Timeframe; show: Indicators }
export type SyncKey = 'market' | 'tf' | 'crosshair' | 'time' | 'show';

export interface Settings {
  /** Charts beyond the current layout are kept, so a larger layout brings them back. */
  charts: ChartConfig[];
  layout: string;
  active: number;
  sync: Record<SyncKey, boolean>;
  lazy: LazyOptions;
  theme: string;
  favorites: string[];
  zone: 'Europe/Zagreb' | 'UTC';
  watchlist: boolean;
  others: boolean;
  /** Broker server name, then market id, then the contract chosen for it. */
  contracts: Record<string, Record<string, string>>;
  brokerTime: Record<string, BrokerSetting>;
}

export const SHOW: Indicators = { levels: true, zigzag: true, volume: false, ema: false, emaPeriod: 50, weeklyOpen: false, monthlyOpen: false };
const DEFAULTS: Settings = {
  charts: [{ market: 'EURUSD', tf: 'M15', show: SHOW }], layout: '1x1', active: 0,
  sync: { market: false, tf: false, crosshair: true, time: false, show: true },
  lazy: LAZY_DEFAULTS, theme: BUILT_IN[0]!.id,
  favorites: MAJORS.map((m) => m.id), zone: 'Europe/Zagreb', watchlist: true, others: false, contracts: {}, brokerTime: {},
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

export const checkPeriod = (n: number) => n >= 2 && n <= 500;
export function loadSettings(): Settings {
  const saved = read<Partial<Settings> & Partial<Indicators> & { market?: string; tf?: Timeframe }>('pulse.settings', {});
  // Version 1.0 had one chart and kept its choices at the top level.
  if (!saved.charts && saved.market) {
    const { market, tf = 'M15', volume = false, ema = false, emaPeriod = 50, weeklyOpen = false, monthlyOpen = false } = saved;
    saved.charts = [{ market, tf, show: { ...SHOW, volume, ema, emaPeriod, weeklyOpen, monthlyOpen } }];
  }
  const s = structuredClone(DEFAULTS);
  for (const k of Object.keys(s) as (keyof Settings)[]) if (saved[k] !== undefined) Object.assign(s, { [k]: saved[k] });
  s.charts = s.charts.filter((c) => marketById(c?.market) && isTimeframe(c.tf)).map((c) => ({ market: c.market, tf: c.tf, show: { ...SHOW, ...c.show } }));
  if (!s.charts.length) s.charts = structuredClone(DEFAULTS.charts);
  for (const { show } of s.charts) if (!checkPeriod(show.emaPeriod)) show.emaPeriod = SHOW.emaPeriod;
  s.sync = { ...DEFAULTS.sync, ...s.sync };
  s.lazy = { ...structuredClone(LAZY_DEFAULTS), ...s.lazy };
  if (s.lazy.ladder?.length !== LADDER.length) s.lazy.ladder = structuredClone(LAZY_DEFAULTS.ladder);
  s.favorites = s.favorites.filter((id) => marketById(id));
  return s;
}
export const saveSettings = (s: Settings) => write('pulse.settings', s);

export const loadThemes = (): Theme[] => read<unknown[]>('pulse.themes', []).map(checkTheme).filter((t): t is Theme => !!t);
export const saveThemes = (list: Theme[]) => write('pulse.themes', list);

const drawingKey = (source: Source, symbol: string) => `pulse.drawings.${source}.${symbol}`;
export const loadDrawings = (source: Source, symbol: string) => read<Drawing[]>(drawingKey(source, symbol), []);
export const saveDrawings = (source: Source, symbol: string, list: Drawing[]) => write(drawingKey(source, symbol), list);
