// Results of a strategy script, in the same shape as the journal.
import type { StrategyState, StrategyTrade } from '@luxalgo/vela';
import { toMt5 } from '../shared/frames.ts';
import { money, summarize } from '../shared/paper.ts';
import { app } from './app.ts';
import { curve } from './curve.ts';
import { button, el, fixed, openDialog, saveFile, tone } from './dom.ts';
import { jump, when } from './jump.ts';

export interface Report { title: string; symbol: string; timeframe: string; state: StrategyState; trades: readonly StrategyTrade[] }
const closedOf = (r: Report) => r.trades.filter((t) => !t.open && t.exit);
const digits = (symbol: string) => app.market.find(symbol)?.info.digits ?? 5;
export const currencyOf = (symbol: string) => app.market.find(symbol)?.info.profit || 'USD';

export function strategyReport(r: Report, full: boolean): HTMLElement {
  const { state, symbol } = r, currency = currencyOf(symbol), closed = closedOf(r), s = summarize(closed.map((t) => ({ closed: t.exit!.time, profit: t.pnl ?? 0 })), state.initialCapital), share = (n: number) => (state.initialCapital ? ` (${n < 0 ? '−' : ''}${fixed(Math.abs(n / state.initialCapital) * 100, 2)}%)` : '');
  const fact = (n: string, v: string, cls = '') => el('div', {}, el('span', {}, n), el('b', { class: `num ${cls}` }, v)), cash = (n: number) => money(n, '').trim();
  const wins = closed.filter((t) => (t.pnl ?? 0) > 0), losses = closed.filter((t) => (t.pnl ?? 0) < 0), mean = (l: typeof closed) => (l.length ? l.reduce((a, t) => a + (t.pnl ?? 0), 0) / l.length : 0), side = (d: 'long' | 'short') => { const l = closed.filter((t) => t.side === d); return `${l.length}, ${cash(l.reduce((a, t) => a + (t.pnl ?? 0), 0))}`; };
  const facts = [
    fact('Trades', String(closed.length)), fact('Win rate', closed.length ? `${fixed(s.winRate, 1)}%` : '–'), fact('Profit factor', s.factor === null ? '–' : fixed(s.factor, 2)), fact('Drawdown', `${fixed(state.maxDrawdown, 2)}${share(state.maxDrawdown)}`),
    fact('Average trade', closed.length ? cash(s.average) : '–', tone(s.average)), fact('Open result', cash(state.openPnl), tone(state.openPnl)),
    ...(full ? [fact('Average win', wins.length ? cash(mean(wins)) : '–', 'up'), fact('Average loss', losses.length ? cash(mean(losses)) : '–', 'down'), fact('Best trade', closed.length ? cash(s.bestTrade) : '–', tone(s.bestTrade)), fact('Worst trade', closed.length ? cash(s.worstTrade) : '–', tone(s.worstTrade)), fact('Long trades', side('long')), fact('Short trades', side('short'))] : []),
    ...(state.sharpe ? [fact('Sharpe ratio', fixed(state.sharpe, 2))] : []), ...(state.sortino ? [fact('Sortino ratio', fixed(state.sortino, 2))] : []),
    ...(state.buyHoldPnl !== undefined ? [fact('Buy and hold', cash(state.buyHoldPnl), tone(state.buyHoldPnl))] : []), ...(full && state.outperformance !== undefined ? [fact('Better than holding by', cash(state.outperformance), tone(state.outperformance))] : []),
    ...(full && state.cagr !== undefined ? [fact('Growth per year', `${fixed(state.cagr * (Math.abs(state.cagr) < 1 ? 100 : 1), 1)}%`)] : []), ...(full ? [fact('Starting capital', fixed(state.initialCapital, 0))] : []),
  ];
  let sum = 0;
  const rows = closed.map((t, i) => { sum += t.pnl ?? 0; return { t, i: i + 1, sum }; }).reverse(), d = digits(symbol);
  return el('div', { class: 'p-report' }, el('div', { class: 'net' }, el('span', {}, 'Net profit'), el('b', { class: `num ${tone(state.netPnl)}` }, `${money(state.netPnl, currency)}${share(state.netPnl)}`)), curve(s, currency), el('div', { class: `facts ${full ? 'three' : 'two'}` }, ...facts),
    closed.length ? el('div', { class: `table ${full ? 'long' : ''}` }, el('table', {}, el('thead', {}, el('tr', {}, ...(full ? ['#', 'Side', 'Size', 'Entered', 'Price', 'Signal', 'Left', 'Price', 'Signal', 'Result', 'Sum'] : ['#', 'Side', 'Left', 'Result']).map((h) => el('th', {}, h)))),
      el('tbody', {}, ...rows.slice(0, full ? 1000 : 50).map(({ t, i, sum: total }) => el('tr', { title: 'Show on the chart', onclick: () => void jump(symbol, t.entry.time, t.exit!.time) }, ...(full
        ? [String(i), t.side === 'long' ? 'Long' : 'Short', fixed(t.qty, t.qty % 1 ? 2 : 0), when(t.entry.time, true), fixed(t.entry.price, d), t.entry.id, when(t.exit!.time, true), fixed(t.exit!.price, d), t.exit!.comment || t.exit!.id, el('span', { class: tone(t.pnl ?? 0) }, cash(t.pnl ?? 0)), cash(total)]
        : [String(i), t.side === 'long' ? 'Long' : 'Short', when(t.exit!.time), el('span', { class: tone(t.pnl ?? 0) }, cash(t.pnl ?? 0))]).map((c) => el('td', { class: 'num' }, c))))))) : el('p', { class: 'empty' }, 'The strategy has not closed a trade on the loaded candles.'));
}
export function openReport(r: Report): void {
  openDialog(`${r.title}: ${app.market.find(r.symbol)?.name ?? r.symbol}, ${toMt5(r.timeframe) ?? r.timeframe}`, (body) => {
    body.append(strategyReport(r, true), el('div', { class: 'p-actions' }, el('small', { class: 'note' }, 'Past results on the loaded candles. Spread and slippage are only included if the script sets them.'), button('Export trades', () => saveFile('strategy-trades.csv', [['side', 'size', 'entry time', 'entry price', 'exit time', 'exit price', 'result'].join(','), ...closedOf(r).map((t) => [t.side, t.qty, new Date(t.entry.time).toISOString(), t.entry.price, new Date(t.exit!.time).toISOString(), t.exit!.price, t.pnl ?? ''].join(','))].join('\n'), 'text/csv'))));
  }, { className: 'p-wide' });
}
