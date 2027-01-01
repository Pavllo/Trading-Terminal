// The broker's own weekly and monthly open, as an indicator that can be switched on per chart.
import { registerNativeIndicator, type InputValue, type NativeIndicator, type NativeIndicatorContext } from '@luxalgo/vela/plugin';
import { toMt5 } from '../shared/frames.ts';
import type { Bar, Timeframe } from '../shared/protocol.ts';
import { app, plain } from './app.ts';
import { legible } from './theme.ts';

const LEVELS = [['D1', 'Daily open', 'day', '#8d99a6', false], ['W1', 'Weekly open', 'week', '#5aa9e6', true], ['MN1', 'Monthly open', 'month', '#e6a15a', true]] as const;

class PeriodOpens implements NativeIndicator {
  private ctx!: NativeIndicatorContext;
  private inputs: Record<string, InputValue> = {};
  private stops: (() => void)[] = [];
  private newest = new Map<string, Bar>();
  /** Older periods, for a replay. */
  private past = new Map<string, Bar[]>();

  start(ctx: NativeIndicatorContext, inputs: Record<string, InputValue>): void {
    this.ctx = ctx;
    this.inputs = inputs;
    this.follow();
  }
  private follow(): void {
    this.suspend();
    this.newest.clear();
    this.past.clear();
    const name = app.market.find(plain(this.ctx.symbol))?.info.name;
    if (name) for (const [tf, , key] of LEVELS) if (this.inputs[key]) this.stops.push(app.market.follow(name, tf, (bars) => { this.newest.set(tf, bars.at(-1)!); this.draw(); }, 5000));
    this.draw();
  }
  private draw(): void {
    const bars = this.ctx.bars(), last = bars.at(-1);
    // While history is replayed, the period that the replayed candle belongs to counts.
    const past = !!app.ws?.replay?.state.active, own = toMt5(this.ctx.timeframe), at = past && last && own ? app.market.toBroker(last.time, own) : 0;
    const lines = !last ? [] : LEVELS.flatMap(([tf, name, key, fallback]) => {
      const bar = past ? this.before(tf, at) : this.newest.get(tf);
      if (!bar || !this.inputs[key]) return [];
      const color = legible(String(this.inputs[`${key}Color`] ?? fallback).slice(0, 7), app.theme.ground);
      return [{ id: key, paneId: '', price: bar[1], title: name, color, lineStyle: 'dashed' as const, width: 1 }];
    });
    this.ctx.emit({ priceLines: lines });
  }
  private before(tf: Timeframe, at: number): Bar | undefined {
    const known = this.past.get(tf);
    if (!known) {
      const list: Bar[] = [], { past } = this;
      past.set(tf, list);
      void app.market.candles(this.ctx.symbol, tf, { limit: 1000 }).then((bars) => { list.push(...bars); if (past.get(tf) === list) this.draw(); }, () => past.delete(tf));
    }
    return known?.findLast((b) => b[0] <= at);
  }
  onBars(): void { this.draw(); }
  onViewport(): void {}
  setInputs(inputs: Record<string, InputValue>): void { this.inputs = inputs; this.follow(); }
  suspend(): void { this.stops.forEach((f) => f()); this.stops = []; }
  resume(): void { this.follow(); }
  stop(): void { this.suspend(); }
}

registerNativeIndicator({
  type: 'pulse.opens', title: 'Daily, Weekly and Monthly Open', shortTitle: 'Period opens', paneHint: 'price', overlay: true,
  inputsSchema: () => LEVELS.flatMap(([, title, key, color, on]) => [
    { key, title, type: 'bool' as const, defval: on, inline: key }, { key: `${key}Color`, title: '', type: 'color' as const, defval: color, inline: key },
  ]),
  defaultInputs: () => Object.fromEntries(LEVELS.flatMap(([, , key, color, on]) => [[key, on], [`${key}Color`, color]])),
  create: () => new PeriodOpens(),
});
