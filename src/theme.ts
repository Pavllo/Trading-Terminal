// Themes. A theme is a handful of colours; everything else on the page is derived from them.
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

/** Colours for things painted on the chart canvas. */
export interface Paint {
  theme: Theme;
  line: string;
  muted: string;
  label: string;
  ink: string;
  drawing: string;
  ema: string;
  week: string;
  month: string;
}
export function paintFor(theme: Theme): Paint {
  const { ground, text, accent } = theme;
  return {
    theme, line: mix(ground, text, 0.14), muted: mix(ground, text, 0.62), label: mix(ground, text, 0.22),
    ink: isLight(accent) ? '#0b0d0f' : '#ffffff',
    drawing: legible(accent, ground), ema: legible('#7cc0e8', ground), week: legible('#8ea2f2', ground), month: legible('#d58fd0', ground),
  };
}

/** Hands the theme to the stylesheet, which mixes the remaining shades itself. */
export function applyToPage(paint: Paint): void {
  const { theme } = paint;
  const root = document.documentElement.style;
  for (const [name, value] of Object.entries({
    ground: theme.ground, text: theme.text, accent: paint.drawing, ink: isLight(paint.drawing) ? '#0b0d0f' : '#ffffff',
    up: legible(theme.up, theme.ground), down: legible(theme.down, theme.ground, 3), ema: paint.ema, week: paint.week, month: paint.month,
    good: legible('#4db6a0', theme.ground), bad: legible('#e2705f', theme.ground),
  })) root.setProperty(`--${name}`, value);
  root.colorScheme = isLight(theme.ground) ? 'light' : 'dark';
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
