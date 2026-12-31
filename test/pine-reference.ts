// The level rules of "Night Sky + Lazy Levels", transcribed line by line from Pine for comparison.
// Deliberately literal: parallel arrays, encoded integers and bar offsets, exactly like the script.
import type { Bar } from '../shared/protocol.ts';

type N = number;
const na = Number.isNaN;
export interface Inputs { degMin: N; onlyOrig: boolean; snapPct: N; maxPer: N; mergePct: N; lookback: N; swingCap: N; pairCol: boolean; dimTested: boolean; fadeT: N; fadeF: N }

class Engine {
  sv: N[] = Array(8).fill(NaN); sdt: N[] = Array(8).fill(NaN);
  swWick: N[] = []; swBody: N[] = []; swSide: N[] = []; swTime: N[] = []; swDeg: N[] = []; swTs: N[] = []; swPair: N[] = [];
  pairCnt = 0; lastTsSide = 0; lastTsPair = 0; lastTsOpen = false;
  pHiW = NaN; pLoW = NaN; hhT = 0; llT = 0; hhRef = NaN; llRef = NaN;
  bars: readonly Bar[]; n = 0; sn: N; inp: Inputs;
  constructor(bars: readonly Bar[], sn: N, inp: Inputs) { this.bars = bars; this.sn = sn; this.inp = inp; }
  time = (k: N) => this.bars[this.n - k]![0]; open = (k: N) => this.bars[this.n - k]![1]; high = (k: N) => this.bars[this.n - k]![2];
  low = (k: N) => this.bars[this.n - k]![3]; close = (k: N) => this.bars[this.n - k]![4];

