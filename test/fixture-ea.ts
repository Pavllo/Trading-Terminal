// A stand-in for MT5 plus PulseBridge.mq5. It speaks the same protocol over HTTP, so the service and
// the browser cannot tell the difference. Run `npm run fixture` to use the live path without MT5.
import { pathToFileURL } from 'node:url';
import type { Bar, SymbolInfo, Tick, Timeframe } from '../shared/protocol.ts';
import { CROSSES, MAJORS } from '../shared/markets.ts';
import { ruleOffset } from '../shared/time.ts';
import { demoBars, demoBook, demoTick, demoTicks, openTime, periodOpen, type DemoMarket } from '../server/demo.ts';

const contract = (name: string, m: DemoMarket, extra: Partial<SymbolInfo> = {}): [string, { m: DemoMarket; info: SymbolInfo }] => [
  name,
  { m, info: { name, base: m.base, profit: m.quote, calcMode: 0, tradeMode: 4, digits: m.digits, description: `${m.base} vs ${m.quote}`, path: `Forex\\${name}`, contract: 100_000, lotStep: 0.01, ...extra } },
];

/** A broker with a ".a" suffix, two GBP/USD contracts, no NZD/CHF, gold, a share called GOLD, and Nasdaq. */
export function fixtureSymbols(): Map<string, { m: DemoMarket; info: SymbolInfo }> {
  const list = [...MAJORS, ...CROSSES].filter((p) => p.id !== 'NZDCHF')
    .map((p) => contract(`${p.id}.a`, { base: p.base, quote: p.quote, digits: p.quote === 'JPY' ? 3 : 5 }));
  return new Map([
    ...list,
    contract('GBPUSD.raw', { base: 'GBP', quote: 'USD', digits: 5 }, { description: 'GBP vs USD, raw spread' }),
    contract('XAUUSD.a', { base: 'XAU', quote: 'USD', digits: 2 }, { calcMode: 2, description: 'Gold vs US Dollar', path: 'Metals\\XAUUSD.a', contract: 100 }),
    contract('GOLD', { base: 'USD', quote: 'USD', digits: 2 }, { calcMode: 32, description: 'Barrick Gold Corp', path: 'Stocks\\GOLD', contract: 1 }),
    contract('USTEC', { base: 'NDX', quote: 'USD', digits: 1 }, { base: 'USD', calcMode: 3, description: 'US Tech 100 Index', path: 'Indices\\USTEC', contract: 1 }),
  ]);
}

/** A deposit and forty invented trades over the last three months. */
function pastDeals(now: number): (string | number)[][] {
  const deals: (string | number)[][] = [[1, 0, now - 100 * 86400, 2, 0, '', 0, 0, 0, 0, 100000, 0, 0, 'Deposit']];
  for (let i = 0; i < 40; i++) {
    const at = now - (95 - i * 2.3) * 86400, buy = i % 3 !== 0, won = (i * 7) % 5 > 1, lots = [0.5, 1, 0.3][i % 3]!, entry = 1.08 + (i % 11) * 0.0011, move = (won ? 0.0024 : -0.0017) * (1 + (i % 4) * 0.2) * (buy ? 1 : -1);
    const profit = Math.round(move * (buy ? 1 : -1) * lots * 1e5 * 100) / 100, sl = entry - (buy ? 1 : -1) * 0.002, tp = entry + (buy ? 1 : -1) * 0.004;
    deals.push([100 + i * 2, 900 + i, Math.floor(at), buy ? 0 : 1, 0, i % 4 ? 'EURUSD.a' : 'GBPUSD.a', lots, entry.toFixed(5), -1.5, 0, 0, sl.toFixed(5), tp.toFixed(5), '']);
    deals.push([101 + i * 2, 900 + i, Math.floor(at + 5400 * (1 + (i % 9))), buy ? 1 : 0, 1, i % 4 ? 'EURUSD.a' : 'GBPUSD.a', lots, (entry + move).toFixed(5), -1.5, i % 9 > 6 ? -2.1 : 0, profit, sl.toFixed(5), tp.toFixed(5), '']);
  }
  return deals;
}

export class FixtureEa {
  url: string;
  session = '1001';
  server = 'Fixture-Live';
  connected = true;
  symbols = fixtureSymbols();
  /** Broker clock in seconds. Tests replace it to step through time. */
  now: () => number = () => { const utc = Date.now() / 1000; return utc + ruleOffset({ kind: 'ny' }, utc); };
  /** Bars MT5 "knows". Tests replace it to script exact candles. */
  readBars: (m: DemoMarket, symbol: string, tf: Timeframe, pick: { before?: number; since?: number; count: number }) => Bar[] =
    (m, _s, tf, pick) => demoBars(m, tf, this.now(), pick);
  readTick: (m: DemoMarket, symbol: string) => Tick = (m, symbol) => demoTick(m, symbol, this.now());
  /** Artificial delay before answering, to test late responses. */
  delay: (job: string[]) => number = () => 0;
  /** Pause between polls. The real EA uses a 100 ms timer. */
  pace = 5;
  failWith: string | null = null;
  version = '1.30';
  /** Deals of the account, as the EA would send them, without the leading "D". */
  deals: (string | number)[][] = pastDeals(Math.floor(Date.now() / 1000));
  jobs: string[][] = [];
  sentBars = 0;
  lastReply = '';
  private stopper: AbortController | null = null;
  private outbox = '';

