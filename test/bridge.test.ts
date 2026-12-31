// Drives the real HTTP service and the real chart feed against the fixture bridge.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server/app.ts';
import { Bridge } from '../server/bridge.ts';
import { ApiFailure, createRequest, pooled, type Request } from '../src/api.ts';
import { ChartFeed, FIRST_LOAD } from '../src/feed.ts';
import type { Bar, BarsReply, Status, SymbolsReply, Tick } from '../shared/protocol.ts';
import { FixtureEa } from './fixture-ea.ts';

let server: Server, url: string, request: Request, ea: FixtureEa, feed: ChartFeed;
let log: { change: string; n: number; symbolLast: number; length: number }[];
let status: Status | null, problem: string | null, lastReply: BarsReply | null, bars: readonly Bar[];

const until = async (check: () => unknown, what: string, ms = 4000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`Timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

beforeEach(async () => {
  server = createApp({ bridge: new Bridge({ holdMs: 60, lostMs: 300, jobMs: 2500 }) });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  request = createRequest(url);
  ea = new FixtureEa(url);
  log = []; status = null; problem = null; lastReply = null; bars = [];
  feed = new ChartFeed(pooled(request), {
    bars: (b, change, n) => { bars = b; log.push({ change, n, symbolLast: b.at(-1)?.[4] ?? 0, length: b.length }); },
    reply: (r) => { lastReply = r; },
    status: (s) => { status = s; },
    problem: (p) => { problem = p; },
  }, undefined, { interval: 40 });
});
afterEach(async () => {
  feed.stop();
  ea.stop();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
const connected = () => until(async () => false || ea.lastReply.startsWith('OK'), 'bridge');

/** A scripted M1 market the test can step through. */
function script(start: number, count: number) {
  const data: Bar[] = Array.from({ length: count }, (_, i) => [start + i * 60, 1.1, 1.101, 1.099, 1.1005, 50]);
  ea.readBars = (_m, _s, _tf, pick) =>
    pick.since !== undefined ? data.filter((b) => b[0] >= pick.since!)
      : pick.before !== undefined ? data.filter((b) => b[0] <= pick.before!).slice(-pick.count)
      : data.slice(-pick.count);
  return data;
}

test('without MT5 the service says so and offers no candles', async () => {
  const s = await request<Status>('status', 'live', {});
  assert.equal(s.bridge, 'waiting');
  await assert.rejects(request('bars', 'live', { symbol: 'EURUSD', tf: 'M15' }), (e: ApiFailure) => e.kind === 'offline');
});

test('broker symbols, suffix and digits survive the protocol', async () => {
  ea.start(); await connected();
  const { symbols } = await request<SymbolsReply>('symbols', 'live', {});
  assert.ok(symbols.some((s) => s.name === 'GBPUSD.raw'));
  const jpy = await request<BarsReply>('bars', 'live', { symbol: 'USDJPY.a', tf: 'H1', count: 20 });
  assert.equal(jpy.digits, 3);
  assert.equal(jpy.bars.length, 20);
  const expected = ea.readBars(ea.symbols.get('USDJPY.a')!.m, 'USDJPY.a', 'H1', { count: 20 });
  assert.deepEqual(jpy.bars.slice(0, 19), expected.slice(0, 19));
  assert.match(String(jpy.bars[0]![1]), /^\d+\.\d{1,3}$/);
  assert.equal(jpy.tick!.symbol, 'USDJPY.a');
});

test('daily, weekly and monthly candles keep broker boundaries', async () => {
  ea.start(); await connected();
  for (const [tf, ok] of [
    ['D1', (d: Date) => d.getUTCHours() === 0 && d.getUTCDay() >= 1 && d.getUTCDay() <= 5],
    ['W1', (d: Date) => d.getUTCDay() === 0], ['MN1', (d: Date) => d.getUTCDate() === 1],
  ] as const) {
    const r = await request<BarsReply>('bars', 'live', { symbol: 'EURUSD.a', tf, count: 30 });
    assert.ok(r.bars.every((b) => ok(new Date(b[0] * 1000))), tf);
  }
});

test('weekly and monthly opens come from W1 and MN1 while viewing M15', async () => {
  ea.start(); await connected();
  feed.wantOpens = true;
  feed.open({ source: 'live', symbol: 'EURUSD.a', tf: 'M15' });
  await until(() => lastReply?.opens.W1, 'opens');
  for (const tf of ['W1', 'MN1'] as const) {
    const [b] = (await request<BarsReply>('bars', 'live', { symbol: 'EURUSD.a', tf, count: 1 })).bars;
    assert.deepEqual(lastReply!.opens[tf], { time: b![0], open: b![1] });
  }
});

test('first load is 500 candles, then only the forming candle is sent', async () => {
  const data = script(60_000, 700);
  ea.start(); await connected();
  feed.open({ source: 'live', symbol: 'EURUSD.a', tf: 'M1' });
  await until(() => bars.length === FIRST_LOAD, 'first load');
  assert.equal(ea.sentBars, 500);
  const sent = ea.sentBars, jobs = ea.jobs.length;
  await until(() => ea.jobs.length >= jobs + 5, 'five updates');
  assert.ok(ea.sentBars - sent <= (ea.jobs.length - jobs) + 1, 'one bar per update');

  // The forming candle changes in place.
  const last = data.at(-1)!;
  last[2] = 1.105; last[4] = 1.104; last[5] = 51;
  await until(() => bars.at(-1)![4] === 1.104, 'forming update');
  assert.equal(bars.length, 500);
  assert.deepEqual(log.at(-1), { change: 'update', n: 499, symbolLast: 1.104, length: 500 });

  // A new period: the old candle gets its final values and a new one starts.
  last[4] = 1.1042;
  data.push([last[0] + 60, 1.1042, 1.1042, 1.1042, 1.1042, 1]);
  await until(() => bars.length === 501, 'new candle');
  assert.equal(bars[499]![4], 1.1042);
  assert.equal(bars[500]![0], last[0] + 60);
});

test('older history is added in front on demand and stops at the end', async () => {
  script(60_000, 700);
  ea.start(); await connected();
  feed.open({ source: 'live', symbol: 'EURUSD.a', tf: 'M1' });
  await until(() => bars.length === 500, 'first load');
  await feed.loadOlder();
  assert.equal(bars.length, 700);
  assert.deepEqual(log.filter((l) => l.change === 'older').map((l) => l.n), [200]);
  assert.ok(bars.every((b, i) => i === 0 || b[0] - bars[i - 1]![0] === 60), 'no gap and no duplicate');
  await feed.loadOlder();
  assert.equal(bars.length, 700);
});

test('rapid switching ignores late answers', async () => {
  ea.start(); await connected();
  ea.delay = (job) => (job[1] === 'BARS' && job[2] === 'EURUSD.a' ? 250 : 20);
  const names = ['EURUSD.a', 'GBPUSD.a', 'USDJPY.a', 'AUDUSD.a', 'EURUSD.a', 'USDJPY.a'];
  for (const symbol of names) {
    feed.open({ source: 'live', symbol, tf: 'M15' });
    await new Promise((r) => setTimeout(r, 15));
  }
  await until(() => bars.length === 500, 'final chart');
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(bars.every((b) => b[4] > 80), 'only USD/JPY prices remain');
  assert.equal(lastReply!.symbol, 'USDJPY.a');
  assert.ok(ea.jobs.filter((j) => j[1] === 'BARS' && !['EURUSD.a', 'USDJPY.a'].includes(j[2]!)).length <= 1, 'abandoned requests never reach MT5');
});

test('a disconnect keeps the candles and the gap is filled afterwards', async () => {
  const data = script(60_000, 600);
  ea.start(); await connected();
  feed.open({ source: 'live', symbol: 'EURUSD.a', tf: 'M1' });
  await until(() => bars.length === 500, 'first load');
  ea.stop();
  await until(() => status?.bridge === 'lost' && /not connected/.test(problem ?? ''), 'lost');
  assert.equal(bars.length, 500);

  // While away: the last known candle finished differently and 25 more were printed.
  data.at(-1)![4] = 1.1111;
  data[data.length - 3]![4] = 1.1222; // MT5 also corrected an earlier candle after it resynced
  for (let i = 0; i < 25; i++) data.push([data.at(-1)![0] + 60, 1.2, 1.2, 1.2, 1.2, 9]);
  const sent = ea.sentBars;
  ea.start();
  await until(() => bars.length === 525, 'catch up');
  assert.equal(bars[499]![4], 1.1111);
  assert.equal(bars[497]![4], 1.1222);
  assert.ok(bars.every((b, i) => i === 0 || b[0] - bars[i - 1]![0] === 60));
  assert.ok(ea.sentBars - sent < 60, 'only the missed bars were transferred');
  await until(() => status?.bridge === 'connected' && problem === null, 'healthy again');
});

test('MT5 without history reports a problem instead of an empty chart', async () => {
  ea.start(); await connected();
  ea.failWith = '4401';
  feed.open({ source: 'live', symbol: 'EURUSD.a', tf: 'M15' });
  await until(() => /still downloading/.test(problem ?? ''), 'message');
  assert.equal(status?.bridge, 'connected');
  ea.failWith = null;
  await until(() => bars.length === 500, 'recovers by itself');
});

test('a quiet market is not a disconnect', async () => {
  const quiet: Tick = { symbol: 'EURUSD.a', bid: 1.1, ask: 1.1002, timeMsc: 1_000_000, digits: 5 };
  ea.readTick = () => quiet;
  ea.start(); await connected();
  feed.open({ source: 'live', symbol: 'EURUSD.a', tf: 'M15' });
  await until(() => lastReply, 'reply');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(status!.bridge, 'connected');
  assert.equal(lastReply!.tick!.timeMsc, 1_000_000);
});

test('a second terminal has to wait, web pages cannot post, and foreign hosts are refused', async () => {
  ea.start(); await connected();
  const other = new FixtureEa(url);
  other.session = '2002';
  await other.exchange();
  assert.equal(other.lastReply, 'WAIT\n');
  assert.equal((await fetch(`${url}/bridge`, { method: 'POST', body: 'PULSE\t1\tx' })).status, 403);
  const { request: raw } = await import('node:http');
  const code = await new Promise((r) => raw(`${url}/api/status`, { headers: { Host: 'evil.example' } }, (res) => { res.resume(); r(res.statusCode); }).end());
  assert.equal(code, 403);
});

test('demo data never appears unless it is requested', async () => {
  const demo = await request<BarsReply>('bars', 'demo', { symbol: 'EURUSD', tf: 'M15', count: 5 });
  assert.equal(demo.status.source, 'demo');
  await assert.rejects(request('bars', 'live', { symbol: 'EURUSD', tf: 'M15', count: 5 }));
});

test('sixteen charts update together at the pace of the real EA, and a bad one does not stop the rest', async () => {
  ea.pace = 100;
  ea.start(); await connected();
  const shared = pooled(request);
  const names = [...ea.symbols.keys()].slice(0, 15);
  const updates = new Map<string, number>(), problems = new Map<string, string | null>();
  const feeds = [...names, 'NOPE'].map((symbol) => {
    const f = new ChartFeed(shared, {
      bars() {}, status() {}, reply: () => updates.set(symbol, (updates.get(symbol) ?? 0) + 1), problem: (m) => problems.set(symbol, m),
    }, undefined, { interval: 250 });
    f.open({ source: 'live', symbol, tf: 'M5' });
    return f;
  });
  try {
    await until(() => names.every((n) => (updates.get(n) ?? 0) >= 1), 'every chart to load');
    await new Promise((r) => setTimeout(r, 300));
    const before = new Map(updates), started = Date.now();
    await until(() => names.every((n) => updates.get(n)! >= before.get(n)! + 6), 'six rounds of updates');
    assert.ok(Date.now() - started < 2600, `six rounds took ${Date.now() - started} ms`);
    assert.match(problems.get('NOPE') ?? '', /does not provide NOPE/);
    assert.ok(names.every((n) => problems.get(n) === null));
  } finally {
    for (const f of feeds) f.stop();
  }
});
