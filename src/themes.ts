// The theme panel: the ready-made themes, and an editor for as many of your own as you like.
import { registerIcon, registerSidePanel } from '@luxalgo/vela/plugin';
import type { Vela } from '@luxalgo/vela';
import type { Sky } from '../shared/sky.ts';
import { app } from './app.ts';
import { ICONS, button, confirmDialog, el, field, id, pickFile, saveFile, select, svg } from './dom.ts';
import { colorWindow } from './native.ts';
import { loadThemes, saveSettings, saveThemes, settings } from './store.ts';
import { BUILT_IN, canvasOf, applyToPage, checkTheme, mix, toVela, type Theme } from './theme.ts';

type ColorKey = 'ground' | 'text' | 'accent' | 'grid' | 'up' | 'down' | 'upWick' | 'downWick';
const COLORS: [ColorKey, string][] = [
  ['ground', 'Background'], ['text', 'Text'], ['accent', 'Accent'], ['up', 'Rising candle'], ['upWick', 'Rising wick and border'],
  ['down', 'Falling candle'], ['downWick', 'Falling wick and border'], ['grid', 'Grid lines'],
];
const RANGES: [Exclude<keyof Sky, 'on' | 'seed' | 'size'>, string, number][] = [
  ['density', 'Star density', 40], ['big', 'Share of big stars', 100], ['bright', 'Fade of bright stars', 100], ['dim', 'Fade of dim stars', 100],
];
const own: Theme[] = loadThemes();
const everything = () => [...BUILT_IN, ...own];

/** The theme used last, for the page before any chart exists. */
export function firstTheme(): Theme {
  app.theme = everything().find((t) => t.id === settings.theme) ?? BUILT_IN[0]!;
  applyToPage(app.theme);
  colorWindow(app.theme.ground);
  return app.theme;
}
const VOLUME = new Set(['#089981', ...BUILT_IN.map((t) => mix(t.ground, t.up, 0.42)), ...own.map((t) => mix(t.ground, t.up, 0.42))]);
/** Volume follows the candles until someone gives it colors of its own. */
export function paintVolume(chart: Vela): void {
  const t = app.theme;
  for (const h of chart.indicators()) {
    if (h.nativeType !== 'volume') continue;
    const now = h.inputValues(), set = { upColor: mix(t.ground, t.up, 0.42), downColor: mix(t.ground, t.down, 0.42) };
    if (VOLUME.has(String(now.upColor))) h.setInputs(set);
    VOLUME.add(set.upColor);
  }
}
/** Candle borders and wicks are chart settings in the library, so they are handed over separately. */
export function paintCandles(chart: Vela): void {
  const t = app.theme;
  paintVolume(chart);
  chart.renderer.applyConfig({ candles: { upColor: t.up, downColor: t.down, borderUpColor: t.upWick, borderDownColor: t.downWick, wickUpColor: t.upWick, wickDownColor: t.downWick } });
}
/** A workspace comes back with the colours it was saved with. If those belong to another theme, this one takes over. */
export function adoptTheme(chart: Vela): void {
  const { layout } = chart.renderer.getConfig() as { layout: { background: string; textColor: string } }, now = canvasOf(app.theme);
  if (layout.background === now.background && layout.textColor === now.text) return;
  if (!everything().map(canvasOf).some((c) => c.background === layout.background && c.text === layout.textColor)) return;
  chart.renderer.applyConfig({
    layout: { background: now.background, textColor: now.text }, grid: { vertLines: { color: now.grid }, horzLines: { color: now.grid } },
    priceScale: { borderColor: now.border }, panes: { separatorColor: now.border },
  });
}
let frame = 0;
export function useTheme(theme: Theme): void {
  app.theme = theme;
  settings.theme = theme.id;
  saveSettings();
  // Dragging in a colour field changes the theme many times a second.
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    applyToPage(app.theme);
    colorWindow(app.theme.ground);
    app.ws.setTheme(toVela(app.theme));
    app.ws.cells().forEach((c) => paintCandles(c.chart));
    app.emit('theme', app.theme);
  });
}

const swatch = (t: Theme) => el('span', { class: `preview${t.sky.on ? ' starry' : ''}`, 'aria-hidden': true, style: `background:${t.ground}` },
  ...([['up', 11, 5], ['down', 14, 3], ['up', 9, 7]] as const).map(([side, height, top]) => el('i', { style: `background:${t[side]};height:${height}px;margin-top:${top}px` })));