  constructor(url: string) { this.url = url; }

  start(): void {
    if (this.stopper) return;
    const stopper = (this.stopper = new AbortController());
    void (async () => {
      while (!stopper.signal.aborted) {
        const ok = await this.exchange(stopper.signal).catch(() => false);
        await new Promise((r) => setTimeout(r, ok ? this.pace : 200));
      }
    })();
  }
  stop(): void {
    this.stopper?.abort();
    this.stopper = null;
    this.outbox = '';
  }

  async exchange(signal?: AbortSignal): Promise<boolean> {
    const head = ['PULSE', '1', this.session, this.server, 'Fixture Markets Ltd', this.connected ? 1 : 0, Math.floor(this.now()), this.version, 0].join('\t');
    const body = `${head}\n${this.outbox}`;
    this.outbox = '';
    const res = await fetch(`${this.url}/bridge`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Pulse-Bridge': '1' }, body, signal: signal ?? null });
    this.lastReply = await res.text();
    const [first, ...lines] = this.lastReply.split('\n');
    if (first !== 'OK') return false;
    for (const line of lines.filter(Boolean)) {
      const f = line.split('\t');
      this.jobs.push(f);
      const wait = this.delay(f);
      if (wait) await new Promise((r) => setTimeout(r, wait));
      this.outbox += this.answer(f);
    }
    return true;
  }

  private answer(f: string[]): string {
    const [id, command, symbol = '', tf = 'M1', mode, time, count, wantTick, wantOpens] = f;
    if (this.failWith) return `FAIL\t${id}\t${this.failWith}\t\n`;
    const rows: string[] = [];
    if (command === 'SYMBOLS') {
      for (const { info: s } of this.symbols.values()) rows.push(['S', s.name, s.base, s.profit, s.calcMode, s.tradeMode, s.digits, s.description, s.path, s.contract, s.lotStep].join('\t'));
    } else if (command === 'QUOTES') {
      for (const s of f.slice(2)) if (this.symbols.has(s)) rows.push(this.tickRow(s));
    } else if (command === 'BOOK') {
      const known = this.symbols.get(symbol);
      if (!known) return `FAIL\t${id}\tSYMBOL\t${symbol}\n`;
      rows.push(this.tickRow(symbol));
      // Gold has no depth here, as at many brokers.
      if (known.m.base !== 'XAU') for (const l of demoBook(known.m, symbol, this.now())) rows.push(['K', l.side, l.price.toFixed(known.m.digits), l.volume.toFixed(2)].join('\t'));
    } else if (command === 'TICKS') {
      const { ticks, complete } = demoTicks(this.symbols.get(symbol)!.m, symbol, Number(tf), Math.min(Number(mode), this.now() * 1000));
      rows.push(`I\t${complete ? 1 : 0}`, ...ticks.map((t) => ['X', ...t].join('\t')));
    } else if (command === 'DEALS') {
      rows.push('A\t5001\tUSD\t101250.40\t101250.40', ...this.deals.map((d) => ['D', ...d].join('\t')));
    } else if (command === 'BARS') {
      const known = this.symbols.get(symbol);
      if (!known) return `FAIL\t${id}\tSYMBOL\t${symbol}\n`;
      const { m } = known;
      const pick = mode === 'since' ? { since: Number(time), count: 5000 } : mode === 'before' ? { before: Number(time), count: Number(count) } : { count: Number(count) };
      const bars = this.readBars(m, symbol, tf as Timeframe, pick);
      this.sentBars += bars.length;
      rows.push(`I\t${m.digits}\t1`);
      for (const [t, ...ohlcv] of bars) rows.push(['B', t, ...ohlcv.slice(0, 4).map((v) => v.toFixed(m.digits)), ohlcv[4]].join('\t'));
      if (wantTick === '1') rows.push(this.tickRow(symbol));
      if (wantOpens === '1') for (const p of ['W1', 'MN1'] as const) {
        const o = periodOpen(m, p, this.now());
        rows.push(`O\t${p}\t${o.time}\t${o.open.toFixed(m.digits)}`);
      }
    }
    return [`BEGIN\t${id}`, ...rows, `END\t${id}`, ''].join('\n');
  }
  private tickRow(symbol: string): string {
    const { m } = this.symbols.get(symbol)!;
    const t = this.readTick(m, symbol);
    return ['T', symbol, t.bid.toFixed(m.digits), t.ask.toFixed(m.digits), t.timeMsc, m.digits].join('\t');
  }
}

export { openTime };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.argv[2] ?? 'http://127.0.0.1:8424';
  const ea = new FixtureEa(url);
  ea.pace = 100;
  ea.start();
  console.log(`Fixture bridge is feeding simulated prices to ${url}. This is not market data. Press Ctrl+C to stop.`);
}
