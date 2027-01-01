// Bar replay: go back to any candle and let the market play again. All charts share one clock.
import { lowerTimeframeTicks } from '@luxalgo/vela';
import { registerIcon, registerRendererLayer, registerWidgetAction, registerWidgetAttachment, type DockedStrip, type WidgetContext } from '@luxalgo/vela/plugin';
import { TF_SECONDS, type Timeframe } from '../shared/protocol.ts';
import { toMt5 } from '../shared/frames.ts';
import { app } from './app.ts';
import { ICONS, button, el, iconButton, openMenu, select, svg } from './dom.ts';
import { moved, scrubEnd, scrubTo, shownOf, tapeOf } from './scrub.ts';
import { begin } from './sky.ts';
import { read, write } from './store.ts';
import { alpha, mix } from './theme.ts';

const SPEEDS = [['3000', '0.3x'], ['2000', '0.5x'], ['1000', '1x'], ['500', '2x'], ['200', '5x'], ['100', '10x'], ['30', '30x']] as const;
const STEPS: Timeframe[] = ['M1', 'M5', 'M15', 'H1'];
const ui = { speed: '500' as (typeof SPEEDS)[number][0], step: 'bar', pinned: true, ...read<object>('pulse.replay', {}) };
const saveUi = () => write('pulse.replay', ui);

let bar: HTMLElement | null = null, undock: DockedStrip | null = null, picking = false, context: WidgetContext;

