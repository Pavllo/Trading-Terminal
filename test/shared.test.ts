import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeUpdate } from '../shared/bars.ts';
import { MAJORS, CROSSES, marketById, resolve } from '../shared/markets.ts';
import { brokerToUtc, resolveRule, zoneOffset } from '../shared/time.ts';
import { PALETTE } from '../shared/lazy.ts';
import type { Bar, SymbolInfo } from '../shared/protocol.ts';
import { SKY, stars } from '../shared/sky.ts';
import { checkTheme, contrast, legible } from '../src/theme.ts';
import { fixtureSymbols } from './fixture-ea.ts';

const at = (iso: string) => Date.parse(iso + 'Z') / 1000;
const bar = (t: number, c = 1): Bar => [t, c, c, c, c, 1];
const info = (name: string, base: string, profit: string, extra: Partial<SymbolInfo> = {}): SymbolInfo =>
  ({ name, base, profit, calcMode: 0, tradeMode: 4, digits: 5, description: '', path: '', contract: 100_000, lotStep: 0.01, ...extra });

test('zone offsets change at the right instant', () => {
  assert.equal(zoneOffset('Europe/Zagreb', at('2026-03-29T00:59:00')), 3600);
  assert.equal(zoneOffset('Europe/Zagreb', at('2026-03-29T01:00:00')), 7200);
  assert.equal(zoneOffset('America/New_York', at('2026-11-01T05:59:00')), -4 * 3600);
  assert.equal(zoneOffset('America/New_York', at('2026-11-01T06:00:00')), -5 * 3600);
});

test('broker clock to UTC follows US summer time for New York close servers', () => {
  // 10 March 2026: the US has switched, Europe has not. The server is on UTC+3, Zagreb on UTC+1.
  assert.equal(brokerToUtc({ kind: 'ny' }, at('2026-03-10T12:00:00')), at('2026-03-10T09:00:00'));
  assert.equal(brokerToUtc({ kind: 'ny' }, at('2026-07-10T12:00:00')), at('2026-07-10T09:00:00'));
  assert.equal(brokerToUtc({ kind: 'eet' }, at('2026-03-10T12:00:00')), at('2026-03-10T10:00:00'));
});

test('automatic broker time picks a rule that matches MT5 now', () => {
  const winter = at('2026-12-30T12:00:00'), gap = at('2026-03-10T12:00:00');
  assert.deepEqual(resolveRule('auto', 7200, winter), { kind: 'ny' });
  assert.deepEqual(resolveRule('auto', 7200, gap), { kind: 'eet' });
  assert.deepEqual(resolveRule('auto', 0, winter), { kind: 'fixed', offset: 0 });
  assert.deepEqual(resolveRule('fixed:3', 0, winter), { kind: 'fixed', offset: 10800 });
});

test('market list matches the brief', () => {
  assert.equal(MAJORS.map((m) => m.label).join(' '), 'EUR/USD GBP/USD USD/JPY USD/CHF AUD/USD USD/CAD NZD/USD');
  assert.equal(CROSSES.length, 21);
});

test('symbol matching: exact, suffix, ambiguous, remembered, missing', () => {
  const eur = marketById('EURUSD')!, gbp = marketById('GBPUSD')!;
  const symbols = [...fixtureSymbols().values()].map((s) => s.info);
  const r = resolve(eur, symbols);
  assert.equal(r.state === 'ready' && r.symbol.name, 'EURUSD.a');
  assert.equal(resolve(gbp, symbols).state, 'choose');
  const picked = resolve(gbp, symbols, 'GBPUSD.raw');
  assert.equal(picked.state === 'ready' && picked.symbol.name, 'GBPUSD.raw');
  assert.equal(resolve(marketById('NZDCHF')!, symbols).state, 'unavailable');

  const exact = resolve(eur, [info('EURUSD.a', 'EUR', 'USD'), info('EURUSD', 'EUR', 'USD')]);
  assert.equal(exact.state === 'ready' && exact.symbol.name, 'EURUSD');
  // A disabled exact name next to a real contract must not win silently.
  assert.equal(resolve(eur, [info('EURUSD', 'EUR', 'USD', { tradeMode: 0 }), info('EURUSD.a', 'EUR', 'USD')]).state, 'choose');
  // A future on the euro is not the spot pair.
  assert.equal(resolve(eur, [info('6EH7', 'EUR', 'USD', { calcMode: 33 })]).state, 'unavailable');
});

test('gold is never picked automatically, because GOLD can be a share', () => {
  const symbols = [...fixtureSymbols().values()].map((s) => s.info);
  const r = resolve(marketById('GOLD')!, symbols);
  assert.equal(r.state, 'choose');
  assert.deepEqual(r.options.map((s) => s.name).sort(), ['GOLD', 'XAUUSD.a']);
  assert.deepEqual(resolve(marketById('NAS100')!, symbols).options.map((s) => s.name), ['USTEC']);
});

test('merging: forming candle, new candle, nothing new, gap', () => {
  const bars = [bar(0), bar(60), bar(120)];
  assert.equal(mergeUpdate(bars, [bar(120)], 120), -1);
  assert.equal(mergeUpdate(bars, [bar(120, 2)], 120), 2);
  assert.equal(bars.length, 3);
  assert.equal(mergeUpdate(bars, [bar(120, 3), bar(180, 4)], 120), 2);
  assert.deepEqual(bars.map((b) => b[4]), [1, 1, 3, 4]);
  assert.equal(mergeUpdate(bars, [bar(600)], 180), null);
});

test('the sky is the same for the same seed, and stays inside its grid', () => {
  const sky = stars(SKY);
  assert.deepEqual(sky, stars({ ...SKY }));
  assert.notDeepEqual(sky, stars({ ...SKY, seed: 5 }));
  assert.ok(sky.length > 170 && sky.length < 290, `about 10% of 2304 cells, got ${sky.length}`);
  assert.ok(sky.every((s) => s.col < 64 && s.row < 36 && s.size <= 2 && s.alpha >= 0.8 && s.alpha <= 0.9));
  const big = sky.filter((s) => s.shape !== 'dot').length;
  assert.ok(big > 10 && big < 50, `about 12% are big, got ${big}`);
  // A smaller window shows a part of the same sky.
  assert.deepEqual(stars(SKY, 20, 12), sky.filter((s) => s.col < 20 && s.row < 12));
  assert.equal(stars({ ...SKY, on: false }).length, 0);
});

test('themes survive bad stored data, and marks stay visible on any background', () => {
  assert.equal(checkTheme(null), null);
  assert.equal(checkTheme({ name: 'x' }), null);
  const fixed = checkTheme({ id: 'a', name: 'A', ground: 'red', up: '#123456', sky: { on: true, density: 900, seed: 'x' } })!;
  assert.equal(fixed.ground, '#000000');
  assert.equal(fixed.up, '#123456');
  assert.deepEqual([fixed.sky.density, fixed.sky.seed, fixed.sky.on], [100, SKY.seed, true]);
  for (const ground of ['#000000', '#ffffff', '#11161a', '#808080', '#fdd835']) {
    for (const color of [...PALETTE, '#7cc0e8']) assert.ok(contrast(legible(color, ground), ground) >= 2.1, `${color} on ${ground}`);
  }
});
