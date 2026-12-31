import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LADDER, LAZY_DEFAULTS, PALETTE, PINE_SECONDS, buildLevels, closedCount, findSwings, scan, zigzag, type LazyOptions } from '../shared/lazy.ts';
import type { Bar } from '../shared/protocol.ts';
import { pine } from './pine-reference.ts';

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** M15 candles from a random walk. Coarse prices, so that equal highs and exact touches happen. */
function walk(seed: number, count: number, start: number): Bar[] {
  const r = random(seed), tick = 0.0001;
  let price = 1.1;
  return Array.from({ length: count }, (_, i): Bar => {
    const open = price, close = open + Math.round((r() - 0.5) * 14) * tick;
    price = close;
    const f = (v: number) => Number(v.toFixed(4));
    return [start + i * 900, f(open), f(Math.max(open, close) + Math.round(r() * 5) * tick), f(Math.min(open, close) - Math.round(r() * 5) * tick), f(close), 1];
  });
}
const group = (bars: Bar[], key: (t: number) => number): Bar[] => {
  const out: Bar[] = [];
  for (const [t, o, h, l, c, v] of bars) {
    const start = key(t), last = out.at(-1);
    if (last?.[0] !== start) out.push([start, o, h, l, c, v]);
    else { last[2] = Math.max(last[2], h); last[3] = Math.min(last[3], l); last[4] = c; last[5] += v; }
  }
  return out;
};
const MONDAY = 345600;
const month = (t: number) => { const d = new Date(t * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000; };
const every = (secs: number) => (t: number) => t - ((t - MONDAY) % secs);

test('levels match a literal transcription of the Pine script', () => {
  let compared = 0;
  const seen = { pairs: 0, merged: 0, flips: 0, faded: 0, dotted: 0 };
  for (let seed = 1; seed <= 40; seed++) {
    const r = random(seed * 977);
    const m15 = walk(seed, 6000 + Math.floor(r() * 9000), Date.UTC(2025, 2, 3) / 1000);
    const now = m15.at(-1)![0] + 300;
    const o: LazyOptions = {
      ...LAZY_DEFAULTS, ladder: LADDER.map(() => ({ on: r() < 0.7, n: 1 + Math.floor(r() * 3) })),
      maxPer: 1 + Math.floor(r() * 3), minDegree: 1 + Math.floor(r() * 2), originsOnly: r() < 0.25, snapPct: r() < 0.2 ? 0 : 0.1, mergePct: [0, 0.1, 0.3][Math.floor(r() * 3)]!,
      pairColors: r() < 0.8, dottedWhenTested: r() < 0.8, fadeTests: 2 + Math.floor(r() * 3), fadeFlips: 2 + Math.floor(r() * 6), lookback: 300 + Math.floor(r() * 900), swingCap: 40 + Math.floor(r() * 110),
    };
    const frames = LADDER.map((tf) => group(m15, tf === 'MN1' ? month : every(PINE_SECONDS[tf])));
    const close = m15.at(-1)![4];
    const tags = ['15m', '30m', '1H', '4H', 'D', 'W', 'M'];
    const expected = pine(LADDER.map((tf, i) => ({ on: o.ladder[i]!.on, tag: tags[i]!, secs: PINE_SECONDS[tf], n: o.ladder[i]!.n, bars: frames[i]!, closed: closedCount(frames[i]!, tf, now) })), now, close, 5, {
      degMin: o.minDegree, onlyOrig: o.originsOnly, snapPct: o.snapPct, maxPer: o.maxPer, mergePct: o.mergePct, lookback: o.lookback, swingCap: o.swingCap,
      pairCol: o.pairColors, dimTested: o.dottedWhenTested, fadeT: o.fadeTests, fadeF: o.fadeFlips,
    });
    const actual = buildLevels(LADDER.map((tf, i) => (o.ladder[i]!.on ? { tf, n: o.ladder[i]!.n, bars: frames[i]!, swings: findSwings(frames[i]!, tf, now, o.ladder[i]!.n, o) } : null)), close, 5, o);
    assert.deepEqual(
      actual.map((l) => ({ price: l.price, text: l.text, color: l.color, alpha: l.alpha, dotted: l.dotted, width: l.width, t: l.time })),
      expected.map((l) => ({ price: l.price, text: l.text, color: l.colorIndex < 0 ? o.degreeColors[-l.colorIndex - 1] : PALETTE[l.colorIndex], alpha: 1 - l.alp / 100, dotted: l.dotted, width: l.width, t: l.t })),
      `seed ${seed}`);
    compared += actual.length;
    for (const l of actual) {
      seen.pairs += Number(l.text.includes('TS')); seen.merged += Number(l.text.includes('+')); seen.flips += Number(l.text.includes('↻'));
      seen.faded += Number(l.alpha < 0.2); seen.dotted += Number(l.dotted);
    }
  }
  // The random data has to reach the interesting branches for the comparison to mean something.
  assert.ok(compared > 200 && Object.values(seen).every((n) => n > 10), JSON.stringify({ compared, ...seen }));
});

const bar = (i: number, open: number, high: number, low: number, close: number): Bar => [i * 900, open, high, low, close, 1];

test('the zigzag alternates sides and labels structure', () => {
  const highs = [2, 5, 3, 7, 4, 6, 1, 3], bars = highs.map((h, i) => bar(i, h - 0.5, h, h - 1, h - 0.4));
  const z = zigzag(bars, 'M15', 8 * 900, LAZY_DEFAULTS);
  assert.deepEqual(z.map((p) => [p.price, p.label]), [[5, ''], [2, ''], [7, 'HH'], [3, 'HL'], [6, 'LH'], [0, 'LL']]);
});

test('an unfinished candle cannot confirm a swing', () => {
  const bars = [2, 5, 3].map((h, i) => bar(i, h - 0.5, h, h - 1, h - 0.4));
  assert.equal(zigzag(bars, 'M15', 3 * 900 - 1, LAZY_DEFAULTS).length, 0);
  assert.equal(zigzag(bars, 'M15', 3 * 900, LAZY_DEFAULTS).length, 1);
});

test('a tie with an older candle is still a swing, a tie with a newer one is not', () => {
  const bars = [3, 5, 5, 2].map((h, i) => bar(i, h - 0.5, h, 1, h - 0.4));
  assert.deepEqual(zigzag(bars, 'M15', 4 * 900, LAZY_DEFAULTS).filter((p) => p.side === 1).map((p) => p.time), [2 * 900]);
});

test('tests and role reversals are counted since the swing', () => {
  const bars = [bar(0, 1, 2, 1, 1.8), bar(1, 1.7, 1.75, 1.2, 1.3), bar(2, 1.3, 1.85, 1.3, 1.5), bar(3, 1.5, 1.6, 1.4, 1.5), bar(4, 1.5, 2.2, 1.5, 2.1), bar(5, 2.1, 2.3, 1.79, 2.2)];
  assert.deepEqual(scan(bars, 1.8, 0, 1, -1), { tests: 2, flips: 1, sinceFlip: 0 });
});

test('every level has a colour, even in history from before 1970', () => {
  const bars = walk(7, 9000, Date.UTC(1969, 6, 7) / 1000), now = bars.at(-1)![0];
  const rungs = LADDER.map((tf) => {
    const frame = group(bars, tf === 'MN1' ? month : (t) => t - ((((t - MONDAY) % PINE_SECONDS[tf]) + PINE_SECONDS[tf]) % PINE_SECONDS[tf]));
    return { tf, n: 1, bars: frame, swings: findSwings(frame, tf, now, 1, LAZY_DEFAULTS) };
  });
  const levels = buildLevels(rungs, bars.at(-1)![4], 5, LAZY_DEFAULTS);
  assert.ok(levels.length > 3 && levels.every((l) => /^#[0-9a-f]{6}$/.test(l.color)));
});
