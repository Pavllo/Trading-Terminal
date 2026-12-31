// One chart in the window: its own symbol, timeframe, candles, legend and messages.
import { LADDER, PINE_SECONDS, buildLevels, zigzag, type LazyOptions } from '../shared/lazy.ts';
import type { Market } from '../shared/markets.ts';
import type { Bar, BarsReply, Source, Status, SymbolInfo, Tick, Timeframe } from '../shared/protocol.ts';
import { brokerToUtc } from '../shared/time.ts';
import type { Request } from './api.ts';
import { PriceChart, type LabelClock } from './chart.ts';
import { el } from './dom.ts';
import type { Drawing, Tool } from './drawings.ts';
import { ChartFeed } from './feed.ts';
import type { Ladders } from './ladder.ts';
import { loadDrawings, type ChartConfig } from './store.ts';
import type { Paint } from './theme.ts';

export interface PaneEvents {
  activate(pane: Pane): void;
  /** `fresh` when the quote differs from the one before it. */
  tick(pane: Pane, tick: Tick, fresh: boolean): void;
  status(status: Status | null): void;
  /** The candles, or what the pane says about them, changed. */
  changed(pane: Pane): void;
  crosshair(pane: Pane, time: number | null, price: number): void;
  moved(pane: Pane): void;
  drawings(pane: Pane, list: Drawing[], done: boolean): void;
  tool(tool: Tool): void;
  details(pane: Pane): void;
}

export class Pane {
  readonly element: HTMLElement;
  readonly chart: PriceChart;
  readonly feed: ChartFeed;
  config: ChartConfig;
  open: { market: Market; symbol: SymbolInfo; source: Source } | null = null;
  tick: Tick | null = null;
  /** Seconds between the last quote and the broker clock, and when we measured that. */
  quoteAge: { seconds: number; at: number } | null = null;
  bars: readonly Bar[] = [];
  digits = 5;
  problem: string | null = null;
  /** One entry per update: did it bring a new tick? */
  readonly beats: boolean[] = [];

  private hovered: number | null = null;
  private clock: LabelClock | null = null;
  private brokerNow: { seconds: number; at: number } | null = null;
  private frame = 0;
  private levelCount = 0;
  private readonly ladders: Ladders;
  private readonly lazy: () => LazyOptions;
  private readonly name = el('b');
  private readonly frameLabel = el('span', { class: 'tf' });
  private readonly symbolLabel = el('span', { class: 'symbol' });
  private readonly legend: HTMLElement;
  private readonly ohlc = el('div', { class: 'ohlc num' });
  private readonly notice = el('p', { class: 'notice', role: 'status', hidden: true });
  private readonly toLatest: HTMLElement;
  private readonly selection: HTMLElement;
  private readonly selectionText = el('span');
  private readonly tip = el('div', { class: 'tip', role: 'tooltip', hidden: true });

