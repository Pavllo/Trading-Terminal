// Lazy Levels: swing levels from several timeframes, plus the zigzag of the chart itself.
// A port of the Pine script "Night Sky + Lazy Levels" (part B, v4.6). Names follow that script
// where it helps to compare the two. No drawing in here, so the rules can be tested on their own.
import { indexAt } from './bars.ts';
import type { Bar, Timeframe } from './protocol.ts';

/** Seconds per timeframe as Pine's timeframe.in_seconds() counts them. */
export const PINE_SECONDS: Record<Timeframe, number> = {
  M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400, W1: 604800, MN1: 2628003,
};
export const LADDER = ['M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN1'] as const satisfies readonly Timeframe[];
const TAGS: Record<Timeframe, string> = { M1: '1m', M5: '5m', M15: '15m', M30: '30m', H1: '1H', H4: '4H', D1: 'D', W1: 'W', MN1: 'M' };

export interface LazyOptions {
  /** Zigzag: bars on each side of a swing, swings shown, and what to draw. */
  swingN: number;
  zzCount: number;
  zzLine: boolean;
  zzLabels: boolean;
  zzColor: string;
  /** Per timeframe of LADDER: shown, and bars on each side of a swing. */
  ladder: { on: boolean; n: number }[];
  hideLower: boolean;
  /** Levels per side and timeframe, closest to price. */
  maxPer: number;
  minDegree: number;
  originsOnly: boolean;
  snapPct: number;
  mergePct: number;
  /** One colour per pair of levels. Otherwise one per degree. */
  pairColors: boolean;
  degreeColors: [string, string, string];
  dottedWhenTested: boolean;
  fadeTests: number;
  fadeFlips: number;
  labelOffset: number;
  labelSize: number;
  lookback: number;
  swingCap: number;
}
export const LAZY_DEFAULTS: LazyOptions = {
  swingN: 1, zzCount: 13, zzLine: true, zzLabels: true, zzColor: '#fdd835',
  ladder: LADDER.map((tf) => ({ on: tf !== 'M15' && tf !== 'M30', n: 1 })),
  hideLower: true, maxPer: 3, minDegree: 1, originsOnly: false, snapPct: 0.1, mergePct: 0.3,
  pairColors: true, degreeColors: ['#ffeb3b', '#00bcd4', '#9c6bff'], dottedWhenTested: true, fadeTests: 3, fadeFlips: 6,
  labelOffset: 20, labelSize: 11, lookback: 1200, swingCap: 150,
};

type Side = 1 | -1;
interface Swing {
  side: Side;
  wick: number;
  body: number;
  time: number;
  /** 1 for every swing, 2 for a swing among swings, 3 for the largest. */
  degree: number;
  /** The swing that started a move which later broke structure. */
  origin: boolean;
  pair: number;
}

/** Swings of one timeframe, and what is known about them after the last closed candle. */
export interface Swings {
  list: Swing[];
  /** Direction of the latest confirmed trend origin: 1 up, -1 down, 0 none yet. */
  trend: number;
}

/** Calls `found` for each confirmed swing. Like ta.pivothigh, a tie with an older bar still counts. */
function eachPivot(bars: readonly Bar[], closed: number, from: number, n: number, found: (side: Side, i: number, at: number) => void): void {
  for (let at = Math.max(from, 2 * n); at < closed; at++) {
    const i = at - n;
    let high = true, low = true;
    for (let k = 1; k <= n && (high || low); k++) {
      if (bars[i - k]![2] > bars[i]![2] || bars[i + k]![2] >= bars[i]![2]) high = false;
      if (bars[i - k]![3] < bars[i]![3] || bars[i + k]![3] <= bars[i]![3]) low = false;
    }
    if (high) found(1, i, at);
    if (low) found(-1, i, at);
  }
}
const firstInLookback = (bars: readonly Bar[], tf: Timeframe, now: number, lookback: number) =>
  indexAt(bars, now - lookback * PINE_SECONDS[tf] - 1) + 1;

/** How many candles have finished. The newest one normally has not. */
export function closedCount(bars: readonly Bar[], tf: Timeframe, now: number): number {
  const last = bars.at(-1);
  if (!last) return 0;
  const d = new Date(last[0] * 1000);
  const end = tf === 'MN1' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000 : last[0] + PINE_SECONDS[tf];
  return now >= end ? bars.length : bars.length - 1;
}