  setDeg(origin: N, t: N, deg: N) { for (let i = 0; i <= this.swWick.length - 1; i++) if (this.swTime[i] === t && this.swSide[i] === origin) this.swDeg[i] = deg; }
  feedDeg(side: N, wick: N, t: N) {
    const sd = side === 1 ? 0 : 1;
    let v = wick, vt = t, d = 1, go = true;
    while (go && d <= 2) {
      const base = (sd * 2 + d - 1) * 2;
      const p1 = this.sv[base]!, p2 = this.sv[base + 1]!, t1 = this.sdt[base]!;
      this.sv[base + 1] = p1; this.sdt[base + 1] = t1; this.sv[base] = v; this.sdt[base] = vt;
      let up = false;
      if (!na(p1) && !na(p2)) up = sd === 0 ? p1 > p2 && p1 >= v : p1 < p2 && p1 <= v;
      if (up) { this.setDeg(side, t1, d + 1); v = p1; vt = t1; d += 1; go = true; } else go = false;
    }
  }
  capSwings(maxN: N) {
    let again = true;
    while (again) {
      again = false;
      const sz = this.swWick.length;
      if (sz > maxN) {
        let md = 99;
        for (let i = 0; i <= sz - 1; i++) { const g = this.swDeg[i]!; if (g < md && this.swTs[i] === 0) md = g; }
        let far = 0, fd = -1;
        for (let i = 0; i <= sz - 1; i++) if (this.swDeg[i] === md && this.swTs[i] === 0) {
          const d = Math.min(Math.abs(this.swWick[i]! - this.close(0)), Math.abs(this.swBody[i]! - this.close(0)));
          if (d > fd) { fd = d; far = i; }
        }
        for (const a of [this.swWick, this.swBody, this.swSide, this.swTime, this.swDeg, this.swTs, this.swPair]) a.splice(far, 1);
        again = true;
      }
    }
  }
  setTs(origin: N, t: N) {
    for (let i = 0; i <= this.swWick.length - 1; i++) if (this.swTime[i] === t && this.swSide[i] === origin && this.swTs[i] === 0) {
      this.swTs[i] = 1;
      let pid = 0;
      if (this.lastTsOpen && this.lastTsSide === -origin) { pid = this.lastTsPair; this.lastTsOpen = false; }
      else { this.pairCnt = this.pairCnt + 1; pid = this.pairCnt; this.lastTsOpen = true; }
      this.lastTsSide = origin; this.lastTsPair = pid;
      this.swPair[i] = Math.min(pid, 9999);
    }
  }
  snapTo(side: N, wick: N, body: N) {
    if (this.swWick.length > 0 && this.inp.snapPct > 0) {
      const tol = wick * this.inp.snapPct / 100;
      for (let i = 0; i <= this.swWick.length - 1; i++) if (this.swSide[i] === side) {
        const ow = this.swWick[i]!;
        if ((side === 1 ? wick > ow : wick < ow) && Math.abs(ow - wick) <= tol) { this.swWick[i] = wick; this.swBody[i] = body; }
      }
    }
  }
  markTs(side: N, wick: N, t: N) {
    if (side === 1) {
      if (this.llT > 0 && wick > this.llRef) { this.setTs(-1, this.llT); this.llT = 0; }
      const hh = !na(this.pHiW) && wick > this.pHiW;
      if (hh) { this.hhT = t; this.hhRef = this.pLoW; }
      this.pHiW = wick;
    } else {
      if (this.hhT > 0 && wick < this.hhRef) { this.setTs(1, this.hhT); this.hhT = 0; }
      const ll = !na(this.pLoW) && wick < this.pLoW;
      if (ll) { this.llT = t; this.llRef = this.pHiW; }
      this.pLoW = wick;
    }
  }
  addSwing(side: N, wick: N, body: N, t: N) {
    this.snapTo(side, wick, body);
    this.swWick.push(wick); this.swBody.push(body); this.swSide.push(side); this.swTime.push(t); this.swDeg.push(1); this.swTs.push(0); this.swPair.push(0);
    this.markTs(side, wick, t);
    this.feedDeg(side, wick, t);
    if (this.swWick.length > this.inp.swingCap) this.capSwings(this.inp.swingCap);
  }
  pivot(f: (k: N) => N, sign: N): N { // ties: an older equal bar is fine, a newer one is not
    if (this.n < 2 * this.sn) return NaN;
    const p = f(this.sn) * sign;
    for (let j = 1; j <= this.sn; j++) if (f(this.sn + j) * sign > p || f(this.sn - j) * sign >= p) return NaN;
    return f(this.sn);
  }
  step() {
    const k = this.sn, ph = this.pivot(this.high, 1), pl = this.pivot(this.low, -1);
    if (!na(ph)) this.addSwing(1, ph, Math.max(this.open(k), this.close(k)), this.time(k));
    if (!na(pl)) this.addSwing(-1, pl, Math.min(this.open(k), this.close(k)), this.time(k));
  }
  gP(id: N): N { return id >= 0 ? (id % 2 === 1 ? this.swWick[Math.floor(id / 2)]! : this.swBody[Math.floor(id / 2)]!) : NaN; }
  gT(id: N): N { return id >= 0 ? this.swTime[Math.floor(id / 2)]! : NaN; }
  nearestLine(dir: N, e1: N, e2: N): N {
    let res = -1, bd = NaN, bg = 0;
    const x1 = this.gP(e1), x2 = this.gP(e2), close = this.close(0);
    for (let i = 0; i <= this.swWick.length - 1; i++) {
      const dg = this.swDeg[i]!;
      if (dg >= this.inp.degMin && (!this.inp.onlyOrig || this.swTs[i] === 1)) {
        const p = this.swBody[i]!, id = i * 2;
        let ok = id !== e1 && id !== e2 && (dir === 1 ? p > close : p <= close);
        if (ok && !na(x1) && Math.abs(p - x1) <= x1 * this.inp.mergePct / 100) ok = false;
        if (ok && !na(x2) && Math.abs(p - x2) <= x2 * this.inp.mergePct / 100) ok = false;
        if (ok) { const d = Math.abs(p - close); if (na(bd) || d < bd || (d === bd && dg > bg)) { bd = d; bg = dg; res = id; } }
      }
    }
    return res;
  }
  scan(p: N, t: N, sk: N, sd0: N): N {
    let kmax = -1;
    const lim = Math.min(this.n, 1400);
    for (let k = 0; k <= lim; k++) if (this.time(k) > t) kmax = k; else break;
    kmax -= sk;
    let tc = 0, fl = 0, tsf = 0;
    if (kmax >= 0) {
      let prevT = false, prevSd = sd0;
      for (let k = kmax; k >= 0; k--) {
        const tch = this.low(k) <= p && this.high(k) >= p;
        if (tch && !prevT) { tc += 1; tsf += 1; }
        prevT = tch;
        const sd2 = this.close(k) > p ? 1 : -1;
        if (prevSd !== 0 && sd2 !== prevSd) { fl += 1; tsf = 0; }
        prevSd = sd2;
      }
    }
    return Math.min(tc, 9) * 100 + Math.min(fl, 9) * 10 + Math.min(tsf, 9);
  }
  gC(id: N): N {
    if (id < 0) return NaN;
    const i = Math.floor(id / 2), ty = id % 2, p = ty === 1 ? this.swWick[i]! : this.swBody[i]!, fh = this.swSide[i] === 1 ? 1 : 0;
    const st = this.scan(p, this.swTime[i]!, this.sn, fh === 1 ? -1 : 1);
    let cd = this.swDeg[i]!;
    cd = cd * 2 + this.swTs[i]!; cd = cd * 2 + ty; cd = cd * 2 + fh; cd = cd * 1000 + st; cd = cd * 10000 + this.swPair[i]!;
    return cd;
  }
  ev(): { rows: [N, N, N][]; td: N } {
    const rows: [N, N, N][] = [];
    for (const dir of [1, -1]) {
      const a1 = this.nearestLine(dir, -1, -1), a2 = this.inp.maxPer >= 2 ? this.nearestLine(dir, a1, -1) : -1, a3 = this.inp.maxPer >= 3 ? this.nearestLine(dir, a1, a2) : -1;
      for (const a of [a1, a2, a3]) rows.push([this.gP(a), this.gC(a), this.gT(a)]);
    }
    return { rows, td: -this.lastTsSide };
  }
}

