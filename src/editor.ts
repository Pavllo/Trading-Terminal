// A small code editor: a transparent text field over a coloured copy of the same text.
import { complete, highlight } from '../shared/pine.ts';
import { el } from './dom.ts';

export class CodeEditor {
  readonly root: HTMLElement;
  private readonly area: HTMLTextAreaElement;
  private readonly paint = el('pre', { 'aria-hidden': 'true' });
  private readonly lines = el('div', { class: 'lines', 'aria-hidden': 'true' });
  private readonly menu = el('div', { class: 'complete', hidden: true, role: 'listbox' });
  private marked: number | null = null;
  private choices: { from: number; list: string[]; at: number } = { from: 0, list: [], at: 0 };

  constructor(on: { change(): void; run(): void; save(): void }) {
    this.area = el<HTMLTextAreaElement>('textarea', { spellcheck: false, autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': 'Pine code' });
    const page = el('div', { class: 'page' }, this.paint, this.area, this.menu);
    this.root = el('div', { class: 'p-code' }, this.lines, page);
    this.area.oninput = () => { this.mark(null); this.draw(); on.change(); this.suggest(); };
    this.area.onblur = () => setTimeout(() => this.close(), 120);
    this.area.onclick = () => this.close();
    this.area.onkeydown = (e) => {
      e.stopPropagation(); // the chart has shortcuts on single letters
      const cmd = e.metaKey || e.ctrlKey;
      if (this.choices.list.length) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); this.choices.at = (this.choices.at + (e.key === 'ArrowDown' ? 1 : this.choices.list.length - 1)) % this.choices.list.length; return this.drawMenu(); }
        if ((e.key === 'Enter' || e.key === 'Tab') && !cmd) { e.preventDefault(); return this.accept(this.choices.list[this.choices.at]!); }
        if (e.key === 'Escape') { e.preventDefault(); return this.close(); }
      }
      if (cmd && e.key === 'Enter') { e.preventDefault(); on.run(); }
      else if (cmd && e.key.toLowerCase() === 's') { e.preventDefault(); on.save(); }
      else if (cmd && e.key === '/') { e.preventDefault(); this.eachLine((l) => l.startsWith('//'), (l) => l.replace(/^\/\/ ?/, ''), (l) => (l.trim() ? `// ${l}` : l)); }
      else if (e.key === 'Tab') {
        e.preventDefault();
        if (e.shiftKey || this.area.selectionStart !== this.area.selectionEnd) this.eachLine(() => e.shiftKey, (l) => l.replace(/^ {1,4}/, ''), (l) => (l.trim() ? `    ${l}` : l));
        else this.insert('    ');
      } else if (e.key === 'Enter' && !cmd) {
        e.preventDefault();
        const before = this.value.slice(0, this.area.selectionStart), line = before.slice(before.lastIndexOf('\n') + 1), indent = /^ */.exec(line)![0];
        this.insert(`\n${indent}${/(=>|\bthen)\s*$|^\s*(if|else|for|while|switch|type|enum|method)\b/.test(line) ? '    ' : ''}`);
      }
    };
  }
  get value(): string { return this.area.value; }
  set value(text: string) { this.area.value = text.replaceAll('\t', '    ').replaceAll('\r\n', '\n'); this.mark(null); this.draw(); this.root.scrollTop = 0; }
  focus(): void { this.area.focus(); }
  mark(line: number | null): void {
    this.marked = line;
    this.drawLines();
    if (line !== null) this.root.scrollTop = Math.max(0, (line - 6) * 18);
  }
  private insert(text: string): void {
    // Kept in the browser's own undo history. The fallback is not, but still works.
    if (!document.execCommand('insertText', false, text)) { this.area.setRangeText(text, this.area.selectionStart, this.area.selectionEnd, 'end'); this.area.dispatchEvent(new Event('input')); }
  }
  /** Changes every selected line: back when all of them already have it, forward otherwise. */
  private eachLine(has: (l: string) => boolean, back: (l: string) => string, forward: (l: string) => string): void {
    const v = this.value, from = v.lastIndexOf('\n', this.area.selectionStart - 1) + 1, end = v.indexOf('\n', Math.max(from, this.area.selectionEnd - (this.area.selectionEnd > this.area.selectionStart ? 1 : 0))), to = end < 0 ? v.length : end;
    const lines = v.slice(from, to).split('\n'), undo = lines.filter((l) => l.trim()).every((l) => has(l.trimStart())), text = lines.map((l) => (undo ? back(l) : forward(l))).join('\n');
    this.area.setSelectionRange(from, to);
    this.insert(text);
    this.area.setSelectionRange(from, from + text.length);
  }
  private draw(): void {
    this.paint.innerHTML = `${highlight(this.value)}\n `;
    this.drawLines();
  }
  private drawLines(): void {
    this.lines.replaceChildren(...Array.from({ length: this.value.split('\n').length }, (_, i) => el('span', i + 1 === this.marked ? { class: 'bad' } : {}, String(i + 1))));
  }
  private suggest(): void {
    const at = this.area.selectionStart, found = complete(this.value, at);
    this.choices = { ...found, at: 0 };
    if (!found.list.length) return this.close();
    const before = this.value.slice(0, found.from), line = before.split('\n').length, column = before.length - before.lastIndexOf('\n') - 1;
    this.menu.style.cssText = `top:${line * 18 + 8}px;left:calc(${column}ch + 10px)`;
    this.menu.hidden = false;
    this.drawMenu();
  }
  private drawMenu(): void {
    this.menu.replaceChildren(...this.choices.list.map((name, i) => el('button', { type: 'button', role: 'option', 'aria-selected': i === this.choices.at, onmousedown: (e: Event) => { e.preventDefault(); this.accept(name); } }, name)));
  }
  private accept(name: string): void {
    this.area.setSelectionRange(this.choices.from, this.area.selectionStart);
    this.insert(name);
    this.close();
  }
  private close(): void { this.choices = { from: 0, list: [], at: 0 }; this.menu.hidden = true; }
}
