// What the parts of the app share: the price source, the chart workspace and the theme.
import type { ChartCell, VelaWorkspace } from '@luxalgo/vela/workspace';
import type { MarketSource } from './market.ts';
import { BUILT_IN, type Theme } from './theme.ts';

type Events = {
  theme: Theme;
  /** The active chart, its symbol or its timeframe changed. */
  market: void;
  watchlist: void;
  alerts: void;
  trades: void;
  accounts: void;
  /** A new quote of this symbol. */
  prices: string;
};

class App {
  /** Both are set before any panel or layer is created. */
  market!: MarketSource;
  ws!: VelaWorkspace;
  theme: Theme = BUILT_IN[0]!;
  private readonly listeners = new Map<string, Set<(value: never) => void>>();

  on<K extends keyof Events>(event: K, f: (value: Events[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(f);
    return () => set.delete(f);
  }
  emit<K extends keyof Events>(event: K, value: Events[K]): void {
    this.listeners.get(event)?.forEach((f) => f(value as never));
  }
  get cell(): ChartCell { return this.ws.active; }
  /** The active chart's instrument id, without the "mt5:" in front. Empty while the workspace is being built. */
  get symbol(): string { return this.ws ? plain(this.cell.symbol ?? '') : ''; }
  show(id: string): void { this.cell.setSymbol(id); }
  toast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void { this.ws?.toast(message, kind); }
}
export const plain = (ticker: string) => ticker.replace(/^(mt5|demo):/i, '');
export const app = new App();