registerIcon('pulse-moon', svg(ICONS.moon));
registerSidePanel({
  id: 'pulse.themes', title: 'Themes', icon: 'pulse-moon', order: 90, width: 290, placement: 'column',
  mount(_ctx, body) {
    body.classList.add('p-body');
    const list = el('div', { class: 'p-themes' }), editor = el('div', { class: 'p-editor' });
    const add = (t: Theme) => { own.push(t); saveThemes(own); useTheme(t); draw(); editor.scrollIntoView({ block: 'nearest' }); };
    const copy = () => {
      const names = new Set(own.map((t) => t.name));
      let n = 1;
      while (names.has(`My theme ${n}`)) n++;
      add({ ...structuredClone(app.theme), id: id(), name: `My theme ${n}` });
    };
    const drawList = () => {
      const item = (t: Theme) => el('button', { type: 'button', class: 'pick', 'aria-pressed': t.id === app.theme.id, onclick: () => { useTheme(t); draw(); } }, swatch(t), el('span', {}, t.name));
      list.replaceChildren(...BUILT_IN.map(item), ...(own.length ? [el('h4', {}, `Yours (${own.length})`), ...own.map(item)] : []));
    };
    const drawEditor = () => {
      const t = app.theme;
      if (!own.includes(t)) return editor.replaceChildren(el('p', { class: 'note' }, 'The ready-made themes stay as they are. Make a copy to change the colors, the grid and the stars.'));
      const changed = () => { saveThemes(own); useTheme(t); };
      const color = ([key, label]: [ColorKey, string]) => {
        const input = el<HTMLInputElement>('input', { type: 'color', value: t[key], oninput: () => { t[key] = input.value; changed(); drawList(); } });
        return field(label, input);
      };
      const check = (label: string, value: boolean, set: (v: boolean) => void) => {
        const input = el<HTMLInputElement>('input', { type: 'checkbox', checked: value, onchange: () => { set(input.checked); changed(); draw(); } });
        return field(label, input);
      };
      const name = el<HTMLInputElement>('input', { type: 'text', value: t.name, maxLength: 40, oninput: () => { t.name = name.value.trim() || 'Untitled'; saveThemes(own); drawList(); } });
      editor.replaceChildren(
        el('h4', {}, 'Edit theme'), field('Name', name), ...COLORS.map(color), check('Show grid lines', t.gridOn, (v) => { t.gridOn = v; }), check('Starry sky', t.sky.on, (v) => { t.sky.on = v; }),
        ...(t.sky.on ? [
          field('Largest star', select([['0', 'Tiny'], ['1', 'Small'], ['2', 'Normal'], ['3', 'Large']], String(t.sky.size) as '0', (v) => { t.sky.size = Number(v); changed(); })),
          ...RANGES.map(([key, label, max]) => {
            const input = el<HTMLInputElement>('input', { type: 'range', min: '0', max: String(max), value: String(t.sky[key]), oninput: () => { t.sky[key] = Number(input.value); changed(); } });
            return field(label, input);
          }),
          button('Shuffle the stars', () => { t.sky.seed = Math.floor(Math.random() * 100_000); changed(); }),
        ] : []),
        el('div', { class: 'p-actions' }, button('Save as a file', () => saveFile(`${t.name.replace(/[^\w -]+/g, '') || 'theme'}.pulse-theme.json`, JSON.stringify({ pulseTheme: 1, ...t }, null, 1), 'application/json')),
          button('Delete', () => confirmDialog('Delete theme', `“${t.name}” will be deleted for good.`, 'Delete', () => {
            own.splice(own.indexOf(t), 1);
            saveThemes(own);
            useTheme(own.at(-1) ?? BUILT_IN[0]!);
            draw();
          }))),
      );
    };
    const draw = () => { drawList(); drawEditor(); };
    body.append(list, el('div', { class: 'p-actions start' }, button('New theme', copy, 'btn primary'), button('Open a file…', async () => {
      const file = await pickFile('.json,application/json');
      let theme: Theme | null = null;
      try { theme = file && checkTheme({ id: '', name: 'Theme', ...JSON.parse(await file.text()) }); } catch { /* reported below */ }
      if (theme) add({ ...theme, id: id() });
      else if (file) app.toast('That file is not a Pulse Charts theme.', 'error');
    })), editor);
    draw();
    return { onOpen: draw };
  },
});
