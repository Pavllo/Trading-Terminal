import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCandle, imbalances, letter, marketProfile, merge, newFlow, rowHeight, tickReader, valueArea, zScore, addAt } from '../shared/flow.ts';
import { tradesFromDeals } from '../shared/deals.ts';
import type { Bar, Deal, RawTick } from '../shared/protocol.ts';

test('ticks count as buying when the price rises and as selling when it falls', () => {
  const read = tickReader(), quotes: RawTick[] = [[1, 1.1, 1.1002, 0, 0, 6], [2, 1.1001, 1.1003, 0, 0, 6], [3, 1.1001, 1.1003, 0, 0, 6], [4, 1.1, 1.1003, 0, 0, 6], [5, 1.1, 1.1004, 0, 0, 6]];
  assert.deepEqual(quotes.map((t) => read(t)?.up ?? null), [null, true, null, false, true]);
  // Real trades carry a volume, and sometimes a side.
  const trades = tickReader();
  assert.deepEqual(trades([1, 10, 11, 11, 5, 24]), { time: 1, price: 11, amount: 5, up: true });
  assert.deepEqual(trades([2, 10, 11, 11, 2, 24 | 64]), { time: 2, price: 11, amount: 2, up: false });
});

test('a small candle gives its volume to the side it closed on', () => {
  const f = newFlow();
  addCandle(f, [0, 1.1, 1.1003, 1.1, 1.1002, 40], 0.0001, 1.1);
  addCandle(f, [60, 1.1002, 1.1002, 1.1, 1.1001, 30], 0.0001, 1.1002);
  assert.deepEqual([f.up, f.down], [40, 30]);
  assert.deepEqual(f.rows.get(11000), [10, 10]);
  assert.deepEqual(f.rows.get(11003), [10, 0]);
  const wide = newFlow();
  merge(wide, f, 2);
  assert.deepEqual(wide.rows.get(5500), [20, 20]);
});

test('value area grows from the busiest row until it holds 70%', () => {
  const f = newFlow();
  [[1, 5], [2, 10], [3, 40], [4, 25], [5, 15], [6, 5]].forEach(([row, v]) => addAt(f, row!, v!, 0));
  assert.deepEqual(valueArea(f), { poc: 3, high: 5, low: 3, total: 100, max: 40 });
  assert.equal(valueArea(newFlow()), null);
});

test('row heights are round', () => {
  assert.equal(rowHeight([0.0012, 0.001, 0.0015], 0.00001, 10), 0.00001 * 10);
  assert.equal(rowHeight([0.00002], 0.00001, 10), 0.00001);
  assert.equal(Math.round(rowHeight([5], 0.01, 10) * 100), 50);
});

test('imbalances compare diagonally', () => {
  const f = newFlow();
  addAt(f, 1, 1, 2);
  addAt(f, 2, 9, 12);
  addAt(f, 3, 1, 0);
  const { up, down } = imbalances(f, 3);
  assert.deepEqual([[...up], [...down]], [[2], [2]]);
});

test('market profile letters per half hour, day by day', () => {
  const day = 20_000 * 86_400, bars: Bar[] = [[day, 1, 3, 1, 2, 1], [day + 900, 2, 2, 1, 2, 1], [day + 1800, 2, 4, 2, 3, 1], [day + 86_400, 5, 5, 5, 5, 1]];
  const [first, second] = marketProfile(bars, 1);
  assert.deepEqual([...first!.letters].sort((a, b) => a[0] - b[0]), [[1, [0]], [2, [0, 1]], [3, [0, 1]], [4, [1]]]);
  assert.equal(first!.poc, 2);
  assert.equal(second!.day, 20_001);
  assert.deepEqual([letter(0), letter(25), letter(26), letter(47)], ['A', 'Z', 'a', 'v']);
});

test('unusual values stand out', () => {
  const values = [...Array.from({ length: 30 }, (_, i) => 100 + (i % 3)), 160];
  assert.ok(zScore(values, 30, 30) > 10);
  assert.equal(zScore(values, 3, 30), 0);
});

test('past deals become trades: partial closes, costs, and what is still open', () => {
  const d = (ticket: number, position: number, type: number, entry: number, volume: number, price: number, profit: number, extra: Partial<Deal> = {}): Deal =>
    ({ ticket: String(ticket), position: String(position), time: ticket * 100, type, entry, symbol: 'EURUSD', volume, price, commission: -1, swap: 0, profit, sl: 0, tp: 0, comment: '', ...extra });
  const trades = tradesFromDeals([
    { ...d(1, 0, 2, 0, 0, 0, 100_000), symbol: '' }, // deposit
    d(2, 10, 0, 0, 1, 1.1, 0, { sl: 1.095 }), d(3, 10, 1, 1, 0.5, 1.102, 100), d(4, 10, 1, 1, 0.5, 1.104, 200, { swap: -3 }),
    d(5, 11, 1, 0, 1, 1.2, 0), // still open
  ]);
  assert.equal(trades.length, 1);
  assert.deepEqual({ ...trades[0]!, price: 0 }, { id: '10', symbol: 'EURUSD', side: 'buy', lots: 1, opened: 200, closed: 400, price: 0, exit: 1.103, sl: 1.095, tp: null, profit: 294, commission: -3, swap: -3, comment: '' });
});
