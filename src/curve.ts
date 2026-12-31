import type { Summary } from '../shared/paper.ts';
import { el, fixed } from './dom.ts';
import { when } from './jump.ts';

/** Account value after every closed trade. One line in the theme's accent, with a crosshair that names the moment under it. */
export function curve(s: Summary, currency: string): HTMLElement {
  const box = el('div', { class: 'curve' }), w = 340, h = 108, points = s.curve;
  if (points.length < 3) return box;
  const values = points.map((p) => p.value), low = Math.min(...values), high = Math.max(...values), span = high - low || 1, x = (i: number) => (i / (points.length - 1)) * w, y = (v: number) => 6 + (1 - (v - low) / span) * (h - 12);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(''), base = y(points[0]!.value).toFixed(1);
  box.innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Account value after each closed trade"><path class="zero" d="M0 ${base}H${w}"/><path class="line" d="${line}"/><path class="cross" d=""/></svg><i></i>`;
  const tip = el('div', { class: 'tip' }), dot = box.querySelector('i')!, cross = box.querySelector<SVGPathElement>('.cross')!;
  box.append(el('small', { class: 'num high' }, fixed(high, 0)), el('small', { class: 'num low' }, fixed(low, 0)), tip);
  const hide = () => { tip.style.opacity = dot.style.opacity = '0'; cross.setAttribute('d', ''); };
  box.onpointerleave = hide;
  box.onpointermove = (e) => {
    const r = box.getBoundingClientRect(), i = Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - r.x) / r.width) * (points.length - 1)))), p = points[i]!, left = (x(i) / w) * r.width;
    cross.setAttribute('d', `M${x(i)} 0V${h}`);
    dot.style.cssText = `opacity:1;left:${left}px;top:${(y(p.value) / h) * 100}%`;
    tip.replaceChildren(el('b', { class: 'num' }, `${fixed(p.value, 2)} ${currency}`), el('small', {}, i ? when(p.time, true) : 'Before the first trade'));
    tip.style.cssText = `opacity:1;${left < r.width / 2 ? `left:${left + 12}px` : `right:${r.width - left + 12}px`}`;
  };
  return box;
}