  constructor(config: ChartConfig, deps: { request: Request; paint: Paint; ladders: Ladders; lazy: () => LazyOptions; hidden: () => boolean }, events: PaneEvents) {
    this.config = config;
    this.ladders = deps.ladders;
    this.lazy = deps.lazy;
    const surface = el('div', { class: 'surface' });
    this.legend = el('div', { class: 'legend', hidden: true },
      el('button', { title: 'Chart details', onclick: () => events.details(this) }, this.name, ' ', this.frameLabel, ' ', this.symbolLabel), this.ohlc);
    this.toLatest = el('button', { class: 'latest', hidden: true, onclick: () => { this.chart.latest(); events.moved(this); } });
    this.toLatest.innerHTML = '<svg><use href="#i-latest"/></svg><span>Go to latest</span>';
    this.selection = el('div', { class: 'selection', hidden: true }, this.selectionText, el('button', { onclick: () => this.chart.drawings.deleteSelected() }, 'Delete'));
    this.element = el('section', { class: 'pane' }, surface, this.legend, this.notice, this.toLatest, this.selection, this.tip);
    // Before the chart sees the event, so that a click both activates the pane and does its work.
    for (const type of ['pointerdown', 'wheel', 'focusin'] as const) this.element.addEventListener(type, () => events.activate(this), { capture: true, passive: true });

    this.chart = new PriceChart(surface, deps.paint, {
      needOlder: () => void this.feed.loadOlder(),
      hover: (i, at) => {
        this.hovered = i;
        this.renderLegend();
        const label = at && this.chart.levels.tipAt(at.x, at.y);
        this.tip.hidden = !label;
        if (label) {
          this.tip.textContent = label.tip;
          this.tip.style.top = `${label.y + 14}px`;
        }
        if (at) this.chart.ownCrosshair();
        events.crosshair(this, i === null ? null : this.bars[i]![0], at?.price ?? 0);
      },
      atLatest: (yes) => { this.toLatest.hidden = yes || !this.bars.length; },
      moved: () => events.moved(this),
    });
    this.feed = new ChartFeed(deps.request, {
      bars: (bars, change, n, digits) => {
        this.bars = bars;
        this.digits = digits;
        if (change === 'older' && this.hovered !== null) this.hovered += n;
        if (this.hovered !== null && this.hovered >= bars.length) this.hovered = null;
        if (change === 'load') this.drawLevels(); // so that the chart leaves room for the labels
        this.chart.setBars(bars, this.config.tf, digits, change, n);
        if (change !== 'update') {
          const missing = this.chart.drawings.barsMissing();
          if (missing) void this.feed.loadOlder(Math.min(5000, missing + 50));
        }
        this.renderLegend();
        this.refreshLevels();
        events.changed(this);
      },
      reply: (reply: BarsReply) => {
        if (reply.status.serverTime) this.brokerNow = { seconds: reply.status.serverTime, at: Date.now() };
        const fresh = !!reply.tick && !!this.tick && (reply.tick.timeMsc !== this.tick.timeMsc || reply.tick.bid !== this.tick.bid || reply.tick.ask !== this.tick.ask);
        this.beats.push(fresh);
        if (this.beats.length > 60) this.beats.shift();
        if (reply.tick) {
          this.tick = reply.tick;
          const { serverTime } = reply.status;
          this.quoteAge = reply.tick.timeMsc && serverTime ? { seconds: Math.max(0, serverTime - reply.tick.timeMsc / 1000), at: Date.now() } : null;
          events.tick(this, reply.tick, fresh);
        }
        const { show } = this.config;
        this.chart.drawings.setOpens(show.weeklyOpen ? reply.opens.W1 ?? null : null, show.monthlyOpen ? reply.opens.MN1 ?? null : null);
      },
      status: events.status,
      problem: (message) => {
        this.problem = message;
        this.renderNotice();
        events.changed(this);
      },
    }, deps.hidden);

    const layer = this.chart.drawings;
    layer.onChange = (list, done) => events.drawings(this, list, done);
    layer.onTool = events.tool;
    layer.onSelect = (d) => {
      this.selection.hidden = !d;
      if (d) this.selectionText.textContent = d.type === 'level' ? `Level ${d.price.toFixed(this.digits)}` : `Trendline ${d.a.price.toFixed(this.digits)} to ${d.b.price.toFixed(this.digits)}`;
    };
    this.applyIndicators();
  }

