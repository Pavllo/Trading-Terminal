// Themes. A theme is a handful of colours; everything else on the page is derived from them.
import { createTheme } from '@luxalgo/vela';
import { SKY, type Sky } from '../shared/sky.ts';

export interface Theme {
  id: string;
  name: string;
  ground: string;
  text: string;
  accent: string;
  grid: string;
  gridOn: boolean;
  up: string;
  down: string;
  /** Wick and border. */
  upWick: string;
  downWick: string;
  sky: Sky;
}
const noSky: Sky = { ...SKY, on: false };
export const BUILT_IN: readonly Theme[] = [
  { id: 'night', name: 'Night Sky', ground: '#000000', text: '#e8e8ea', accent: '#fdd835', grid: '#16171b', gridOn: false, up: '#ffffff', down: '#5d606b', upWick: '#ffffff', downWick: '#5d606b', sky: SKY },
  { id: 'mono', name: 'Black and White', ground: '#000000', text: '#e8e8ea', accent: '#fdd835', grid: '#16171b', gridOn: false, up: '#ffffff', down: '#5d606b', upWick: '#ffffff', downWick: '#5d606b', sky: noSky },
  { id: 'teal', name: 'Teal and Silver', ground: '#000000', text: '#e4e6e6', accent: '#6fc0d1', grid: '#14191b', gridOn: false, up: '#3b8595', down: '#a5a5a5', upWick: '#3b8595', downWick: '#a5a5a5', sky: noSky },
  { id: 'pulse', name: 'Pulse', ground: '#11161a', text: '#ece7da', accent: '#f0b64c', grid: '#1b2227', gridOn: true, up: '#4db6a0', down: '#e2705f', upWick: '#4db6a0', downWick: '#e2705f', sky: noSky },
  { id: 'day', name: 'Daylight', ground: '#ffffff', text: '#1c2026', accent: '#1f63d6', grid: '#eef0f3', gridOn: true, up: '#16937a', down: '#d2414c', upWick: '#16937a', downWick: '#d2414c', sky: noSky },
];

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
export const alpha = (hex: string, a: number) => `rgba(${rgb(hex).join(', ')}, ${a})`;
export function mix(a: string, b: string, share: number): string {
  const from = rgb(a), to = rgb(b);
  return '#' + from.map((v, i) => Math.round(v + (to[i]! - v) * share).toString(16).padStart(2, '0')).join('');
}
function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
export const isLight = (hex: string) => luminance(hex) > 0.35;
/** The colour itself, or a version of it that can be seen on this background. */
export function legible(color: string, ground: string, wanted = 2.2): string {
  const away = isLight(ground) ? '#000000' : '#ffffff';
  let result = color;
  for (let share = 0.15; contrast(result, ground) < wanted && share <= 1; share += 0.15) result = mix(color, away, Math.min(1, share));
  return result;
}

/** The theme in the form the chart library takes. Its menus, dialogs and axes derive from it. */
/** The colours around the candles. */
export const canvasOf = (t: Theme) => ({ background: t.ground, text: mix(t.ground, t.text, 0.72), grid: t.gridOn ? t.grid : 'rgba(0, 0, 0, 0)', border: mix(t.ground, t.text, 0.14) });
export function toVela(t: Theme) {
  const accent = legible(t.accent, t.ground);
  return createTheme({
    base: isLight(t.ground) ? 'light' : 'dark', accent, radius: 'sm', font: FONT,
    colors: {
      ...canvasOf(t), up: t.up, down: t.down, accent,
    },
    tokens: { fg: t.text, 'surface-elev': mix(t.ground, t.text, 0.07) },
  });
}
export const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

/** Hands the theme to this app's own stylesheet, which mixes the remaining shades itself. */
export function applyToPage(t: Theme): void {
  const root = document.documentElement.style, accent = legible(t.accent, t.ground);
  for (const [name, value] of Object.entries({
    ground: t.ground, text: t.text, accent, ink: isLight(accent) ? '#0b0d0f' : '#ffffff',
    up: legible(t.up, t.ground), down: legible(t.down, t.ground, 3), good: legible('#4db6a0', t.ground), bad: legible('#e2705f', t.ground),
    warn: legible('#d9a441', t.ground, 4.5), 'code-string': legible('#8fbf7f', t.ground, 4.5), 'code-number': legible('#d99a6c', t.ground, 4.5), 'code-keyword': legible('#b68cd9', t.ground, 4.5), 'code-name': legible('#6fa8dc', t.ground, 4.5),
  })) root.setProperty(`--${name}`, value);
  root.colorScheme = isLight(t.ground) ? 'light' : 'dark';
}

const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
/** Repairs a theme read from storage, or returns null when it is not one. */
export function checkTheme(value: unknown): Theme | null {
  const t = value as Partial<Theme> | null;
  if (!t || typeof t !== 'object' || typeof t.id !== 'string' || typeof t.name !== 'string') return null;
  const base = BUILT_IN[0]!;
  const color = (k: 'ground' | 'text' | 'accent' | 'grid' | 'up' | 'down' | 'upWick' | 'downWick') => (isColor(t[k]) ? t[k] : base[k]);
  const sky = { ...SKY, ...t.sky };
  const within = (v: number, max: number, fallback: number) => (Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : fallback);
  return {
    id: t.id, name: t.name, gridOn: !!t.gridOn, ground: color('ground'), text: color('text'), accent: color('accent'), grid: color('grid'),
    up: color('up'), down: color('down'), upWick: color('upWick'), downWick: color('downWick'),
    sky: { on: !!sky.on, density: within(sky.density, 100, SKY.density), big: within(sky.big, 100, SKY.big), size: Math.round(within(sky.size, 3, SKY.size)), seed: Math.round(within(sky.seed, 1e6, SKY.seed)), bright: within(sky.bright, 100, SKY.bright), dim: within(sky.dim, 100, SKY.dim) },
  };
}
