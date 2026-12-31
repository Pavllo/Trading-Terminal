// The Lightweight Charts wrapper: series, labels, scrolling and overlays.
import {
  CandlestickSeries, HistogramSeries, LineSeries, TickMarkType, createChartEx, defaultHorzScaleBehavior,
  type IChartApiBase, type IHorzScaleBehavior, type ISeriesApi, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { indexAt, indexToTime, timeToIndex, updateEma } from '../shared/bars.ts';
import { isDateBased, type Bar, type Timeframe } from '../shared/protocol.ts';
import { brokerToDisplay, type BrokerRule } from '../shared/time.ts';
import { DrawingLayer } from './drawings.ts';
import { LevelsLayer, SkyLayer } from './layers.ts';
import { alpha, type Paint } from './theme.ts';

const MARGIN = 6;
/** Candles sit closer together in small charts, so that enough of them fit. */
const spacingFor = (width: number) => Math.max(4, Math.min(8, width / 75));
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const DAYS = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ');
const two = (n: number) => String(n).padStart(2, '0');

/** How broker timestamps become labels. The candles themselves never change. */
export interface LabelClock { rule: BrokerRule; zone: string }

export interface ChartHooks {
  needOlder(): void;
  /** The candle under the crosshair, or null, and where the pointer is. */
  hover(index: number | null, at: { x: number; y: number; price: number } | null): void;
  atLatest(yes: boolean): void;
  /** A person panned or zoomed this chart. */
  moved(): void;
}
/** What part of a chart is on screen, in terms another chart can follow. */
export interface Window { latest: boolean; to: number; span: number; tf: Timeframe }

type Weighted = { timeWeight: number; originalTime: unknown };

export class PriceChart {
  readonly drawings: DrawingLayer;
  readonly levels = new LevelsLayer();
  private readonly sky = new SkyLayer();
  private paint: Paint;
  /** Right edge another chart asked for, kept until enough history is loaded to reach it. */
  private wanted: Window | null = null;
  private width = 0;
  private priceLineOn = true;
  /** The person chose a zoom level, which then stays for other pairs and timeframes. */
  private zoomed = false;
  private readonly chart: IChartApiBase<Time>;
  private readonly candles: ISeriesApi<'Candlestick', Time>;
  private readonly volume: ISeriesApi<'Histogram', Time>;
  private readonly emaLine: ISeriesApi<'Line', Time>;
  private bars: readonly Bar[] = [];
  private shown = 0;
  private tf: Timeframe = 'M15';
  private ema: number[] = [];
  private emaPeriod = 0;
  private showVolume = false;
  private clock: LabelClock = { rule: { kind: 'ny' }, zone: 'Europe/Zagreb' };
  /** Only a person's own pan or zoom may fetch history. Auto-fit must not. */
  private userMoved = false;
  private readonly hooks: ChartHooks;

  constructor(element: HTMLElement, paint: Paint, hooks: ChartHooks) {
    this.hooks = hooks;
    this.paint = paint;
    const display = (t: number) => this.display(t);

    // The stock scale puts day and month marks at UTC boundaries. This one uses the display timezone.
    const Stock = defaultHorzScaleBehavior();
    class DisplayTimeScale extends Stock {
      override fillWeightsForPoints(points: readonly Weighted[], start: number): void {
        for (let i = start; i < points.length; i++) {
          const now = display(points[i]!.originalTime as number);
          const before = i > 0 ? display(points[i - 1]!.originalTime as number) : now - 60;
          points[i]!.timeWeight = tickWeight(now, before);
        }
      }
    }

    this.chart = createChartEx<Time, IHorzScaleBehavior<Time>>(element, new DisplayTimeScale() as unknown as IHorzScaleBehavior<Time>, {
      autoSize: true,
      layout: { fontSize: 12, fontFamily: 'system-ui, sans-serif' },
      crosshair: { mode: 0, vertLine: { width: 1, style: 3 }, horzLine: { width: 1, style: 3 } },
      rightPriceScale: { scaleMargins: { top: 0.12, bottom: 0.08 } },
      timeScale: {
        barSpacing: 8, rightOffset: MARGIN, minBarSpacing: 0.4,
        tickMarkFormatter: (t: Time, type: TickMarkType) => this.tickLabel(t as number, type),
      },
      localization: { timeFormatter: (t: Time) => this.crosshairLabel(t as number) },
    } as never);

    this.volume = this.chart.addSeries(HistogramSeries, {
      priceScaleId: '', visible: false, priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false,
    });
    this.volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    this.candles = this.chart.addSeries(CandlestickSeries, {
      priceLineStyle: 1,
    });
    this.emaLine = this.chart.addSeries(LineSeries, {
      visible: false, lineWidth: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
    });
    this.drawings = new DrawingLayer(element, paint);
    for (const layer of [this.sky, this.levels, this.drawings]) this.candles.attachPrimitive(layer as never);
    this.setPaint(paint);

    for (const type of ['wheel', 'pointerdown', 'touchstart'] as const) {
      element.addEventListener(type, () => { this.userMoved = true; this.wanted = null; }, { passive: true, capture: true });
    }
    element.addEventListener('wheel', () => { this.zoomed = true; }, { passive: true, capture: true });
    this.chart.subscribeCrosshairMove((p) => {
      const i = p.point && p.logical !== undefined ? Math.round(p.logical) : -1;
      const price = p.point ? this.candles.coordinateToPrice(p.point.y) : null;
      this.hooks.hover(i >= 0 && i < this.bars.length ? i : null, p.point && price !== null ? { ...p.point, price } : null);
    });
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => this.checkEdges());
    // The margin for level labels depends on the width, so a chart at its newest candle settles again.
    this.chart.timeScale().subscribeSizeChange((width) => {
      if (width !== this.width && (!this.width || this.window()?.latest)) this.latest();
      this.width = width;
    });
  }

  private checkEdges(): void {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range || !this.bars.length) return;
    this.hooks.atLatest(range.to >= this.bars.length - 1);
    if (this.userMoved && range.from < 40) this.hooks.needOlder();
    if (this.userMoved && !this.wanted) this.hooks.moved();
  }

  setPaint(paint: Paint): void {
    this.paint = paint;
    const { theme, line, muted, label } = paint;
    const cross = { color: muted, labelBackgroundColor: label };
    const grid = { color: theme.grid, visible: theme.gridOn };
    this.chart.applyOptions({
      layout: { background: { color: theme.ground }, textColor: muted },
      grid: { vertLines: grid, horzLines: grid }, crosshair: { vertLine: cross, horzLine: cross },
      rightPriceScale: { borderColor: line }, timeScale: { borderColor: line },
    } as never);
    this.candles.applyOptions({
      upColor: theme.up, downColor: theme.down, wickUpColor: theme.upWick, wickDownColor: theme.downWick,
      borderUpColor: theme.upWick, borderDownColor: theme.downWick, priceLineColor: muted,
    });
    this.emaLine.applyOptions({ color: paint.ema });
    if (this.showVolume && this.bars.length) this.volume.setData(this.bars.map(this.volumeBar));
    this.sky.setSky(theme.sky);
    this.levels.setPaint(paint);
    this.drawings.setPaint(paint);
  }
  /** One TradingView logo per page is enough. */
  showLogo(yes: boolean): void { this.chart.applyOptions({ layout: { attributionLogo: yes } }); }

  setBars(bars: readonly Bar[], tf: Timeframe, digits: number, change: 'load' | 'replace' | 'older' | 'update', n: number): void {
    const before = this.shown;
    this.bars = bars;
    this.shown = bars.length;
    if (change === 'load') {
      this.tf = tf;
      this.userMoved = false;
      this.candles.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: 10 ** -digits } });
      this.chart.applyOptions({ timeScale: { timeVisible: !isDateBased(tf) } } as never);
    }
    // Series.update only accepts the last bar or a newer one. Anything else repaints all bars.
    const incremental = change === 'update' && n >= before - 1 && bars.length >= before;
    if (incremental) {
      if (this.emaPeriod) updateEma(this.ema, bars, this.emaPeriod, n);
      for (let i = n; i < bars.length; i++) {
        this.candles.update(this.candle(bars[i]!));
        if (this.showVolume) this.volume.update(this.volumeBar(bars[i]!));
        if (this.emaPeriod) this.emaLine.update({ time: bars[i]![0] as UTCTimestamp, value: this.ema[i]! });
      }
    } else {
      this.paintAll();
    }
    this.sky.setBars(bars);
    this.levels.setBars(bars);
    this.drawings.setBars(bars, this.tf, digits);
    if (change === 'load') {
      this.candles.priceScale().applyOptions({ autoScale: true });
      this.latest();
    }
    if (this.wanted) this.follow(this.wanted);
    this.checkEdges();
  }

  private paintAll(): void {
    this.candles.setData(this.bars.map((b) => this.candle(b)));
    this.volume.setData(this.showVolume ? this.bars.map((b) => this.volumeBar(b)) : []);
    if (this.emaPeriod) updateEma(this.ema, this.bars, this.emaPeriod);
    this.emaLine.setData(this.emaPeriod ? this.bars.map((b, i) => ({ time: b[0] as UTCTimestamp, value: this.ema[i]! })) : []);
  }
  private candle = ([time, open, high, low, close]: Bar) => ({ time: time as UTCTimestamp, open, high, low, close });
  private volumeBar = ([time, open, , , close, value]: Bar) => ({ time: time as UTCTimestamp, value, color: alpha(close >= open ? this.paint.theme.up : this.paint.theme.down, 0.32) });

  setOverlays({ volume, emaPeriod }: { volume: boolean; emaPeriod: number }): void {
    this.showVolume = volume;
    this.emaPeriod = emaPeriod;
    this.volume.applyOptions({ visible: volume });
    this.emaLine.applyOptions({ visible: emaPeriod > 0 });
    this.candles.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: volume ? 0.2 : 0.08 } });
    if (this.bars.length) this.paintAll();
  }
  emaAt(index: number): number | null { return this.emaPeriod ? this.ema[index] ?? null : null; }

  setClock(clock: LabelClock): void {
    this.clock = clock;
    if (!this.bars.length) return;
    // Same candles, new labels. Clearing first makes the library recompute where day marks go.
    const range = this.chart.timeScale().getVisibleLogicalRange();
    for (const s of [this.candles, this.volume, this.emaLine]) s.setData([]);
    this.paintAll();
    if (range) this.chart.timeScale().setVisibleLogicalRange(range);
  }

  latest(): void {
    this.wanted = null;
    const ts = this.chart.timeScale(), width = ts.width();
    if (!width) return; // not laid out yet; the size change calls this again
    // The library applies a new spacing with the next frame, so reading it back here would give the old one.
    let step = ts.options().barSpacing;
    // After zooming far out on another chart, a fresh one would fill only part of the window.
    const tooWide = step * this.bars.length < width * 0.9 && this.bars.length > 200;
    if (tooWide || !this.zoomed) ts.applyOptions({ barSpacing: (step = spacingFor(width)) });
    ts.scrollToPosition(Math.max(MARGIN, this.levels.room(width, step) / step), false);
  }
  /** Moves the newest candle aside for level labels that were not there before. */
  makeRoom(): void { if (!this.userMoved && !this.wanted) this.latest(); }
  destroy(): void { this.chart.remove(); }

  /** The visible window, or null while there is nothing on screen. */
  window(): Window | null {
    const range = this.range();
    if (!range || !this.bars.length) return null;
    return { latest: range.to >= this.bars.length - 1, to: indexToTime(this.bars, this.tf, Math.floor(range.to)), span: range.to - range.from, tf: this.tf };
  }
  /** Shows the same moment as another chart. With the same timeframe also the same zoom. */
  follow(at: Window): void {
    if (!this.bars.length) return;
    if (at.latest) return this.latest();
    const ts = this.chart.timeScale();
    const index = timeToIndex(this.bars, this.tf, at.to);
    const to = Math.max(20, index); // show the oldest candles until older ones arrive
    this.wanted = index < 40 ? at : null;
    this.userMoved = false;
    if (at.tf === this.tf) ts.setVisibleLogicalRange({ from: to - at.span, to });
    else ts.scrollToPosition(to - this.bars.length + 1, false);
    if (this.wanted) this.hooks.needOlder();
  }
  /** Mirrors the crosshair of another chart. Returns the candle it lands on. */
  ghost(time: number | null, price: number | null): number | null {
    const i = time === null ? -1 : indexAt(this.bars, time);
    if (i < 0) {
      this.chart.clearCrosshairPosition();
      return null;
    }
    this.priceLine(price !== null);
    this.chart.setCrosshairPosition(price ?? this.bars[i]![4], this.bars[i]![0] as UTCTimestamp, this.candles);
    return i;
  }
  /** The pointer is over this chart again, so its own crosshair is complete. */
  ownCrosshair(): void { this.priceLine(true); }
  private priceLine(visible: boolean): void {
    if (visible === this.priceLineOn) return; // changing options repaints the whole chart
    this.priceLineOn = visible;
    this.chart.applyOptions({ crosshair: { horzLine: { visible, labelVisible: visible } } });
  }

  fit(): void {
    this.userMoved = false;
    this.wanted = null;
    this.candles.priceScale().applyOptions({ autoScale: true });
    this.chart.timeScale().fitContent();
  }
  /** Visible bar range, for tests. */
  range() { return this.chart.timeScale().getVisibleLogicalRange(); }

  // Labels
  private display(t: number): number {
    return isDateBased(this.tf) ? t : brokerToDisplay(this.clock.rule, this.clock.zone, t);
  }
  private tickLabel(t: number, type: TickMarkType): string {
    const d = new Date(this.display(t) * 1000);
    if (type === TickMarkType.Year) return String(d.getUTCFullYear());
    if (type === TickMarkType.Month) return MONTHS[d.getUTCMonth()]!;
    if (type === TickMarkType.DayOfMonth) return String(d.getUTCDate());
    return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
  }
  private crosshairLabel(t: number): string {
    const d = new Date(this.display(t) * 1000);
    const month = `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    if (this.tf === 'MN1') return month;
    const date = `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${month}`;
    if (this.tf === 'W1') return `Week of ${date}`;
    return this.tf === 'D1' ? date : `${date}  ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
  }
}

/** Matches the library's tick-mark weights: 70 year, 60 month, 50 day, then hours and minutes. */
function tickWeight(now: number, before: number): number {
  const a = new Date(now * 1000), b = new Date(before * 1000);
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return 70;
  if (a.getUTCMonth() !== b.getUTCMonth()) return 60;
  if (a.getUTCDate() !== b.getUTCDate()) return 50;
  for (const [seconds, weight] of [[43200, 33], [21600, 32], [10800, 31], [3600, 30], [1800, 22], [300, 21], [60, 20]] as const) {
    if (Math.floor(now / seconds) !== Math.floor(before / seconds)) return weight;
  }
  return 0;
}
