// Drives the real HTTP service and the real price source against the fixture bridge.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server/app.ts';
import { Bridge } from '../server/bridge.ts';
import { ApiFailure, createRequest, type Request } from '../src/api.ts';
import type { MarketSource } from '../src/market.ts';
import type { Bar, BarsReply, Status, SymbolsReply, Tick } from '../shared/protocol.ts';
import { FixtureEa } from './fixture-ea.ts';

// The little of a browser that the price source needs.
Object.assign(globalThis, { window: globalThis, document: { hidden: false } });
const { MarketSource: Market } = await import('../src/market.ts');

let server: Server, url: string, request: Request, ea: FixtureEa, market: MarketSource, stops: (() => void)[];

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
  market = new Market('live', request);
  stops = [];
});
afterEach(async () => {
  for (const stop of stops) stop();
  ea.stop();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
const connected = async () => { await until(() => ea.lastReply.startsWith('OK'), 'bridge'); await market.connect(); };
/** Follows a market the way a chart does, and keeps its candles by their time. */
function follow(symbol: string, start: readonly Bar[] = [], tf: 'M1' | 'M5' = 'M1', interval = 40) {
  const bars = new Map(start.map((b) => [b[0], b])), rounds: Bar[][] = [];
  stops.push(market.follow(symbol, tf, (changed) => { rounds.push(changed); for (const b of changed) bars.set(b[0], b); }, interval));
  return { bars, rounds };
}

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
  const m15 = await request<BarsReply>('bars', 'live', { symbol: 'EURUSD.a', tf: 'M15', count: 5, opens: 1 });
  for (const tf of ['W1', 'MN1'] as const) {
    const [b] = (await request<BarsReply>('bars', 'live', { symbol: 'EURUSD.a', tf, count: 1 })).bars;
    assert.deepEqual(m15.opens[tf], { time: b![0], open: b![1] });
  }
});

test('a chart loads what it asks for, then only the forming candle is sent', async () => {
  const data = script(60_000, 700);
  ea.start(); await connected();
  const first = await market.candles('EURUSD.a', 'M1', { limit: 500 });
  assert.deepEqual(first, data.slice(-500));
  assert.equal(ea.sentBars, 500);
  const { bars, rounds } = follow('EURUSD.a', first);
  await until(() => rounds.length === 1, 'first update');
  const sent = ea.sentBars, jobs = ea.jobs.length;
  await until(() => ea.jobs.length >= jobs + 5, 'five updates');
  assert.ok(ea.sentBars - sent <= (ea.jobs.length - jobs) + 1, 'one bar per update');
  assert.equal(rounds.length, 1, 'a candle that did not change is not drawn again');

  // The forming candle changes in place.
  const last = data.at(-1)!;
  last[2] = 1.105; last[4] = 1.104; last[5] = 51;
  await until(() => bars.get(last[0])![4] === 1.104, 'forming update');
  assert.deepEqual(rounds.at(-1), [last]);

  // A new period: the old candle gets its final values and a new one starts.
  last[4] = 1.1042;
  data.push([last[0] + 60, 1.1042, 1.1042, 1.1042, 1.1042, 1]);
  await until(() => bars.size === 501, 'new candle');
  assert.equal(bars.get(last[0])![4], 1.1042);
});

test('older history continues where the loaded candles begin, and stops at the end', async () => {
  const data = script(1_767_000_000, 700);
  ea.start(); await connected();
  const bars = await market.getBars('EURUSD.a', '1', { limit: 500 });
  const older = await market.getBars('EURUSD.a', '1', { to: bars[0]!.time - 1, limit: 500 });
  assert.equal(older.length, 200);
  assert.ok([...older, ...bars].every((b, i, all) => i === 0 || b.time - all[i - 1]!.time === 60_000), 'no gap and no duplicate');
  assert.deepEqual(await market.getBars('EURUSD.a', '1', { to: older[0]!.time - 1, limit: 500 }), []);
  assert.equal(market.toBroker(older[0]!.time, 'M1'), data[0]![0], 'MT5 time survives the way there and back');
});

