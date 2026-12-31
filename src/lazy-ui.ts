// The settings of Lazy Levels. They mirror the inputs of the TradingView script.
import { LADDER, LAZY_DEFAULTS, type LazyOptions } from '../shared/lazy.ts';
import { $, el } from './dom.ts';

type NumberKey = { [K in keyof LazyOptions]: LazyOptions[K] extends number ? K : never }[keyof LazyOptions];
type FlagKey = { [K in keyof LazyOptions]: LazyOptions[K] extends boolean ? K : never }[keyof LazyOptions];
type Field = [key: NumberKey, label: string, min: number, max: number, step?: number] | [key: FlagKey, label: string];

const LEVELS: Field[] = [
  ['maxPer', 'Levels per side and timeframe', 1, 3], ['minDegree', 'Smallest swing degree shown', 1, 3],
  ['mergePct', 'Merge levels within (%)', 0, 2, 0.05], ['snapPct', 'Move a level to a new swing within (%)', 0, 1, 0.05],
  ['originsOnly', 'Trend origins only'], ['hideLower', 'Hide timeframes below the chart’s own'],
];
const STYLE: Field[] = [
  ['pairColors', 'One colour per pair of levels'], ['dottedWhenTested', 'Dotted after the first test'],
  ['fadeTests', 'Fade after this many tests', 2, 9], ['fadeFlips', 'Fade after this many role reversals', 2, 9],
  ['labelOffset', 'Label distance (candles)', 1, 60], ['labelSize', 'Label size', 8, 16],
];
const ZIGZAG: Field[] = [
  ['zzLine', 'Zigzag line'], ['zzLabels', 'HH, HL, LH and LL labels'],
  ['swingN', 'Candles on each side of a swing', 1, 5], ['zzCount', 'Swings shown', 2, 13],
];
const HISTORY: Field[] = [['lookback', 'Candles analysed per timeframe', 300, 1400, 100], ['swingCap', 'Swings kept per timeframe', 40, 300, 10]];

export function buildLazySettings(options: LazyOptions, changed: () => void): void {
  const form = $('lazy-form');
  const field = ([key, label, min, max, step = 1]: Field) => {
    if (min === undefined) {
      const box = el<HTMLInputElement>('input', { type: 'checkbox', checked: options[key] });
      box.onchange = () => { Object.assign(options, { [key]: box.checked }); changed(); };
      return el('label', { class: 'field' }, label, box);
    }
    const input = el<HTMLInputElement>('input', { type: 'number', min: String(min), max: String(max), step: String(step), value: String(options[key]) });
    input.onchange = () => {
      // Out of range goes to the nearest limit. An empty box goes back to what it was.
      const typed = input.value === '' ? Number(options[key]) : Number(input.value);
      const value = Math.max(min, Math.min(max!, step < 1 ? typed : Math.round(typed)));
      input.value = String(value);
      Object.assign(options, { [key]: value });
      changed();
    };
    return el('label', { class: 'field' }, label, input);
  };
  const color = (label: string, get: () => string, set: (v: string) => void) => {
    const input = el<HTMLInputElement>('input', { type: 'color', value: get() });
    input.oninput = () => { set(input.value); changed(); };
    return el('label', { class: 'field' }, label, input);
  };
  const render = () => {
    const rows = LADDER.map((tf, i) => {
      const rung = options.ladder[i]!;
      const on = el<HTMLInputElement>('input', { type: 'checkbox', checked: rung.on });
      const n = el<HTMLInputElement>('input', { type: 'number', min: '1', max: '5', value: String(rung.n), 'aria-label': `Candles on each side of a ${tf} swing` });
      on.onchange = () => { rung.on = on.checked; changed(); };
      n.onchange = () => {
        rung.n = Math.max(1, Math.min(5, Math.round(Number(n.value)) || 1));
        n.value = String(rung.n);
        changed();
      };
      return el('div', { class: 'rung' }, el('label', {}, on, tf), n);
    });
    form.replaceChildren(
      el('h3', {}, 'Timeframes'), el('p', {}, 'The number is how many candles must stay lower or higher on each side of a swing.'), el('div', { class: 'rungs' }, ...rows),
      el('h3', {}, 'Levels'), ...LEVELS.map(field),
      el('h3', {}, 'Look'), ...STYLE.map(field),
      ...['Colour of degree 1', 'Colour of degree 2', 'Colour of degree 3'].map((label, i) => color(label, () => options.degreeColors[i]!, (v) => { options.degreeColors[i] = v; })),
      el('h3', {}, 'Zigzag'), ...ZIGZAG.map(field), color('Zigzag colour', () => options.zzColor, (v) => { options.zzColor = v; }),
      el('h3', {}, 'History'), ...HISTORY.map(field),
    );
  };
  $('lazy-reset').onclick = () => {
    Object.assign(options, structuredClone(LAZY_DEFAULTS));
    render();
    changed();
  };
  render();
}