export function findSwings(bars: readonly Bar[], tf: Timeframe, now: number, n: number, o: LazyOptions): Swings {
  const list: Swing[] = [];
  let pairs = 0, lastSide = 0, lastPair = 0, lastOpen = false;
  // Structure: a new high waits until price breaks the low before it, and the other way round.
  let highWick = NaN, lowWick = NaN;
  let highTime = 0, lowTime = 0, highRef = NaN, lowRef = NaN;
  // The last two swings per side (0 high, 1 low) and degree (1, 2).
  const memory = [0, 1].map(() => [0, 1].map(() => [{ v: NaN, t: 0 }, { v: NaN, t: 0 }] as [{ v: number; t: number }, { v: number; t: number }]));

  const markOrigin = (side: Side, time: number) => {
    for (const s of list) {
      if (s.time !== time || s.side !== side || s.origin) continue;
      s.origin = true;
      if (lastOpen && lastSide === -side) lastOpen = false;
      else { lastPair = ++pairs; lastOpen = true; }
      lastSide = side;
      s.pair = Math.min(lastPair, 9999);
    }
  };

  eachPivot(bars, closedCount(bars, tf, now), firstInLookback(bars, tf, now, o.lookback), n, (side, i, at) => {
    const [time, open, high, low, close] = bars[i]!;
    const wick = side === 1 ? high : low;
    const body = side === 1 ? Math.max(open, close) : Math.min(open, close);

    // An older level just inside the new swing moves to it.
    if (o.snapPct > 0) {
      const reach = (wick * o.snapPct) / 100;
      for (const s of list) {
        if (s.side === side && (side === 1 ? wick > s.wick : wick < s.wick) && Math.abs(s.wick - wick) <= reach) {
          s.wick = wick;
          s.body = body;
        }
      }
    }
    list.push({ side, wick, body, time, degree: 1, origin: false, pair: 0 });

    if (side === 1) {
      if (lowTime > 0 && wick > lowRef) { markOrigin(-1, lowTime); lowTime = 0; }
      if (wick > highWick) { highTime = time; highRef = lowWick; }
      highWick = wick;
    } else {
      if (highTime > 0 && wick < highRef) { markOrigin(1, highTime); highTime = 0; }
      if (wick < lowWick) { lowTime = time; lowRef = highWick; }
      lowWick = wick;
    }

    // A swing that stands above (or below) both neighbours of its own degree moves up one degree.
    let v = wick, t = time;
    for (let d = 1; d <= 2; d++) {
      const slot = memory[side === 1 ? 0 : 1]![d - 1]!;
      const [p1, p2] = slot;
      memory[side === 1 ? 0 : 1]![d - 1] = [{ v, t }, p1];
      const up = side === 1 ? p1.v > p2.v && p1.v >= v : p1.v < p2.v && p1.v <= v;
      if (!up) break;
      for (const s of list) if (s.time === p1.t && s.side === side) s.degree = d + 1;
      ({ v, t } = p1);
    }

    // Over the limit, the weakest swing furthest from price goes. Trend origins stay.
    while (list.length > o.swingCap) {
      const price = bars[at]![4];
      let weakest = 99;
      for (const s of list) if (!s.origin) weakest = Math.min(weakest, s.degree);
      let drop = 0, far = -1;
      list.forEach((s, k) => {
        if (s.degree !== weakest || s.origin) return;
        const d = Math.min(Math.abs(s.wick - price), Math.abs(s.body - price));
        if (d > far) { far = d; drop = k; }
      });
      list.splice(drop, 1);
    }
  });
  return { list, trend: lastSide === 0 ? 0 : -lastSide };
}

/** Tests and role reversals of a price since its swing. All three stop counting at 9. */
export function scan(bars: readonly Bar[], price: number, time: number, skip: number, startSide: Side): { tests: number; flips: number; sinceFlip: number } {
  const last = bars.length - 1;
  const first = Math.max(indexAt(bars, time) + 1, last - 1400) + skip;
  let tests = 0, flips = 0, sinceFlip = 0, touching = false, side: number = startSide;
  for (let i = first; i <= last; i++) {
    const [, , high, low, close] = bars[i]!;
    const touch = low <= price && high >= price;
    if (touch && !touching) { tests++; sinceFlip++; }
    touching = touch;
    const now = close > price ? 1 : -1;
    if (now !== side) { flips++; sinceFlip = 0; }
    side = now;
  }
  return { tests: Math.min(tests, 9), flips: Math.min(flips, 9), sinceFlip: Math.min(sinceFlip, 9) };
}

