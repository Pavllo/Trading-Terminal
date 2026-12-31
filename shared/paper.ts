// The practice account. Trades exist only in this app; nothing here can reach MetaTrader 5.
// Plain data and pure rules: the interface feeds prices in and draws what comes out.

export type Side = 'buy' | 'sell';
export type OrderType = 'market' | 'limit' | 'stop';

export interface Contract {
  symbol: string;
  /** Units in one lot, and the currency that profit is counted in. */
  size: number;
  profit: string;
  digits: number;
  /** Price distance of one pip. */
  pip: number;
  step: number;
}
export interface Position {
  id: string;
  symbol: string;
  side: Side;
  lots: number;
  price: number;
  opened: number;
  sl: number | null;
  tp: number | null;
  /** Follows price at this distance, in price units. */
  trail: number | null;
  commission: number;
  note: string;
  /** Worst and best open result so far, in account currency. */
  worst: number;
  best: number;
}
export interface Order {
  id: string;
  symbol: string;
  side: Side;
  type: 'limit' | 'stop';
  lots: number;
  price: number;
  sl: number | null;
  tp: number | null;
  trail: number | null;
  created: number;
  note: string;
}
export interface Trade {
  id: string;
  symbol: string;
  side: Side;
  lots: number;
  opened: number;
  closed: number;
  price: number;
  exit: number;
  sl: number | null;
  tp: number | null;
  /** Result after commission, in account currency. */
  profit: number;
  commission: number;
  reason: 'manual' | 'stop loss' | 'take profit' | 'reversed' | 'margin';
  note: string;
  tags: string[];
  worst: number;
  best: number;
}
export interface Account {
  name: string;
  start: number;
  balance: number;
  currency: string;
  leverage: number;
  /** Per lot and side, in account currency. */
  commission: number;
  positions: Position[];
  orders: Order[];
  trades: Trade[];
  /** Last time prices were looked at, so that a gap can be caught up. */
  seen: number;
}
export const newAccount = (name = 'Practice', start = 100_000, currency = 'USD', leverage = 100, commission = 0): Account =>
  ({ name, start, balance: start, currency, leverage, commission, positions: [], orders: [], trades: [], seen: 0 });

export interface Quote { bid: number; ask: number }
/** Value of one unit of a currency in the account's currency, or null when it is not known yet. */
export type Rate = (currency: string) => number | null;

const sign = (s: Side) => (s === 'buy' ? 1 : -1);
export const exitPrice = (s: Side, q: Quote) => (s === 'buy' ? q.bid : q.ask);
export const entryPrice = (s: Side, q: Quote) => (s === 'buy' ? q.ask : q.bid);

export function profitOf(side: Side, lots: number, from: number, to: number, c: Contract, rate: Rate): number {
  return (to - from) * sign(side) * lots * c.size * (rate(c.profit) ?? 0);
}
/** Money per pip for a number of lots. */
export const pipValue = (lots: number, c: Contract, rate: Rate) => c.pip * lots * c.size * (rate(c.profit) ?? 0);
/** Lots that lose this much money when the stop is hit, rounded down to what the broker allows. */
export function lotsForRisk(money: number, from: number, stop: number, c: Contract, rate: Rate): number {
  const perLot = Math.abs(from - stop) * c.size * (rate(c.profit) ?? 0);
  return perLot > 0 ? roundLots(money / perLot, c.step) : 0;
}
export const roundLots = (lots: number, step: number) => Number((Math.floor(lots / step + 1e-9) * step).toFixed(8));
export function marginOf(p: { lots: number; price: number }, c: Contract, a: Account, rate: Rate): number {
  return (p.lots * c.size * p.price * (rate(c.profit) ?? 0)) / a.leverage;
}