function open(): void {
  if (bar) return close();
  build();
  pick(!app.ws.replay.state.active);
}
function close(): void {
  pick(false);
  if (app.ws.replay.state.active) app.ws.replay.stop();
  undock?.();
  bar?.remove();
  bar = undock = null;
  app.ws.refreshActions();
}
const repaint = () => app.ws.cells().forEach((c) => c.chart.resize());
/** While picking, the next click on a chart chooses the candle to start from. */
function pick(on: boolean): void {
  if (picking === on) return;
  picking = on;
  app.ws.root.classList.toggle('p-picking', on);
  repaint();
  draw();
}
async function startAt(from: number): Promise<void> {
  pick(false);
  const playing = app.ws.replay.state.playing;
  if (playing) app.ws.replay.pause();
  setTicks();
  try { await app.ws.replay.start({ from }); } catch { app.toast('That moment could not be loaded.', 'error'); }
  if (playing) app.ws.replay.play(Number(ui.speed));
  draw();
}
/** Candles can appear whole, or grow from smaller ones the way they did live. */
function setTicks(): void {
  for (const c of app.ws.cells()) {
    const own = toMt5(c.timeframe), step = ui.step === 'bar' ? null : (ui.step as Timeframe);
    c.chart.replay.setTicks(step && own && TF_SECONDS[step] < TF_SECONDS[own] ? lowerTimeframeTicks(c.chart, String(TF_SECONDS[step] / 60)) : null);
  }
}
const zoned = (ms: number) => new Date(ms).toLocaleString('en-GB', { timeZone: app.cell.displayTimezone || 'UTC', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

let draw: () => void = () => {};
function build(): void {
  const { replay } = app.ws;
  const from = button('Replay from', (e) => openMenu(e.currentTarget as HTMLElement, [
    { id: 'pick', label: 'Pick a candle on the chart', run: () => pick(true) },
    { id: 'date', label: 'Date and time…', run: () => { when.hidden = false; when.focus(); try { when.showPicker(); } catch { /* typed instead */ } } },
    { id: 'random', label: 'A random candle', run: () => { const b = app.cell.chart.replay.bounds; if (b) void startAt(b.first + (0.1 + 0.8 * Math.random()) * (b.last - b.first)); } },
    { id: 'first', label: 'The first loaded candle', run: () => { const b = app.cell.chart.replay.bounds; if (b) void startAt(b.first); } },
  ]));
  const when = el<HTMLInputElement>('input', { type: 'datetime-local', 'aria-label': 'Go to date', hidden: true, onchange: () => { const t = new Date(when.value).getTime(); if (Number.isFinite(t)) void startAt(t); when.hidden = true; } });
  const toggle = () => { if (replay.state.playing) replay.pause(); else replay.play(Number(ui.speed)); draw(); };
  const play = iconButton(ICONS.play, 'Play', toggle);
  const next = iconButton(ICONS.step, 'Next candle (Shift →)', () => { replay.step(); draw(); });
  const update = button('Next update', () => { replay.stepUpdate(); draw(); });
  const speed = select(SPEEDS, ui.speed, (v) => { ui.speed = v; saveUi(); if (replay.state.playing) replay.play(Number(v)); }, 'Speed');
  const step = select([['bar', 'Whole candles'], ...STEPS.map((s): [string, string] => [s, `Build from ${s}`])], ui.step, (v) => { ui.step = v; saveUi(); setTicks(); draw(); }, 'How candles appear');
  // The slider counts candles, so weekends take no room on it. The charts follow while it moves.
  let held: 'no' | 'starting' | 'playing' | 'paused' = 'no';
  const drag = async () => {
    if (held === 'no') {
      pick(false);
      held = replay.state.playing ? 'playing' : 'paused';
      if (held === 'playing') replay.pause();
      if (!replay.state.active) {
        held = 'starting';
        const all = tapeOf(app.cell.chart);
        await startAt(all[Math.min(Number(slider.value), all.length - 1) - 1]!.time);
        held = 'paused';
      }
    }
    if (held !== 'starting' && replay.state.active) scrubTo(Number(slider.value), draw);
  };
  const release = () => {
    if (held === 'starting') return void setTimeout(release, 50);
    if (held === 'no') return;
    const again = held === 'playing';
    held = 'no';
    if (!replay.state.active) return;
    scrubEnd();
    if (again) replay.play(Number(ui.speed));
    draw();
  };
  const slider = el<HTMLInputElement>('input', { type: 'range', class: 'history', min: 1, 'aria-label': 'Move through history', oninput: () => void drag(), onchange: release });
  const time = el('span', { class: 'num when' }), note = el('span', { class: 'when' });
  const pin = iconButton(ICONS.panel, 'Pin to the bottom', () => { ui.pinned = !ui.pinned; saveUi(); place(); });
  bar = el('div', { class: 'p-strip p-replay' }, el('b', {}, 'Replay'), from, when, play, next, update, speed, step, slider, time, note, el('span', { class: 'gap' }), pin, button('Exit replay', close));

  const place = () => {
    undock?.();
    undock = null;
    bar!.classList.toggle('floating', !ui.pinned);
    pin.setAttribute('aria-pressed', String(ui.pinned));
    if (ui.pinned) undock = context.dockStrip(bar!); else app.ws.root.append(bar!);
  };
  draw = () => {
    if (!bar) return;
    const s = replay.state, all = tapeOf(app.cell.chart).length;
    play.innerHTML = svg(s.playing ? ICONS.pause : ICONS.play);
    play.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    play.title = s.playing ? 'Pause' : 'Play';
    for (const c of [play, next, update]) c.disabled = !s.active;
    update.hidden = ui.step === 'bar';
    slider.disabled = all < 2;
    slider.max = String(s.active ? all - 1 : all);
    if (held === 'no') slider.value = String(shownOf(app.cell.chart));
    slider.style.setProperty('--at', `${(100 * (Number(slider.value) - 1)) / Math.max(1, Number(slider.max) - 1)}%`);
    slider.setAttribute('aria-valuetext', s.cursorTime ? zoned(s.cursorTime) : 'Newest candle');
    time.textContent = s.active && s.cursorTime ? zoned(s.cursorTime) : '';
    note.textContent = picking ? 'Click a candle to start there' : s.active ? `${s.remaining} left` : '';
  };
  // Drag the floating bar by its background.
  bar.onpointerdown = (e) => {
    if (ui.pinned || e.target !== bar) return;
    const box = bar!.getBoundingClientRect(), dx = e.clientX - box.x, dy = e.clientY - box.y;
    bar!.setPointerCapture(e.pointerId);
    bar!.onpointermove = (m) => Object.assign(bar!.style, { left: `${m.clientX - dx}px`, top: `${m.clientY - dy}px`, bottom: 'auto', transform: 'none' });
    bar!.onpointerup = () => { bar!.onpointermove = null; };
  };
  place();
  draw();
}

registerIcon('pulse-replay', svg(ICONS.replay));
registerWidgetAction({ id: 'pulse.replay', target: 'topbar', align: 'left', order: 10, icon: 'pulse-replay', label: 'Replay', active: () => !!bar, run: () => { open(); app.ws.refreshActions(); } });

registerWidgetAttachment({
  id: 'pulse.replay',
  mount(ctx) {
    context = ctx;
    const root = ctx.host;
    const chosen = (e: Event) => {
      if (!picking || !(e.target as HTMLElement).closest?.('canvas, .vela-cell, [class*="vela-chart"]') || bar?.contains(e.target as Node)) return;
      const cell = app.ws.cells().find((c) => c.host.contains(e.target as Node));
      if (!cell) return;
      const time = cell.lastCrossTime;
      e.stopPropagation();
      e.preventDefault();
      if (e.type !== 'pointerdown') return;
      app.ws.setActiveCell(cell.id);
      if (time) void startAt(time);
    };
    for (const type of ['pointerdown', 'mousedown', 'click']) root.addEventListener(type, chosen, true);
    // The workspace object exists only after its attachments are mounted.
    setTimeout(() => {
      const { replay } = app.ws;
      // A new candle moves the chart by one place. It glides there, at the pace of the replay.
      const shown = new WeakMap<object, number>();
      const follow = (glide: boolean) => {
        for (const { chart } of app.ws.cells()) {
          const now = shownOf(chart), by = now - (shown.get(chart) ?? now);
          shown.set(chart, now);
          if (glide && by > 0 && by < 20) moved(chart, by, Math.max(40, Math.min(120, 0.35 * (replay.state.playing ? Number(ui.speed) : 300))));
        }
      };
      replay.on('replay:start', () => follow(false));
      for (const event of ['replay:step', 'replay:tick'] as const) replay.on(event as 'replay:step', () => follow(true));
      for (const event of ['replay:start', 'replay:step', 'replay:tick', 'replay:play', 'replay:pause'] as const) replay.on(event as 'replay:step', () => draw());
      replay.on('replay:end', ({ reason }) => { if (reason !== 'stopped' && bar) app.toast('The replay reached the newest candle.'); draw(); });
      app.ws.keymap.register({ id: 'pulse.replay.step', keys: 'shift+ArrowRight', label: 'Replay: next candle', when: () => app.ws.replay.state.active, run: () => { app.ws.replay.step(); } });
      app.ws.keymap.register({ id: 'pulse.replay.play', keys: 'shift+ArrowDown', label: 'Replay: play or pause', when: () => app.ws.replay.state.active, run: () => { const s = app.ws.replay.state; if (s.playing) app.ws.replay.pause(); else app.ws.replay.play(Number(ui.speed)); draw(); } });
    });
    return () => { for (const type of ['pointerdown', 'mousedown', 'click']) root.removeEventListener(type, chosen, true); };
  },
});

registerRendererLayer({
  id: 'pulse.pick', placement: 'top', repaintOnCursor: true,
  create: () => {
    let canvas: HTMLCanvasElement;
    return {
      mount(c) { canvas = c; },
      hasContent: () => picking,
      render(args) {
        const { coords, bounds, cursor, bars } = args;
        canvas.getContext('2d')!.save();
        const ctx = begin(canvas, args, bounds);
        if (cursor && bars.length) {
          const i = Math.max(0, Math.min(bars.length - 1, Math.round(coords.xToLogical(cursor.x)))), x = coords.logicalToX(i), edge = x + coords.pxPerBar() / 2;
          ctx.fillStyle = alpha(app.theme.ground, 0.55);
          ctx.fillRect(edge, bounds.top, coords.width - edge, bounds.height);
          ctx.strokeStyle = app.theme.accent;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(edge, bounds.top);
          ctx.lineTo(edge, bounds.top + bounds.height);
          ctx.stroke();
          ctx.font = '600 12px system-ui, sans-serif';
          const text = 'Start here', w = ctx.measureText(text).width + 14;
          ctx.fillStyle = mix(app.theme.ground, app.theme.text, 0.14);
          ctx.beginPath();
          ctx.roundRect(edge + 6, bounds.top + 40, w, 22, 5);
          ctx.fill();
          ctx.fillStyle = app.theme.text;
          ctx.textBaseline = 'middle';
          ctx.fillText(text, edge + 13, bounds.top + 51.5);
        }
        ctx.restore();
      },
    };
  },
});