/** One timeframe of the ladder, ready to be combined with the others. */
export interface Rung {
  tf: Timeframe;
  n: number;
  /** Candles with the newest price in the last one. */
  bars: readonly Bar[];
  swings: Swings;
}
interface Candidate {
  src: number;
  tf: Timeframe;
  secs: number;
  above: boolean;
  price: number;
  fromHigh: boolean;
  degree: number;
  origin: boolean;
  pair: number;
  tests: number;
  flips: number;
  sinceFlip: number;
  time: number;
  shown: boolean;
  merged: string[];
}
export interface Level {
  /** Broker time of the swing, where the line starts. */
  time: number;
  price: number;
  text: string;
  /** The label where there is little room: timeframe and price. */
  short: string;
  tip: string;
  color: string;
  /** Opacity of the line and of its label. */
  alpha: number;
  textAlpha: number;
  dotted: boolean;
  width: 1 | 2;
}

/** The closest levels on one side of price, each at least mergePct away from the ones before. */
function nearest(rung: Rung, above: boolean, o: LazyOptions): Swing[] {
  const price = rung.bars.at(-1)?.[4];
  const picked: Swing[] = [];
  if (price === undefined) return picked;
  while (picked.length < o.maxPer) {
    let best: Swing | null = null, distance = Infinity;
    for (const s of rung.swings.list) {
      if (s.degree < o.minDegree || (o.originsOnly && !s.origin) || (s.body > price) !== above || picked.includes(s)) continue;
      if (picked.some((p) => Math.abs(s.body - p.body) <= (p.body * o.mergePct) / 100)) continue;
      const d = Math.abs(s.body - price);
      if (d < distance || (d === distance && s.degree > best!.degree)) { best = s; distance = d; }
    }
    if (!best) break;
    picked.push(best);
  }
  return picked;
}

export const PALETTE = ['#ff1744', '#ff9100', '#ffea00', '#c6ff00', '#00e676', '#00e5ff', '#2979ff', '#7c4dff', '#d500f9', '#ff4081', '#ffffff', '#d7a86e'];
const wrap = (n: number) => ((n % PALETTE.length) + PALETTE.length) % PALETTE.length; // monthly history can start before 1970
const lineFade = (secs: number) => (secs >= 604800 ? 0 : secs >= 86400 ? 20 : secs >= 14400 ? 35 : secs >= 3600 ? 50 : 65);

/**
 * Combines the timeframes into the levels to draw. `rungs` holds null for a timeframe that is off.
 * `toUtc` only feeds the colour choice, so that a level gets the colour it has on TradingView.
 */