/** Why an order makes no sense, or null. Same rules as in MT5: stops on the right side, pending orders away from price. */
export function problem(o: { side: Side; type: OrderType; lots: number; price: number; sl: number | null; tp: number | null }, q: Quote): string | null {
  if (!(o.lots > 0)) return 'Enter a size.';
  const s = sign(o.side), now = entryPrice(o.side, q), at = o.type === 'market' ? now : o.price;
  if (!(at > 0)) return 'Enter a price.';
  if (o.type === 'limit' && (now - at) * s <= 0) return `A ${o.side} limit must be ${o.side === 'buy' ? 'below' : 'above'} the current price.`;
  if (o.type === 'stop' && (at - now) * s <= 0) return `A ${o.side} stop must be ${o.side === 'buy' ? 'above' : 'below'} the current price.`;
  if (o.sl !== null && (at - o.sl) * s <= 0) return `The stop loss must be ${o.side === 'buy' ? 'below' : 'above'} the entry.`;
  if (o.tp !== null && (o.tp - at) * s <= 0) return `The take profit must be ${o.side === 'buy' ? 'above' : 'below'} the entry.`;
  return null;
}

export function open(a: Account, o: Omit<Order, 'type'>, price: number, at: number): Position {
  const p: Position = { id: o.id, symbol: o.symbol, side: o.side, lots: o.lots, price, opened: at, sl: o.sl, tp: o.tp, trail: o.trail, commission: a.commission * o.lots, note: o.note, worst: 0, best: 0 };
  a.balance -= p.commission;
  a.positions.push(p);
  return p;
}
/** Closes all or part of a position and writes the trade down. */
export function close(a: Account, id: string, price: number, at: number, c: Contract, rate: Rate, reason: Trade['reason'] = 'manual', lots = Infinity, newId = id): Trade | null {
  const p = a.positions.find((x) => x.id === id);
  if (!p) return null;
  const part = Math.min(lots, p.lots), share = part / p.lots, exitCost = a.commission * part;
  const gross = profitOf(p.side, part, p.price, price, c, rate), paid = p.commission * share;
  a.balance += gross - exitCost;
  const trade: Trade = {
    id: share < 1 ? newId : p.id, symbol: p.symbol, side: p.side, lots: part, opened: p.opened, closed: at, price: p.price, exit: price, sl: p.sl, tp: p.tp,
    profit: round2(gross - exitCost - paid), commission: round2(paid + exitCost), reason, note: p.note, tags: [], worst: round2(p.worst * share), best: round2(p.best * share),
  };
  a.balance = round2(a.balance);
  a.trades.push(trade);
  if (share < 1) { p.lots = Number((p.lots - part).toFixed(8)); p.commission -= paid; p.worst *= 1 - share; p.best *= 1 - share; }
  else a.positions = a.positions.filter((x) => x !== p);
  return trade;
}
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface Happened { text: string; symbol: string; trade?: Trade; position?: Position }
/** Applies one price to everything held in that symbol: pending orders, stops, targets and trailing. */
export function onQuote(a: Account, c: Contract, q: Quote, at: number, rate: Rate): Happened[] {
  const done: Happened[] = [], text = (p: number) => p.toFixed(c.digits);
  for (const o of a.orders.filter((x) => x.symbol === c.symbol)) {
    const now = entryPrice(o.side, q), past = (now - o.price) * sign(o.side);
    if (o.type === 'limit' ? past > 0 : past < 0) continue;
    a.orders = a.orders.filter((x) => x !== o);
    // A limit fills at its price or better. A stop fills at the price there is.
    const position = open(a, o, now, at);
    done.push({ symbol: o.symbol, position, text: `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.type} filled at ${text(now)}` });
  }
  for (const p of a.positions.filter((x) => x.symbol === c.symbol)) {
    const now = exitPrice(p.side, q), s = sign(p.side), result = profitOf(p.side, p.lots, p.price, now, c, rate);
    p.worst = Math.min(p.worst, result);
    p.best = Math.max(p.best, result);
    if (p.trail !== null) {
      const stop = Number((now - s * p.trail).toFixed(c.digits));
      if (p.sl === null || (stop - p.sl) * s > 0) p.sl = stop;
    }
    if (p.sl !== null && (now - p.sl) * s <= 0) {
      const trade = close(a, p.id, now, at, c, rate, 'stop loss')!;
      done.push({ symbol: p.symbol, trade, text: `Stop loss at ${text(now)}, ${money(trade.profit, a.currency)}` });
    } else if (p.tp !== null && (now - p.tp) * s >= 0) {
      const trade = close(a, p.id, p.tp, at, c, rate, 'take profit')!;
      done.push({ symbol: p.symbol, trade, text: `Take profit at ${text(p.tp)}, ${money(trade.profit, a.currency)}` });
    }
  }
  return done;
}
/**
 * Catches up on candles that passed while the app was closed. Inside one candle the order of prices is not
 * known, so the stop loss counts first. The spread is taken from the current quote.
 */
