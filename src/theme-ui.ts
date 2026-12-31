// The theme menu, and the panel for making your own. There is no limit on how many you keep.
import type { Sky } from '../shared/sky.ts';
import { $, el } from './dom.ts';
import { loadThemes, saveThemes } from './store.ts';
import { BUILT_IN, paintFor, type Paint, type Theme } from './theme.ts';

type ColorKey = 'ground' | 'text' | 'accent' | 'grid' | 'up' | 'down' | 'upWick' | 'downWick';
const COLORS: [ColorKey, string][] = [
  ['ground', 'Background'], ['text', 'Text'], ['accent', 'Accent and drawings'], ['up', 'Rising candle'], ['upWick', 'Rising wick and border'],
  ['down', 'Falling candle'], ['downWick', 'Falling wick and border'], ['grid', 'Grid lines'],
];
const RANGES: [Exclude<keyof Sky, 'on' | 'seed' | 'size'>, string, number][] = [
  ['density', 'Star density', 40], ['big', 'Share of big stars', 100], ['bright', 'Fade of bright stars', 100], ['dim', 'Fade of dim stars', 100],
];

export class Themes {
  private own: Theme[] = loadThemes();
  private current: Theme;
  private readonly chosen: (paint: Paint, id: string) => void;

  constructor(id: string, chosen: (paint: Paint, id: string) => void) {
    this.chosen = chosen;
    this.current = [...BUILT_IN, ...this.own].find((t) => t.id === id) ?? BUILT_IN[0]!;
    $('theme-new').onclick = () => { $('theme-menu').hidePopover(); this.create(); };
    $('theme-menu').addEventListener('beforetoggle', () => this.renderMenu());
    this.buildEditor();
  }
  get paint(): Paint { return paintFor(this.current); }

  private use(theme: Theme): void {
    this.current = theme;
    this.chosen(this.paint, theme.id);
    this.renderMenu();
    if ($('theme-editor').hidden) return;
    if (BUILT_IN.includes(theme)) $('theme-editor').hidden = true;
    else this.fillEditor();
  }
  private create(): void {
    const names = new Set(this.own.map((t) => t.name));
    let n = 1;
    while (names.has(`My theme ${n}`)) n++;
    const theme: Theme = { ...structuredClone(this.current), id: crypto.randomUUID(), name: `My theme ${n}` };
    this.own.push(theme);
    saveThemes(this.own);
    this.use(theme);
    this.edit(theme);
  }
  private edit(theme: Theme): void {
    if (this.current !== theme) this.use(theme);
    $('theme-menu').hidePopover();
    $('theme-editor').hidden = false;
    this.fillEditor();
    $<HTMLInputElement>('theme-name').select();
  }
  private remove(): void {
    const index = this.own.indexOf(this.current);
    if (index < 0) return;
    this.own.splice(index, 1);
    saveThemes(this.own);
    $('theme-editor').hidden = true;
    this.use(this.own[Math.min(index, this.own.length - 1)] ?? BUILT_IN[0]!);
  }

  private renderMenu(): void {
    const item = (t: Theme) => {
      const swatch = el('span', { class: 'preview', 'aria-hidden': true, style: `background:${t.ground}` },
        ...[['up', 11, 5], ['down', 14, 3], ['up', 9, 7]].map(([side, height, top]) => el('i', { style: `background:${t[side as 'up' | 'down']};height:${height}px;margin-top:${top}px` })));
      if (t.sky.on) swatch.classList.add('starry');
      return el('div', { class: `theme${t === this.current ? ' chosen' : ''}` },
        el('button', { class: 'pick', 'aria-pressed': t === this.current, onclick: () => this.use(t) }, swatch, el('span', {}, t.name)),
        ...(BUILT_IN.includes(t) ? [] : [el('button', { 'aria-label': `Edit ${t.name}`, onclick: () => this.edit(t) }, 'Edit')]));
    };
    $('theme-list').replaceChildren(...BUILT_IN.map(item), ...(this.own.length ? [el('h3', {}, 'Yours'), ...this.own.map(item)] : []));
  }

  // Editor
  private buildEditor(): void {
    $('theme-colors').replaceChildren(...COLORS.map(([key, label]) =>
      el('label', { class: 'field' }, label, el('input', { type: 'color', id: `t-${key}` }))));
    $('theme-sky').append(...RANGES.map(([key, label, max]) =>
      el('label', { class: 'field' }, label, el('input', { type: 'range', id: `s-${key}`, min: '0', max: String(max) }))));
    $('theme-editor').addEventListener('input', () => this.readEditor());
    $('s-seed').onclick = () => {
      this.current.sky.seed = Math.floor(Math.random() * 100_000);
      this.commit();
    };
    $('theme-done').onclick = () => { $('theme-editor').hidden = true; };
    $('theme-copy').onclick = () => this.create();
    const remove = $('theme-delete');
    remove.onclick = () => {
      if (remove.dataset.sure) this.remove();
      else {
        remove.dataset.sure = 'yes';
        remove.textContent = 'Delete for good?';
      }
    };
    remove.onblur = () => this.calmDelete();
  }
  private calmDelete(): void {
    delete $('theme-delete').dataset.sure;
    $('theme-delete').textContent = 'Delete';
  }
  private fillEditor(): void {
    const t = this.current;
    $<HTMLInputElement>('theme-name').value = t.name;
    for (const [key] of COLORS) $<HTMLInputElement>(`t-${key}`).value = t[key];
    $<HTMLInputElement>('t-gridOn').checked = t.gridOn;
    $<HTMLInputElement>('s-on').checked = t.sky.on;
    $<HTMLSelectElement>('s-size').value = String(t.sky.size);
    for (const [key] of RANGES) $<HTMLInputElement>(`s-${key}`).value = String(t.sky[key]);
    $('theme-sky').hidden = !t.sky.on;
    this.calmDelete();
  }
  private readEditor(): void {
    const t = this.current;
    t.name = $<HTMLInputElement>('theme-name').value.trim() || 'Untitled';
    for (const [key] of COLORS) t[key] = $<HTMLInputElement>(`t-${key}`).value;
    t.gridOn = $<HTMLInputElement>('t-gridOn').checked;
    t.sky.on = $<HTMLInputElement>('s-on').checked;
    t.sky.size = Number($<HTMLSelectElement>('s-size').value);
    for (const [key] of RANGES) t.sky[key] = Number($<HTMLInputElement>(`s-${key}`).value);
    $('theme-sky').hidden = !t.sky.on;
    this.commit();
  }
  private commit(): void {
    saveThemes(this.own);
    this.chosen(this.paint, this.current.id);
  }
}
