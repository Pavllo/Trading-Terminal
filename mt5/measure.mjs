// How fast candles come from MetaTrader 5 on this computer: node mt5/measure.mjs, while Pulse Charts and MT5 run. It only reads.
const base = `http://127.0.0.1:${process.env.PULSE_PORT ?? 8424}/api`;
const get = async (path, params = {}) => {
  const query = new URLSearchParams({ source: 'live' });
  for (const [k, v] of Object.entries(params)) for (const one of [v].flat()) query.append(k, String(one));
  const at = performance.now(), res = await fetch(`${base}/${path}?${query}`), body = await res.json();
  if (!res.ok) throw new Error(`${path} ${JSON.stringify(params)}: ${body.message}`);
  return { ms: performance.now() - at, body };
};
const show = (name, times) => {
  const t = [...times].sort((a, b) => a - b), at = (p) => t[Math.min(t.length - 1, Math.floor(t.length * p))].toFixed(1);
  console.log(`${name}: median ${at(0.5)} ms, 95% within ${at(0.95)} ms, slowest ${at(1)} ms (${t.length} requests)`);
};
const many = async (n, run) => { const out = []; for (let i = 0; i < n; i++) out.push((await run()).ms); return out; };

const { body: status } = await get('status');
console.log(`bridge ${status.bridge}, PulseBridge ${status.ea}, connected to the broker: ${status.broker?.connected}, clock UTC${status.offset >= 0 ? '+' : ''}${status.offset / 3600}`);
const { ms, body: { symbols } } = await get('symbols');
console.log(`${symbols.length} symbols in ${ms.toFixed(0)} ms`);
const symbol = process.argv[2] ?? symbols.find((s) => /^EURUSD/.test(s.name))?.name ?? symbols[0].name;
for (const tf of ['M15', 'M1', 'H1', 'D1']) {
  const first = await get('bars', { symbol, tf, count: 500, opens: 1 }), again = await get('bars', { symbol, tf, count: 500, opens: 1 });
  const { bars } = first.body, day = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
  console.log(`${symbol} ${tf}: ${bars.length} candles, first time ${first.ms.toFixed(0)} ms, again ${again.ms.toFixed(0)} ms; ${day(bars[0][0])} to ${day(bars.at(-1)[0])} broker time, last close ${bars.at(-1)[4]}`);
}
const { ms: older, body: page } = await get('bars', { symbol, tf: 'M15', count: 5000 });
console.log(`${page.bars.length} M15 candles at once: ${older.toFixed(0)} ms`);
const since = page.bars.at(-1)[0];
show('one chart update', await many(200, () => get('bars', { symbol, tf: 'M15', since })));
const tfs = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'], names = [symbol, symbols.find((s) => /^XAUUSD/.test(s.name))?.name ?? symbol];
const charts = [];
for (const name of names) for (const tf of tfs) charts.push([name, tf, (await get('bars', { symbol: name, tf, count: 500 })).body.bars.at(-1)?.[0] ?? 0].join('\t'));
show('sixteen charts updated together', await many(50, () => get('updates', { chart: charts })));
