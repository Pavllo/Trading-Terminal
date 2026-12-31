// The Lightweight Charts wrapper: series, labels, scrolling and overlays.
import {
  CandlestickSeries, HistogramSeries, LineSeries, TickMarkType, createChartEx, defaultHorzScaleBehavior,
  type IChartApiBase, type IHorzScaleBehavior, type ISeriesApi, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { updateEma } from '../shared/bars.ts';
import { isDateBased, type Bar, type Timeframe } from '../shared/protocol.ts';
import { brokerToDisplay, type BrokerRule } from '../shared/time.ts';
import { DrawingLayer } from './drawings.ts';

export const THEME = {
  ground: '#11161a', grid: '#1b2227', line: '#2a3339', text: '#9aa5a8', bright: '#ece7da',
  up: '#4db6a0', down: '#e2705f', ema: '#7cc0e8',
};
const VOLUME_UP = 'rgba(77, 182, 160, 0.32)', VOLUME_DOWN = 'rgba(226, 112, 95, 0.32)';
const SPACING = 8, MARGIN = 6;
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const DAYS = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ');
const two = (n: number) => String(n).padStart(2, '0');

/** How broker timestamps become labels. The candles themselves never change. */
export interface LabelClock { rule: BrokerRule; zone: string }

export interface ChartHooks {
  needOlder(): void;
  /** Index of the candle under the crosshair, or null. */
  hover(index: number | null): void;
  atLatest(yes: boolean): void;
}

type Weighted = { timeWeight: number; originalTime: unknown };

export class PriceChart {
  readonly drawings: DrawingLayer;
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

  constructor(element: HTMLElement, hooks: ChartHooks) {
    this.hooks = hooks;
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
      layout: { background: { color: THEME.ground }, textColor: THEME.text, fontSize: 12, fontFamily: 'system-ui, sans-serif', attributionLogo: true },
      grid: { vertLines: { color: THEME.grid }, horzLines: { color: THEME.grid } },
      crosshair: {
        mode: 0,
        vertLine: { color: '#5d6a6f', width: 1, style: 3, labelBackgroundColor: '#33404a' },
        horzLine: { color: '#5d6a6f', width: 1, style: 3, labelBackgroundColor: '#33404a' },
      },
      rightPriceScale: { borderColor: THEME.line, scaleMargins: { top: 0.12, bottom: 0.08 } },
      timeScale: {
        borderColor: THEME.line, barSpacing: SPACING, rightOffset: MARGIN, minBarSpacing: 0.4,
        tickMarkFormatter: (t: Time, type: TickMarkType) => this.tickLabel(t as number, type),
      },
      localization: { timeFormatter: (t: Time) => this.crosshairLabel(t as number) },
    } as never);

    this.volume = this.chart.addSeries(HistogramSeries, {
      priceScaleId: '', visible: false, priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false,
    });
    this.volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    this.candles = this.chart.addSeries(CandlestickSeries, {
      upColor: THEME.up, downColor: THEME.down, wickUpColor: THEME.up, wickDownColor: THEME.down, borderVisible: false,
      priceLineColor: '#7c888c', priceLineStyle: 1,
    });
    this.emaLine = this.chart.addSeries(LineSeries, {
      visible: false, color: THEME.ema, lineWidth: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
    });
    this.drawings = new DrawingLayer(element);
    this.candles.attachPrimitive(this.drawings as never);

    for (const type of ['wheel', 'pointerdown', 'touchstart'] as const) {
      element.addEventListener(type, () => { this.userMoved = true; }, { passive: true, capture: true });
    }
    this.chart.subscribeCrosshairMove((p) => {
      const i = p.point && p.logical !== undefined ? Math.round(p.logical) : -1;
      this.hooks.hover(i >= 0 && i < this.bars.length ? i : null);
    });
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => this.checkEdges());
  }

  private checkEdges(): void {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range || !this.bars.length) return;
    this.hooks.atLatest(range.to >= this.bars.length - 1);
    if (this.userMoved && range.from < 40) this.hooks.needOlder();
  }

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
    this.drawings.setBars(bars, this.tf, digits);
    if (change === 'load') {
      this.candles.priceScale().applyOptions({ autoScale: true });
      this.latest();
    }
    this.checkEdges();
  }

  private paintAll(): void {
    this.candles.setData(this.bars.map((b) => this.candle(b)));
    this.volume.setData(this.showVolume ? this.bars.map((b) => this.volumeBar(b)) : []);
    if (this.emaPeriod) updateEma(this.ema, this.bars, this.emaPeriod);
    this.emaLine.setData(this.emaPeriod ? this.bars.map((b, i) => ({ time: b[0] as UTCTimestamp, value: this.ema[i]! })) : []);
  }
  private candle = ([time, open, high, low, close]: Bar) => ({ time: time as UTCTimestamp, open, high, low, close });
  private volumeBar = ([time, open, , , close, value]: Bar) => ({ time: time as UTCTimestamp, value, color: close >= open ? VOLUME_UP : VOLUME_DOWN });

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
    const ts = this.chart.timeScale();
    // After zooming far out on another chart, a fresh one would fill only part of the window.
    const tooWide = ts.options().barSpacing * this.bars.length < ts.width() * 0.9 && this.bars.length > 200;
    ts.applyOptions({ rightOffset: MARGIN, ...(tooWide && { barSpacing: SPACING }) });
    ts.scrollToPosition(MARGIN, false);
  }
  fit(): void {
    this.userMoved = false;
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