test('a market that is left behind is not updated any more', async () => {
  ea.start(); await connected();
  ea.delay = () => 60;
  const seen: string[] = [];
  for (const symbol of ['EURUSD.a', 'GBPUSD.a', 'EURUSD.a']) {
    let left = false;
    const stop = market.follow(symbol, 'M1', () => { if (left) seen.push(symbol); }, 40);
    await new Promise((r) => setTimeout(r, 20));
    stop();
    left = true;
  }
  stops.push(market.follow('USDJPY.a', 'M1', () => seen.push('USDJPY.a'), 40));
  await until(() => seen.length, 'an update');
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual([...new Set(seen)], ['USDJPY.a']);
});

test('a disconnect keeps the candles and the gap is filled afterwards', async () => {
  const data = script(60_000, 600);
  ea.start(); await connected();
  const { bars } = follow('EURUSD.a', await market.candles('EURUSD.a', 'M1', { limit: 500 }));
  await new Promise((r) => setTimeout(r, 150));
  ea.stop();
  await until(() => market.status?.bridge === 'lost', 'lost');
  assert.equal(bars.size, 500);

  // While away: the last known candle finished differently and 25 more were printed.
  data.at(-1)![4] = 1.1111;
  data[data.length - 3]![4] = 1.1222; // MT5 also corrected an earlier candle after it resynced
  const [last, earlier] = [data.at(-1)!, data[data.length - 3]!];
  for (let i = 0; i < 25; i++) data.push([data.at(-1)![0] + 60, 1.2, 1.2, 1.2, 1.2, 9]);
  const sent = ea.sentBars;
  ea.start();
  await until(() => bars.size === 525, 'catch up');
  assert.equal(bars.get(last[0])![4], 1.1111);
  assert.equal(bars.get(earlier[0])![4], 1.1222);
  assert.ok(ea.sentBars - sent < 60, 'only the missed bars were transferred');
  await until(() => market.status?.bridge === 'connected', 'healthy again');
});

test('MT5 that still downloads history says so', async () => {
  ea.start(); await connected();
  ea.failWith = '4401';
  await assert.rejects(market.candles('EURUSD.a', 'M15', { limit: 500 }), /still downloading/);
  assert.equal(market.status?.bridge, 'connected');
  ea.failWith = null;
  assert.equal((await market.candles('EURUSD.a', 'M15', { limit: 500 })).length, 500);
});

test('a quiet market is not a disconnect', async () => {
  const quiet: Tick = { symbol: 'EURUSD.a', bid: 1.1, ask: 1.1002, timeMsc: 1_000_000, digits: 5 };
  ea.readTick = () => quiet;
  ea.start(); await connected();
  const { rounds } = follow('EURUSD.a');
  await until(() => rounds.length, 'candles');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(market.status!.bridge, 'connected');
  assert.equal(market.quote('EURUSD.a')!.timeMsc, 1_000_000);
});

test('a listener may start to follow another market', async () => {
  ea.start(); await connected();
  let inside = 0;
  const { rounds } = follow('EURUSD.a');
  await until(() => rounds.length, 'a first price');
  const again = () => { if (inside++ < 3) stops.push(market.watch('EURUSD.a', again)); };
  stops.push(market.watch('EURUSD.a', again));
  assert.equal(inside, 0, 'the known price arrives after watch() has returned');
  await until(() => inside === 4, 'each listener once');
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
  const names = [...ea.symbols.keys()].slice(0, 15), updates = new Map<string, number>();
  const plain = market.request;
  // Counts the answers of each chart.
  (market as { request: Request }).request = (async (path: string, source: 'live', params: Record<string, string>, signal?: AbortSignal) => {
    const reply = await plain(path, source, params, signal);
    updates.set(params.symbol!, (updates.get(params.symbol!) ?? 0) + 1);
    return reply;
  }) as Request;
  for (const symbol of [...names, 'NOPE']) follow(symbol, [], 'M5', 250);
  await until(() => names.every((n) => (updates.get(n) ?? 0) >= 1), 'every chart to load');
  await new Promise((r) => setTimeout(r, 300));
  const before = new Map(updates), started = Date.now();
  await until(() => names.every((n) => updates.get(n)! >= before.get(n)! + 6), 'six rounds of updates');
  assert.ok(Date.now() - started < 2600, `six rounds took ${Date.now() - started} ms`);
  assert.equal(updates.get('NOPE'), undefined);
});
