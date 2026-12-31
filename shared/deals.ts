// Turns the account's deals into trades: everything with the same position number is one trade.
import type { Deal } from './protocol.ts';

export interface PastTrade {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  lots: number;
  /** Broker clock, in seconds. */
  opened: number;
  closed: number;
  price: number;
  exit: number;
  sl: number | null;
  tp: number | null;
  /** Including commission, fees and swap. */
  profit: number;
  commission: number;
  swap: number;
  comment: string;
}
const round = (n: number, digits = 2) => Number(n.toFixed(digits));

export function tradesFromDeals(deals: readonly Deal[]): PastTrade[] {
  const groups = new Map<string, Deal[]>();
  for (const d of deals) {
    if (d.type > 1 || !d.symbol) continue; // deposits, credits, fees
    const list = groups.get(d.position);
    if (list) list.push(d); else groups.set(d.position, [d]);
  }
  const trades: PastTrade[] = [];
  for (const [id, list] of groups) {
    list.sort((a, b) => a.time - b.time || Number(a.ticket) - Number(b.ticket));
    const ins = list.filter((d) => d.entry === 0), outs = list.filter((d) => d.entry !== 0);
    // Without its opening deal the entry price is unknown; without a closing one the trade is still open.
    if (!ins.length || !outs.length) continue;
    const average = (l: Deal[]) => { const lots = l.reduce((s, d) => s + d.volume, 0); return { lots, price: l.reduce((s, d) => s + d.price * d.volume, 0) / lots }; };
    const a = average(ins), b = average(outs), sum = (k: 'commission' | 'swap' | 'profit') => list.reduce((s, d) => s + d[k], 0), last = outs.at(-1)!;
    const stop = [...list].reverse().find((d) => d.sl > 0)?.sl ?? null, target = [...list].reverse().find((d) => d.tp > 0)?.tp ?? null;
    trades.push({
      id, symbol: ins[0]!.symbol, side: ins[0]!.type === 0 ? 'buy' : 'sell', lots: round(b.lots, 8), opened: ins[0]!.time, closed: last.time,
      price: round(a.price, 8), exit: round(b.price, 8), sl: stop, tp: target,
      profit: round(sum('profit') + sum('commission') + sum('swap')), commission: round(sum('commission')), swap: round(sum('swap')), comment: ins[0]!.comment,
    });
  }
  return trades.sort((x, y) => x.closed - y.closed);
}
