import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexToTime, mergeUpdate, prepend, timeToIndex, updateEma } from '../shared/bars.ts';
import { MAJORS, CROSSES, formatSpread, marketById, resolve, searchMarkets } from '../shared/markets.ts';
import { brokerToDisplay, brokerToUtc, resolveRule, zoneOffset } from '../shared/time.ts';
import { MIXED, layoutById, nextChart } from '../shared/layout.ts';
import { PALETTE } from '../shared/lazy.ts';
import type { Bar, SymbolInfo, Timeframe } from '../shared/protocol.ts';
import { SKY, stars } from '../shared/sky.ts';
import { checkTheme, contrast, legible } from '../src/theme.ts';
import { fixtureSymbols } from './fixture-ea.ts';

const at = (iso: string) => Date.parse(iso + 'Z') / 1000;
const bar = (t: number, c = 1): Bar => [t, c, c, c, c, 1];
const info = (name: string, base: string, profit: string, extra: Partial<SymbolInfo> = {}): SymbolInfo =>
  ({ name, base, profit, calcMode: 0, tradeMode: 4, digits: 5, description: '', path: '', ...extra });

test('zone offsets change at the right instant', () => {
  assert.equal(zoneOffset('Europe/Zagreb', at('2026-03-29T00:59:00')), 3600);
  assert.equal(zoneOffset('Europe/Zagreb', at('2026-03-29T01:00:00')), 7200);
  assert.equal(zoneOffset('America/New_York', at('2026-11-01T05:59:00')), -4 * 3600);
  assert.equal(zoneOffset('America/New_York', at('2026-11-01T06:00:00')), -5 * 3600);
});

test('broker clock to UTC follows US summer time for New York close servers', () => {
  // 10 March 2026: the US has switched, Europe has not. The server is on UTC+3, Zagreb on UTC+1.
  assert.equal(brokerToUtc({ kind: 'ny' }, at('2026-03-10T12:00:00')), at('2026-03-10T09:00:00'));
  assert.equal(brokerToUtc({ kind: 'eet' }, at('2026-03-10T12:00:00')), at('2026-03-10T10:00:00'));
  assert.equal(brokerToDisplay({ kind: 'ny' }, 'Europe/Zagreb', at('2026-03-10T12:00:00')), at('2026-03-10T10:00:00'));
  assert.equal(brokerToDisplay({ kind: 'ny' }, 'Europe/Zagreb', at('2026-07-10T12:00:00')), at('2026-07-10T11:00:00'));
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

test('search accepts EURUSD and EUR/USD', () => {
  for (const q of ['EURUSD', 'EUR/USD', 'eur usd', 'eur/us']) assert.equal(searchMarkets(q)[0]?.id, 'EURUSD', q);
  assert.equal(searchMarkets('nasdaq')[0]?.id, 'NAS100');
  assert.equal(searchMarkets('xau')[0]?.id, 'GOLD');
  assert.equal(searchMarkets('zzz').length, 0);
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

test('spread in pips, including JPY', () => {
  assert.equal(formatSpread(marketById('EURUSD')!, 1.09321, 1.09333, 5), '1.2 pips');
  assert.equal(formatSpread(marketById('USDJPY')!, 157.123, 157.137, 3), '1.4 pips');
  assert.equal(formatSpread(marketById('GOLD')!, 2650.1, 2650.35, 2), '0.25');
});

test('merging: forming candle, new candle, nothing new, gap', () => {
  const bars = [bar(0), bar(60), bar(120)];
  assert.equal(mergeUpdate(bars, [bar(120)], 120), -1);
  assert.equal(mergeUpdate(bars, [bar(120, 2)], 120), 2);
  assert.equal(bars.length, 3);
  assert.equal(mergeUpdate(bars, [bar(120, 3), bar(180, 4)], 120), 2);
  assert.deepEqual(bars.map((b) => b[4]), [1, 1, 3, 4]);
  assert.equal(mergeUpdate(bars, [bar(600)], 180), null);
  assert.equal(prepend(bars, [bar(-60), bar(0)]), 1);
  assert.equal(bars[0]![0], -60);
});

test('incremental EMA equals a full recompute', () => {
  const bars = Array.from({ length: 50 }, (_, i) => bar(i * 60, 1 + Math.sin(i)));
  const step: number[] = [], full: number[] = [];
  updateEma(step, bars.slice(0, 40), 10);
  updateEma(step, bars, 10, 39);
  updateEma(full, bars, 10);
  assert.deepEqual(step, full);
});

test('drawing anchors land on the candle that contains them', () => {
  const mon = at('2026-12-07T00:00:00');
  const h4 = Array.from({ length: 6 }, (_, i) => bar(mon + i * 14400));
  assert.equal(timeToIndex(h4, 'H4', mon + 14400 + 4500), 1);
  // Beyond the data, weekends take no space: Friday 20:00 is followed by Monday 00:00.
  const fri = [bar(at('2026-12-11T16:00:00')), bar(at('2026-12-11T20:00:00'))];
  assert.equal(indexToTime(fri, 'H4', 2), at('2026-12-14T00:00:00'));
  assert.equal(timeToIndex(fri, 'H4', at('2026-12-14T04:00:00')), 3);
  assert.equal(indexToTime([bar(at('2026-12-14T00:00:00'))], 'D1', -1), at('2026-12-11T00:00:00'));
  assert.equal(timeToIndex([bar(at('2026-12-14T00:00:00'))], 'D1', at('2026-12-11T00:00:00')), -1);
  assert.equal(indexToTime([bar(at('2026-12-01T00:00:00'))], 'MN1', 2), at('2027-02-01T00:00:00'));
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

test('layouts cover their grid exactly', () => {
  for (const layout of [...MIXED, ...['1x1', '2x1', '3x2', '4x4'].map(layoutById)]) {
    const used = new Set<string>();
    for (const [x, y, w, h] of layout.cells) for (let i = x; i < x + w; i++) for (let j = y; j < y + h; j++) {
      assert.ok(!used.has(`${i},${j}`), `${layout.id} overlaps`);
      used.add(`${i},${j}`);
    }
    assert.equal(used.size, layout.columns * layout.rows, layout.id);
  }
  assert.equal(layoutById('4x4').cells.length, 16);
  for (const bad of ['', '9x9', '0x2', 'nonsense', '1.5x2']) assert.equal(layoutById(bad).id, '1x1');
});

test('added charts continue with other timeframes, then other pairs', () => {
  const charts = [{ market: 'GBPUSD', tf: 'M15' as Timeframe }];
  while (charts.length < 16) charts.push(nextChart(charts));
  assert.deepEqual(charts.slice(0, 4).map((c) => `${c.market} ${c.tf}`), ['GBPUSD M15', 'GBPUSD H1', 'GBPUSD H4', 'GBPUSD D1']);
  assert.equal(new Set(charts.map((c) => c.market + c.tf)).size, 16);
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