export function buildLevels(rungs: readonly (Rung | null)[], close: number, digits: number, o: LazyOptions, toUtc: (brokerTime: number) => number = (t) => t): Level[] {
  const all: Candidate[] = [];
  rungs.forEach((rung, src) => {
    if (!rung) return;
    for (const above of [true, false]) {
      for (const s of nearest(rung, above, o)) {
        all.push({
          src, tf: rung.tf, secs: PINE_SECONDS[rung.tf], above, price: s.body, fromHigh: s.side === 1, degree: s.degree, origin: s.origin, pair: s.pair, time: s.time,
          ...scan(rung.bars, s.body, s.time, rung.n, s.side === 1 ? -1 : 1), shown: true, merged: [],
        });
      }
    }
  });

  // A trend origin only counts while the next larger timeframe does not trend against it.
  for (const c of all) {
    if (!c.origin) continue;
    const larger = rungs.find((r) => r && PINE_SECONDS[r.tf] > c.secs && r.swings.trend !== 0); // LADDER goes from small to large
    if (larger && larger.swings.trend === (c.fromHigh ? 1 : -1)) c.origin = false;
  }

  for (const c of all) {
    c.shown = c.origin || !o.originsOnly;
    c.above = c.price > close;
  }
  // Levels close together become one. The larger timeframe wins and lists the others.
  all.forEach((c, a) => {
    for (let b = 0; b < all.length && c.shown; b++) {
      const m = all[b]!;
      if (b === a || !m.shown || m.above !== c.above || Math.abs(m.price - c.price) > (m.price * o.mergePct) / 100) continue;
      const wins = m.secs !== c.secs ? m.secs > c.secs
        : m.degree > c.degree || (m.degree === c.degree && (Math.abs(m.price - close) < Math.abs(c.price - close) || (m.price === c.price && b < a)));
      if (!wins) continue;
      c.shown = false;
      if (m.tf !== c.tf && !m.merged.includes(TAGS[c.tf])) m.merged.push(TAGS[c.tf]);
      if (c.origin) m.origin = true;
    }
  });

  // Each pair of trend origins shares a colour. Collisions move on to the next free one.
  const colors = new Map<number, number>();
  const pick = (key: number, preferred: number) => {
    const known = colors.get(key);
    if (known !== undefined) return known;
    const used = [...colors.values()];
    let index = preferred;
    for (let tries = 0; used.includes(index) && tries < PALETTE.length; tries++) index = (index + 1) % PALETTE.length;
    colors.set(key, index);
    return index;
  };
  const pairKey = (c: Candidate) => -(c.pair * 10 + c.src);
  const pairPreferred = (c: Candidate) => (c.pair * 5 + c.src * 3) % PALETTE.length;
  const shown = all.filter((c) => c.shown);
  if (o.pairColors) for (const c of shown) if (c.origin && c.pair > 0) pick(pairKey(c), pairPreferred(c));

  return shown.map((c): Level => {
    let color = o.degreeColors[Math.min(3, c.degree) - 1]!;
    if (o.pairColors) {
      const utc = toUtc(c.time);
      color = PALETTE[c.origin && c.pair > 0 ? pick(pairKey(c), pairPreferred(c)) : pick(utc * 1000 * 10 + c.src, wrap(Math.floor(utc / 86400) * 7 + c.src * 3))]!;
    }
    let fade = lineFade(c.secs);
    if (!c.origin) fade = Math.min(85, fade + 15);
    if (c.sinceFlip >= o.fadeTests || c.flips >= o.fadeFlips) fade = Math.min(85, fade + (c.secs >= 604800 ? 20 : 45));
    const marks = [
      c.origin && !o.originsOnly ? 'TS' : '',
      c.degree >= 3 ? '◆◆' : c.degree === 2 ? '◆' : '',
      c.flips ? `↻${c.flips}` : '',
      c.tests ? `T${c.tests}` : '',
      c.flips && !c.sinceFlip ? (c.above ? '▼FT' : '▲FT') : '',
      c.merged.map((t) => `+${t}`).join(''),
    ].filter(Boolean);
    const count = (k: number, one: string, many: string) => `${k === 9 ? '9 or more' : k} ${k === 1 ? one : many}`;
    return {
      time: c.time, price: c.price, color,
      text: [TAGS[c.tf], c.price.toFixed(digits), ...marks].join(' '), short: `${TAGS[c.tf]} ${c.price.toFixed(digits)}`,
      tip: [
        `Body of a swing ${c.fromHigh ? 'high' : 'low'} on ${c.tf}`, `degree ${c.degree}`,
        ...(c.pair ? [`pair ${c.pair}`] : []), ...(c.origin ? ['trend origin'] : []),
        count(c.tests, 'test', 'tests'), count(c.flips, 'role reversal', 'role reversals'),
        ...(c.flips ? [`${count(c.sinceFlip, 'test', 'tests')} since the last one`] : []),
      ].join(', '),
      alpha: 1 - fade / 100, textAlpha: 1 - fade / 200,
      dotted: o.dottedWhenTested && c.sinceFlip >= 1,
      width: c.secs >= 86400 || c.merged.length >= 2 ? 2 : 1,
    };
  });
}

export interface ZigzagPoint { time: number; price: number; side: Side; label: string }

/** The chart's own swings: highs and lows alternate, and each is compared with the previous one on its side. */
export function zigzag(bars: readonly Bar[], tf: Timeframe, now: number, o: LazyOptions): ZigzagPoint[] {
  const points: { side: Side; time: number; price: number }[] = [];
  eachPivot(bars, closedCount(bars, tf, now), firstInLookback(bars, tf, now, o.lookback), o.swingN, (side, i) => {
    const time = bars[i]![0], price = bars[i]![side === 1 ? 2 : 3];
    const last = points.at(-1);
    if (last?.side !== side) points.push({ side, time, price });
    else if (side === 1 ? price > last.price : price < last.price) Object.assign(last, { time, price });
  });
  const kept = points.slice(-14); // the script remembers 14 and compares within those
  return kept.map((p, i): ZigzagPoint => {
    const before = kept[i - 2]?.price;
    const label = before === undefined ? '' : p.price === before ? (p.side === 1 ? 'EH' : 'EL') : p.price > before ? (p.side === 1 ? 'HH' : 'HL') : p.side === 1 ? 'LH' : 'LL';
    return { ...p, label };
  }).slice(-o.zzCount);
}
