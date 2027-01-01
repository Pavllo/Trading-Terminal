import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeOf, completeBy } from '../shared/frames.ts';

const at = (s: string) => Date.parse(`${s}Z`);

test('knows when a candle is complete, also for months', () => {
  assert.equal(closeOf(at('2026-12-28T09:45'), '15'), at('2026-12-28T10:00'));
  assert.equal(closeOf(at('2026-12-28T06:00'), '240'), at('2026-12-28T10:00'));
  assert.equal(closeOf(at('2026-02-01T00:00'), '1M'), at('2026-03-01T00:00'));
  assert.equal(closeOf(at('2026-12-01T00:00'), '1M'), at('2027-01-01T00:00'));
});

test('a replay shows a larger timeframe only candles that are complete', () => {
  const hours = Array.from({ length: 6 }, (_, i) => ({ time: at(`2026-12-28T0${i + 4}:00`) }));
  assert.equal(completeBy(hours, '60', at('2026-12-28T10:00')), 6);
  assert.equal(completeBy(hours, '60', at('2026-12-28T09:59')), 5);
  assert.equal(completeBy(hours, '60', at('2026-12-28T04:30')), 0);
  assert.equal(completeBy([], '60', at('2026-12-28T04:30')), 0);
});
