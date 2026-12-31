import { createDialog, createDropdownMenu, type DialogOptions, type MenuItemDescriptor } from '@luxalgo/vela/ui';

type Child = Node | string | null | undefined | false;

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function el<T extends HTMLElement = HTMLElement>(tag: string, props: Record<string, unknown> = {}, ...children: Child[]): T {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k.startsWith('aria-') || k.startsWith('data-') || k === 'class' || k === 'style' || k === 'role' || k === 'for') node.setAttribute(k, String(v));
    else Object.assign(node, { [k]: v });
  }
  node.append(...children.filter((c): c is Node | string => !!c || c === ''));
  return node as T;
}
export const button = (label: string, onclick: (e: MouseEvent) => void, cls = 'btn', props: Record<string, unknown> = {}) =>
  el<HTMLButtonElement>('button', { type: 'button', class: cls, onclick, ...props }, label);

/** An icon button. The label is what screen readers and the tooltip say. */
export function iconButton(icon: string, label: string, onclick: (e: MouseEvent) => void, cls = 'icon-btn'): HTMLButtonElement {
  const b = el<HTMLButtonElement>('button', { type: 'button', class: cls, title: label, 'aria-label': label, onclick });
  b.innerHTML = svg(icon);
  return b;
}
/** 24 by 24 line icons. Only paths written in this project go through here. */
export const svg = (paths: string) =>
  `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const ICONS = {
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16ZM10 21h4"/>',
  order: '<path d="M4 5h16v14H4zM8 10h8M8 14h5"/><path d="m17 13 2 2-2 2"/>',
  book: '<path d="M4 6h9M4 10h13M4 14h7M4 18h16"/>',
  journal: '<path d="M6 4h13v16H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 4v16M12 9h4M12 13h4"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>',
  replay: '<path d="m11 7-6 5 6 5V7ZM20 7l-6 5 6 5V7Z"/>',
  play: '<path d="M7 5v14l11-7L7 5Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  step: '<path d="M6 5v14l9-7-9-7ZM18 5v14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  bookmark: '<path d="M7 4h10v16l-5-4-5 4V4Z"/>',
  star: '<path d="m12 4 2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.8L7 19l1.1-5.5L4 9.7 9.6 9 12 4Z"/>',
  screen: '<path d="M4 5h16v11H4zM9 20h6M12 16v4"/>',
  spark: '<path d="M12 3c.6 4.8 3.2 7.4 8 8-4.8.6-7.4 3.2-8 8-.6-4.8-3.2-7.4-8-8 4.8-.6 7.4-3.2 8-8Z"/>',
  share: '<path d="M12 15V4M8 8l4-4 4 4M5 14v5h14v-5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2"/>',
  camera: '<path d="M4 8h4l1.5-2h5L16 8h4v11H4V8Z"/><circle cx="12" cy="13" r="3.2"/>',
  panel: '<path d="M4 5h16v14H4zM4 14h16"/>',
  trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
  dice: '<path d="M5 5h14v14H5z"/><circle cx="9" cy="9" r=".8"/><circle cx="15" cy="15" r=".8"/><circle cx="12" cy="12" r=".8"/>',
  calendar: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/>',
  footprint: '<path d="M5 4v16M19 4v16M9 6h3M9 10h5M9 14h2M9 18h4"/>',
  tpo: '<path d="M6 5h3M6 9h7M6 13h11M6 17h5"/>',
} as const;

export const fixed = (n: number, digits: number) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const signed = (n: number, digits: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + fixed(Math.abs(n), digits);
export const tone = (n: number) => (n > 0 ? 'up' : n < 0 ? 'down' : '');

export function saveFile(name: string, content: Blob | string, type = 'text/plain'): void {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type }));
  el<HTMLAnchorElement>('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = el<HTMLInputElement>('input', { type: 'file', accept });
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** A dialog in the chart library's own look. Closing it removes it. */
export function openDialog(title: string, build: (body: HTMLElement, close: () => void) => void, options: Partial<DialogOptions> = {}): () => void {
  const host = document.querySelector<HTMLElement>('#app > *') ?? document.body;
  const close = () => { d.hide(); };
  const d = createDialog({
    title, host, align: 'center', ...options,
    content: (body) => { body.classList.add('p-body'); build(body, close); },
    onOpenChange: (open) => { options.onOpenChange?.(open); if (!open) setTimeout(() => d.destroy(), 400); },
  });
  d.show();
  return close;
}
export function confirmDialog(title: string, text: string, action: string, run: () => void): void {
  openDialog(title, (body, close) => {
    body.append(el('p', {}, text), el('div', { class: 'p-actions' }, button('Cancel', close), button(action, () => { close(); run(); }, 'btn danger')));
  });
}
export function askText(title: string, value: string, action: string, run: (text: string) => void): void {
  openDialog(title, (body, close) => {
    const input = el<HTMLInputElement>('input', { type: 'text', value, maxLength: 80, class: 'wide' });
    const done = () => { const t = input.value.trim(); if (t) { close(); run(t); } };
    input.onkeydown = (e) => { if (e.key === 'Enter') done(); };
    body.append(input, el('div', { class: 'p-actions' }, button('Cancel', close), button(action, done, 'btn primary')));
    setTimeout(() => { input.focus(); input.select(); }, 50);
  });
}
export function openMenu(at: HTMLElement | MouseEvent, items: (Omit<MenuItemDescriptor, 'submenu'> & { run?: () => void })[]): void {
  const host = document.querySelector<HTMLElement>('#app > *') ?? document.body;
  const m = createDropdownMenu({
    items, host, onSelect: (id) => items.find((i) => i.id === id)?.run?.(),
    onOpenChange: (open) => { if (!open) setTimeout(() => m.destroy(), 300); },
  });
  if (at instanceof MouseEvent) m.openAt(at.clientX, at.clientY);
  else { const r = at.getBoundingClientRect(); m.openAt({ x: r.x, y: r.y, width: r.width, height: r.height }); }
}
export const field = (label: string, control: HTMLElement, cls = 'field') => el('label', { class: cls }, el('span', {}, label), control);
export function select<T extends string>(options: readonly (readonly [T, string])[], value: T, change: (v: T) => void, label = ''): HTMLSelectElement {
  const s = el<HTMLSelectElement>('select', label ? { 'aria-label': label } : {}, ...options.map(([v, text]) => el('option', { value: v }, text)));
  s.value = value;
  s.onchange = () => change(s.value as T);
  return s;
}
export const id = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
