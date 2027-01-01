// Everything that is remembered between visits lives in this browser's local storage.
import { MAJORS, marketById } from '../shared/markets.ts';
import type { Source } from '../shared/protocol.ts';
import type { BrokerSetting } from '../shared/time.ts';
import { BUILT_IN, checkTheme, type Theme } from './theme.ts';

export function read<T>(key: string, fallback: T): T {
  try {
    const text = localStorage.getItem(key);
    return text === null ? fallback : (JSON.parse(text) as T);
  } catch {
    return fallback;
  }
}
let replaced = false;
export function write(key: string, value: unknown): void {
  if (replaced) return;
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window or full storage */ }
}

export interface Settings {
  theme: string;
  /** Broker server name, then market id, then the contract chosen for it. */
  contracts: Record<string, Record<string, string>>;
  brokerTime: Record<string, BrokerSetting>;
  watchlist: string[];
  zone: string;
}
export function loadSettings(): Settings {
  const s = read<Partial<Settings> & { favorites?: string[] }>('pulse.settings', {});
  const favorites = Array.isArray(s.favorites) ? s.favorites.filter((id) => marketById(id)) : [];
  return {
    theme: typeof s.theme === 'string' ? s.theme : BUILT_IN[0]!.id,
    contracts: s.contracts ?? {}, brokerTime: s.brokerTime ?? {},
    // Up to version 1.1 the watchlist held the majors and whatever had a star.
    watchlist: Array.isArray(s.watchlist) ? s.watchlist.filter((v) => typeof v === 'string') : [...new Set([...MAJORS.map((m) => m.id), ...favorites])],
    zone: typeof s.zone === 'string' ? (s.zone === 'UTC' ? 'Etc/UTC' : s.zone) : 'Europe/Zagreb',
  };
}
export const settings = loadSettings();
export const saveSettings = () => write('pulse.settings', { ...read<object>('pulse.settings', {}), ...settings });

export const loadThemes = (): Theme[] => read<unknown[]>('pulse.themes', []).map(checkTheme).filter((t): t is Theme => !!t);
export const saveThemes = (list: Theme[]) => write('pulse.themes', list);

/** Everything that is remembered here, to take to another browser or to the Mac app. */
export const backup = (): string => JSON.stringify({ pulseBackup: 1, saved: new Date().toISOString(), data: { ...localStorage } });
/** Puts a backup in place of everything. What the page on screen still wants to save no longer counts. */
export function restore(data: Record<string, unknown>): void {
  localStorage.clear();
  for (const [key, text] of Object.entries(data)) if (typeof text === 'string') localStorage.setItem(key, text);
  replaced = true;
  location.reload();
}
export const isReplaced = (): boolean => replaced;

/** Demo and live keep separate workspaces, drawings, alerts and paper accounts. */
export const keyFor = (source: Source, name: string) => `pulse2.${source}.${name}`;