export interface Slot { on: boolean; tag: string; secs: N; n: N; bars: readonly Bar[]; closed: N }
interface Cand { src: N; tag: string; secs: N; dir: N; price: N; fromHigh: boolean; deg: N; trend: boolean; pair: N; touches: N; flips: N; sinceFlip: N; t: N; elig: boolean; extra: string; nm: N }

export function pine(slots: Slot[], now: N, close: N, digits: N, inp: Inputs) {
  const cands: Cand[] = [];
  const dirs = slots.map((s, src) => {
    if (!s.on) return 0;
    const e = new Engine(s.bars, s.n, inp);
    for (e.n = 0; e.n < s.bars.length; e.n++) if (e.n < s.closed && e.time(0) >= now - inp.lookback * s.secs) e.step();
    e.n = s.bars.length - 1;
    const { rows, td } = e.ev();
    rows.forEach(([price, code, t], i) => {
      if (na(price) || na(code) || na(t)) return;
      const pid = code % 10000, cc = Math.floor(code / 10000), st = cc % 1000;
      let q = Math.floor(cc / 1000);
      const fh = q % 2; q = Math.floor(q / 2); q = Math.floor(q / 2);
      const tsx = q % 2, deg = Math.floor(q / 2);
      cands.push({ src, tag: s.tag, secs: s.secs, dir: i < 3 ? 1 : -1, price, fromHigh: fh === 1, deg, trend: tsx === 1, pair: pid, touches: Math.floor(st / 100), flips: Math.floor((st % 100) / 10), sinceFlip: st % 10, t, elig: true, extra: '', nm: 0 });
    });
    return td;
  });
  for (const c of cands) if (c.trend) {
    let best = -1;
    for (let k = 0; k <= 6; k++) if (slots[k]!.on && slots[k]!.secs > c.secs && dirs[k] !== 0) if (best < 0 || slots[k]!.secs < slots[best]!.secs) best = k;
    if (best >= 0) { const dc = c.fromHigh ? -1 : 1; if (dirs[best] === -dc) c.trend = false; }
  }
  for (const c of cands) { c.elig = c.trend || !inp.onlyOrig; c.extra = ''; c.nm = 0; c.dir = c.price > close ? 1 : -1; }
  for (let a = 0; a < cands.length; a++) {
    const c = cands[a]!;
    if (c.elig) for (let b = 0; b < cands.length; b++) {
      const m = cands[b]!;
      if (b !== a && c.elig && m.elig && m.dir === c.dir && Math.abs(m.price - c.price) <= m.price * inp.mergePct / 100) {
        let mWins = m.secs > c.secs;
        if (m.secs === c.secs) mWins = m.deg > c.deg || (m.deg === c.deg && Math.abs(m.price - close) < Math.abs(c.price - close)) || (m.deg === c.deg && m.price === c.price && b < a);
        if (mWins) {
          c.elig = false;
          if (m.tag !== c.tag && !m.extra.includes('+' + c.tag)) { m.extra = m.extra + '+' + c.tag; m.nm += 1; }
          if (c.trend) m.trend = true;
        }
      }
    }
  }
  const keyA: N[] = [], idxA: N[] = [], pn = 12;
  const pick = (key: N, pref: N) => {
    const kp = keyA.indexOf(key);
    let ci = pref;
    if (kp >= 0) ci = idxA[kp]!;
    else { let tries = 0; while (idxA.includes(ci) && tries < pn) { ci = (ci + 1) % pn; tries += 1; } keyA.push(key); idxA.push(ci); }
    return ci;
  };
  if (inp.pairCol) for (const c of cands) if (c.elig && c.trend && c.pair > 0) pick(-(c.pair * 10 + c.src), (c.pair * 5 + c.src * 3) % pn);
  const out: { price: N; text: string; colorIndex: N; alp: N; dotted: boolean; width: N; t: N }[] = [];
  for (const c of cands) if (c.elig) {
    let r = '';
    if (c.trend && !inp.onlyOrig) r += ' TS';
    if (c.deg >= 2) r += c.deg >= 3 ? ' ◆◆' : ' ◆';
    if (c.flips > 0) r += ' ↻' + c.flips;
    if (c.touches > 0) r += ' T' + c.touches;
    if (c.flips > 0 && c.sinceFlip === 0) r += c.dir === -1 ? ' ▲FT' : ' ▼FT';
    if (c.extra !== '') r += ' ' + c.extra;
    let colorIndex = -c.deg;
    if (inp.pairCol) {
      const isPair = c.trend && c.pair > 0, ms = c.t * 1000;
      colorIndex = pick(isPair ? -(c.pair * 10 + c.src) : ms * 10 + c.src, isPair ? (c.pair * 5 + c.src * 3) % pn : (Math.floor(ms / 86400000) * 7 + c.src * 3) % pn);
    }
    let alp = c.secs >= 604800 ? 0 : c.secs >= 86400 ? 20 : c.secs >= 14400 ? 35 : c.secs >= 3600 ? 50 : 65;
    if (!c.trend) alp = Math.min(85, alp + 15);
    if (c.sinceFlip >= inp.fadeT || c.flips >= inp.fadeF) alp = Math.min(85, alp + (c.secs >= 604800 ? 20 : 45));
    let width = c.secs >= 86400 ? 2 : 1;
    if (c.nm >= 2) width = 2;
    out.push({ price: c.price, text: `${c.tag} ${c.price.toFixed(digits)}${r}`, colorIndex, alp, dotted: inp.dimTested && c.sinceFlip >= 1, width, t: c.t });
  }
  return out;
}