export function onCandle(a: Account, c: Contract, bar: { time: number; open: number; high: number; low: number; close: number }, spread: number, rate: Rate): Happened[] {
  const done: Happened[] = [], at = (bid: number) => done.push(...onQuote(a, c, { bid, ask: bid + spread }, bar.time, rate));
  at(bar.open);
  const held = a.positions.filter((p) => p.symbol === c.symbol);
  const worstFirst = held.length ? held[0]!.side === 'buy' : bar.close >= bar.open;
  // Touch each level at its own price instead of at the extreme of the candle.
  const levels = [...held.flatMap((p) => [p.sl, p.tp]), ...a.orders.filter((o) => o.symbol === c.symbol).map((o) => o.price)].filter((v): v is number => v !== null);
  const down = levels.filter((v) => v < bar.open && v >= bar.low).sort((x, y) => y - x), up = levels.filter((v) => v > bar.open && v <= bar.high).sort((x, y) => x - y);
  const low = () => { down.forEach(at); at(bar.low); }, high = () => { up.forEach(at); at(bar.high); };
  if (worstFirst) { low(); high(); } else { high(); low(); }
  at(bar.close);
  return done;
}

export function openProfit(a: Account, quote: (symbol: string) => Quote | null, contract: (symbol: string) => Contract | null, rate: Rate): number {
  return a.positions.reduce((sum, p) => {
    const q = quote(p.symbol), c = contract(p.symbol);
    return q && c ? sum + profitOf(p.side, p.lots, p.price, exitPrice(p.side, q), c, rate) : sum;
  }, 0);
}

// Results

export interface Result { closed: number; profit: number }
export interface Summary { trades: number; net: number; wins: number; losses: number; winRate: number; factor: number | null; average: number; bestTrade: number; worstTrade: number; drawdown: number; drawdownPct: number; streak: number; curve: { time: number; value: number }[] }
/** Statistics of closed trades. The drawdown is the largest fall from a peak of the account curve. */
export function summarize(list: readonly Result[], start: number): Summary {
  const sorted = [...list].sort((x, y) => x.closed - y.closed);
  let value = start, peak = start, drawdown = 0, drawdownPct = 0, won = 0, lost = 0, wins = 0, losses = 0, run = 0;
  const curve = sorted.length ? [{ time: sorted[0]!.closed - 1, value: start }] : [];
  for (const t of sorted) {
    value += t.profit;
    curve.push({ time: t.closed, value });
    peak = Math.max(peak, value);
    if (peak - value > drawdown) { drawdown = peak - value; drawdownPct = peak > 0 ? (drawdown / peak) * 100 : 0; }
    if (t.profit > 0) { won += t.profit; wins++; run = run > 0 ? run + 1 : 1; }
    else if (t.profit < 0) { lost -= t.profit; losses++; run = run < 0 ? run - 1 : -1; }
  }
  const profits = sorted.map((t) => t.profit);
  return {
    trades: sorted.length, net: value - start, wins, losses, winRate: wins + losses ? (wins / (wins + losses)) * 100 : 0, factor: lost > 0 ? won / lost : null,
    average: sorted.length ? (value - start) / sorted.length : 0, bestTrade: profits.length ? Math.max(...profits) : 0, worstTrade: profits.length ? Math.min(...profits) : 0, drawdown, drawdownPct, streak: run, curve,
  };
}
export type Period = 'today' | 'week' | 'month' | 'year' | 'ytd' | 'all';
/** Start of a period. Weeks begin on Monday; "week", "month" and "year" are the last 7, 30 and 365 days. */
export function periodStart(p: Period, now: Date): number {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const back = { today: 0, week: 7, month: 30, year: 365 } as const;
  if (p === 'all') return -Infinity;
  if (p === 'ytd') return new Date(now.getFullYear(), 0, 1).getTime();
  return day.getTime() - back[p] * 86_400_000;
}

export function money(n: number, currency: string): string {
  return `${n < 0 ? '−' : n > 0 ? '+' : ''}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}
