import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineAt, resting, triggered, type Alert } from '../shared/alerts.ts';
import { close, lotsForRisk, newAccount, onCandle, onQuote, open, pipValue, problem, summarize, type Contract, type Order } from '../shared/paper.ts';

const eur: Contract = { symbol: 'EURUSD', size: 100_000, profit: 'USD', digits: 5, pip: 0.0001, step: 0.01 };
const jpy: Contract = { symbol: 'USDJPY', size: 100_000, profit: 'JPY', digits: 3, pip: 0.01, step: 0.01 };
const rate = (c: string) => (c === 'USD' ? 1 : c === 'JPY' ? 1 / 150 : null);
const order = (o: Partial<Order>): Order => ({ id: 'a', symbol: 'EURUSD', side: 'buy', type: 'limit', lots: 1, price: 1.1, sl: null, tp: null, trail: null, created: 0, note: '', ...o });

test('profit, pip value and size from risk', () => {
  const a = newAccount();
  open(a, order({}), 1.1, 0);
  const t = close(a, 'a', 1.101, 1, eur, rate)!;
  assert.equal(t.profit, 100);
  assert.equal(a.balance, 100_100);
  assert.ok(Math.abs(pipValue(1, eur, rate) - 10) < 1e-9);
  assert.ok(Math.abs(pipValue(1, jpy, rate) - 6.6667) < 1e-3);
  assert.equal(lotsForRisk(1000, 1.1, 1.095, eur, rate), 2);
  assert.equal(lotsForRisk(1005, 1.1, 1.095, eur, rate), 2.01);
});

test('part of a position can be closed, with commission on both sides', () => {
  const a = newAccount('x', 10_000, 'USD', 100, 3.5);
  open(a, order({ lots: 1 }), 1.1, 0);
  const t = close(a, 'a', 1.102, 1, eur, rate, 'manual', 0.25, 'b')!;
  assert.equal(t.id, 'b');
  assert.equal(t.profit, 48.25); // 50 minus 0.25 lots at 3.5 on each side
  assert.equal(a.positions[0]!.lots, 0.75);
  close(a, 'a', 1.1, 2, eur, rate);
  assert.equal(a.positions.length, 0);
  assert.equal(a.balance, 10_000 + 50 - 7);
  assert.equal(Math.round(a.trades.reduce((s, x) => s + x.profit, 0) * 100) / 100, 43);
});

test('orders fill, and stops and targets close on the right side of the spread', () => {
  const a = newAccount();
  a.orders.push(order({ price: 1.1, sl: 1.099, tp: 1.102 }), order({ id: 's', side: 'sell', type: 'stop', price: 1.0985 }));
  assert.equal(onQuote(a, eur, { bid: 1.1, ask: 1.1001 }, 1, rate).length, 0, 'the ask has not reached the limit');
  assert.equal(onQuote(a, eur, { bid: 1.0999, ask: 1.1 }, 2, rate).length, 1);
  assert.equal(a.positions[0]!.price, 1.1);
  const hit = onQuote(a, eur, { bid: 1.0989, ask: 1.099 }, 3, rate);
  assert.equal(hit[0]!.trade!.reason, 'stop loss');
  assert.equal(hit[0]!.trade!.exit, 1.0989, 'a stop loss fills at the price there is');
  onQuote(a, eur, { bid: 1.0984, ask: 1.0985 }, 4, rate);
  assert.equal(a.positions[0]!.side, 'sell');
});

test('a trailing stop only moves towards profit', () => {
  const a = newAccount();
  open(a, order({ trail: 0.001 }), 1.1, 0);
  onQuote(a, eur, { bid: 1.102, ask: 1.1021 }, 1, rate);
  onQuote(a, eur, { bid: 1.1015, ask: 1.1016 }, 2, rate);
  assert.equal(a.positions[0]!.sl, 1.101);
  assert.equal(onQuote(a, eur, { bid: 1.1009, ask: 1.101 }, 3, rate)[0]!.trade!.profit, 90);
});

test('a candle that touches both stop and target counts as a loss', () => {
  for (const side of ['buy', 'sell'] as const) {
    const a = newAccount(), s = side === 'buy' ? 1 : -1;
    open(a, order({ side, sl: 1.1 - s * 0.001, tp: 1.1 + s * 0.001 }), 1.1, 0);
    const [first] = onCandle(a, eur, { time: 1, open: 1.1, high: 1.102, low: 1.098, close: 1.1 }, 0, rate);
    assert.equal(first!.trade!.reason, 'stop loss');
    assert.equal(first!.trade!.profit, -100);
  }
});

test('orders that make no sense are refused', () => {
  const q = { bid: 1.1, ask: 1.1001 };
  assert.match(problem({ side: 'buy', type: 'limit', lots: 1, price: 1.2, sl: null, tp: null }, q)!, /below/);
  assert.match(problem({ side: 'sell', type: 'market', lots: 1, price: 0, sl: 1.09, tp: null }, q)!, /above/);
  assert.equal(problem({ side: 'buy', type: 'stop', lots: 1, price: 1.2, sl: 1.19, tp: 1.21 }, q), null);
});

test('summary of closed trades', () => {
  const s = summarize([{ closed: 3, profit: 50 }, { closed: 1, profit: 100 }, { closed: 2, profit: -200 }], 1000);
  assert.equal(s.net, -50);
  assert.equal(s.drawdown, 200);
  assert.equal(Math.round(s.drawdownPct * 100) / 100, 18.18);
  assert.equal(s.factor, 0.75);
  assert.equal(Math.round(s.winRate), 67);
  assert.deepEqual(s.curve.map((p) => p.value), [1000, 1100, 900, 950]);
});

test('alerts', () => {
  assert.equal(triggered('cross', -1, 1), true);
  assert.equal(triggered('up', 1, -1), false);
  assert.equal(triggered('down', 1, 0), true);
  assert.equal(triggered('cross', null, 1), false, 'the first price only sets the side');
  assert.equal(triggered('above', null, 1), true);
  const a = { on: true, repeat: 'each', fired: 1000 } as Alert;
  assert.equal(resting(a, 2000), true);
  assert.equal(resting(a, 62_000), false);
  const line = [{ time: 0, price: 1 }, { time: 10, price: 2 }];
  assert.equal(lineAt('trendline', line, 5), 1.5);
  assert.equal(lineAt('trendline', line, 15), null);
  assert.equal(lineAt('ray', line, 20), 3);
  assert.equal(lineAt('ray', line, -5), null);
  assert.equal(lineAt('extendedline', line, -5), 0.5);
  assert.equal(lineAt('hray', line, -5), null);
});