  /** Shows the configured timeframe of this symbol. */
  show(market: Market, symbol: SymbolInfo, source: Source, quote: Tick | null): void {
    this.open = { market, symbol, source };
    if (this.tick?.symbol !== symbol.name) {
      this.tick = quote;
      this.quoteAge = null;
      this.beats.length = 0;
    }
    this.hovered = null;
    this.chart.drawings.setOpens(null, null);
    this.chart.drawings.setDrawings(loadDrawings(source, symbol.name));
    this.levelCount = 0;
    this.chart.levels.set([], [], this.look());
    this.feed.open({ source, symbol: symbol.name, tf: this.config.tf });
    this.renderLegend();
  }
  /** Back to an empty chart, for example when the broker changes. */
  clear(): void {
    this.feed.stop();
    this.open = null;
    this.tick = null;
    this.quoteAge = null;
    this.bars = [];
    this.beats.length = 0;
    this.problem = null;
    this.legend.hidden = true;
    this.renderNotice();
  }
  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.feed.stop();
    this.chart.destroy();
    this.element.remove();
  }

  /** A message instead of candles. */
  say(message: string): void {
    this.problem = message;
    this.renderNotice();
  }

  setClock(clock: LabelClock): void {
    this.clock = clock;
    this.chart.setClock(clock);
  }
  setActive(yes: boolean): void {
    this.element.classList.toggle('active', yes);
    this.renderNotice();
  }
  applyIndicators(): void {
    const { show } = this.config;
    this.chart.setOverlays({ volume: show.volume, emaPeriod: show.ema ? show.emaPeriod : 0 });
    this.feed.wantOpens = show.weeklyOpen || show.monthlyOpen;
    this.feed.wake();
    this.renderLegend();
    this.refreshLevels();
  }
  /** Follows the crosshair of another chart. */
  ghost(time: number | null, price: number | null): void {
    this.hovered = this.chart.ghost(time, price);
    this.renderLegend();
  }

  // Lazy Levels
  /** Timeframes this chart reads levels from. */
  ladderNeeds(): Timeframe[] {
    if (!this.open || !this.config.show.levels) return [];
    const { ladder, hideLower } = this.lazy();
    return LADDER.filter((tf, i) => ladder[i]!.on && (!hideLower || PINE_SECONDS[tf] >= PINE_SECONDS[this.config.tf]));
  }
  /** Redraws the levels with the next frame. */
  refreshLevels(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.drawLevels();
    });
  }
  private look() {
    const o = this.lazy();
    return { line: o.zzLine, labels: o.zzLabels, color: o.zzColor, offset: o.labelOffset, size: o.labelSize };
  }
  private drawLevels(): void {
    const price = this.bars.at(-1)?.[4];
    if (!this.open || price === undefined) {
      this.levelCount = 0;
      return this.chart.levels.set([], [], this.look());
    }
    const o = this.lazy();
    const now = this.brokerNow ? this.brokerNow.seconds + (Date.now() - this.brokerNow.at) / 1000 : this.bars.at(-1)![0];
    const needs = this.ladderNeeds();
    const rungs = LADDER.map((tf) => (needs.includes(tf) ? this.ladders.rung(this.open!.source, this.open!.symbol.name, tf, price, now, o) : null));
    const { clock } = this;
    const hadRoom = this.levelCount > 0;
    const levels = buildLevels(rungs, price, this.digits, o, clock ? (t) => brokerToUtc(clock.rule, t) : undefined);
    this.levelCount = levels.length;
    this.chart.levels.set(levels, this.config.show.zigzag ? zigzag(this.bars, this.config.tf, now, o) : [], this.look());
    // The first labels need space beside the newest candle, unless the person has moved the chart.
    if (!hadRoom && levels.length) this.chart.makeRoom();
  }

  // Messages
  private renderNotice(): void {
    const empty = !this.bars.length;
    // One chart is enough to say that MT5 stopped answering.
    const say = this.problem && (empty || this.element.classList.contains('active'));
    this.notice.hidden = !say;
    if (say) this.notice.textContent = this.problem + (empty ? '' : ' Showing the last candles received.');
  }
  private renderLegend(): void {
    const { open } = this;
    this.legend.hidden = !open;
    if (!open) return;
    this.name.textContent = open.market.label;
    this.frameLabel.textContent = this.config.tf;
    this.symbolLabel.textContent = open.symbol.name;
    const i = this.hovered ?? this.bars.length - 1;
    const bar = this.bars[i];
    if (!bar) return this.ohlc.replaceChildren();
    const [, o, h, l, c, v] = bar;
    const { digits } = this;
    const item = (label: string, value: string, cls = c >= o ? '' : 'down') => el('span', { class: cls }, `${label} `, el('b', {}, value));
    const ema = this.chart.emaAt(i);
    this.ohlc.replaceChildren(
      item('O', o.toFixed(digits)), item('H', h.toFixed(digits)), item('L', l.toFixed(digits)), item('C', c.toFixed(digits)),
      item('Ticks', v.toLocaleString('en-US'), 'vol'),
      ...(ema === null ? [] : [item(`EMA ${this.config.show.emaPeriod}`, ema.toFixed(digits), 'ema')]),
    );
  }
}
