// Carries out what the Quant chat and connected agents ask for. See shared/tools.ts for the list.
import { TOOLS, mistake, type ToolReply } from '../shared/tools.ts';
import type { Condition } from '../shared/alerts.ts';
import { toMt5 } from '../shared/frames.ts';
import { isDateBased } from '../shared/protocol.ts';
import { addAlert } from './alerts.ts';
import { app, plain } from './app.ts';
import { wholePicture } from './capture.ts';
import { closedSince } from './journal.ts';
import { outcomeOf, runFor, type Outcome } from './pine.ts';
import { barsOf, lastTwo, nameOf, plotsOf } from './series.ts';
import { practiceAccount } from './trade.ts';

type Point = { time: string; price: number };
const iso = (ms: number, tf = '15') => { const f = toMt5(tf), t = new Date(ms).toISOString(); return f && isDateBased(f) ? t.slice(0, 10) : `${t.slice(0, 16)}Z`; };
const market = (symbol: unknown) => {
  const text = symbol === undefined ? app.symbol : String(symbol).toUpperCase().replace(/[^A-Z0-9.#_-]/g, ''), i = app.market.find(text) ?? [...app.market.instruments.values()].find((x) => x.name.toUpperCase() === text);
  if (!i) throw new Error(`There is no market ${String(symbol)}. Try search_markets.`);
  return i;
};
const short = (v: number | null) => (v === null ? null : Number(v.toPrecision(7)));

/** One line that goes along with every message of the person. */
export function note(): string {
  const c = app.cell, i = app.market.find(plain(c.symbol)), q = app.market.quote(plain(c.symbol)), others = app.ws.cells().filter((x) => x.id !== c.id).map((x) => `${plain(x.symbol)} ${toMt5(x.timeframe)}`);
  return `Active chart: ${i?.name ?? c.symbol} ${toMt5(c.timeframe)}, ${app.market.source === 'demo' ? 'demo (simulated) prices' : 'live prices from MT5'}${q ? `, bid ${q.bid}, ask ${q.ask}` : ''}, ${iso(Date.now())}${app.ws.replay.state.active ? ', bar replay is on' : ''}.${others.length ? ` Also open: ${others.join(', ')}.` : ''}`;
}
/** The charts as a PNG in base64, no larger than Claude can use. */
export async function picture(from?: HTMLCanvasElement): Promise<string> {
  const whole = from ?? (await wholePicture()), k = Math.min(1, 1568 / Math.max(whole.width, whole.height)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(whole.width * k));
  c.height = Math.max(1, Math.round(whole.height * k));
  const x = c.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(whole, 0, 0, c.width, c.height);
  return c.toDataURL('image/png').split(',')[1]!;
}
function charts() {
  return app.ws.cells().map((c) => {
    const symbol = plain(c.symbol), q = app.market.quote(symbol), bars = barsOf(c.chart), range = c.chart.getVisibleRange(), seen = range ? bars.filter((b) => b.time >= range.from && b.time <= range.to) : [];
    return {
      active: c.id === app.cell.id, symbol, name: app.market.find(symbol)?.name, timeframe: c.timeframe, style: c.priceStyle, loadedCandles: bars.length, bid: q?.bid, ask: q?.ask,
      ...(seen.length && { visible: { from: iso(seen[0]!.time, c.timeframe), to: iso(seen.at(-1)!.time, c.timeframe), candles: seen.length, high: Math.max(...seen.map((b) => b.high)), low: Math.min(...seen.map((b) => b.low)) } }),
      indicators: c.chart.indicators().map((h) => ({ id: h.id, name: nameOf(h), type: h.nativeType ?? 'pine', visible: h.visible, values: Object.fromEntries(plotsOf(c.chart, h.id).slice(0, 12).map((p) => [p.title, short(lastTwo(p)[0])])) })),
      drawings: (c.chart.drawings.toJSON() as unknown as { drawings: { id: string; type: string; anchors: { time: number; price: number }[]; text?: { value?: string } }[] }).drawings.slice(0, 80).map((d) => ({ id: d.id, type: d.type, points: d.anchors.map((a) => ({ time: iso(a.time, c.timeframe), price: short(a.price) })), ...(d.text?.value && { text: d.text.value }) })),
    };
  });
}
const result = (o: Outcome) => JSON.stringify({
  name: o.name, onChart: o.onChart, error: o.problem, ...(Object.keys(o.plots).length && { newestValues: Object.fromEntries(Object.entries(o.plots).slice(0, 20).map(([k, v]) => [k, short(v)])) }),
  ...(o.report && { backtest: { market: o.report.symbol, timeframe: o.report.timeframe, currency: app.market.find(o.report.symbol)?.info.profit, ...Object.fromEntries(Object.entries(o.report.state).map(([k, v]) => [k, typeof v === 'number' ? short(v) : v])), closedTrades: o.report.trades.filter((t) => !t.open).length, lastTrades: o.report.trades.filter((t) => !t.open).slice(-10).map((t) => ({ side: t.side, in: iso(t.entry.time), at: t.entry.price, out: t.exit && iso(t.exit.time), exit: t.exit?.price, result: short(t.pnl ?? null) })) } }),
});
const TYPES: Record<string, [type: string, points: number]> = { 'horizontal line': ['hline', 1], 'vertical line': ['vline', 1], text: ['text', 1], 'trend line': ['trendline', 2], ray: ['ray', 2], box: ['box', 2], arrow: ['arrow', 2], 'fib retracement': ['fibretracement', 2] };

const WORK: Record<string, (input: never) => Promise<ToolReply> | ToolReply> = {
  get_chart: () => ({ text: JSON.stringify({ source: app.market.source, charts: charts() }) }),
  async get_candles({ symbol, timeframe, count }: { symbol?: string; timeframe?: string; count: number }) {
    const i = market(symbol), tf = timeframe ?? app.cell.timeframe, bars = await app.market.getBars(i.id, tf, { limit: count });
    return { text: `${i.name} ${toMt5(tf)}, ${bars.length} candles, ${app.market.source === 'demo' ? 'simulated' : 'from MT5'}\ntime,open,high,low,close,ticks\n${bars.map((b) => [iso(b.time, tf), b.open, b.high, b.low, b.close, b.volume].join(',')).join('\n')}` };
  },
  take_picture: async () => ({ text: 'The charts right now:', image: await picture() }),
  search_markets({ query }: { query: string }) {
    const words = query.toUpperCase().replaceAll('/', '').split(/\s+/).filter(Boolean), found = [...app.market.instruments.values()].filter((i) => { const t = `${i.id} ${i.name} ${i.kind} ${i.info.description}`.toUpperCase(); return words.every((w) => t.includes(w)); });
    return { text: JSON.stringify({ found: found.length, markets: found.slice(0, 60).map((i) => ({ symbol: i.id, name: i.name, kind: i.kind, description: i.info.description })) }) };
  },
  search_indicators({ query }: { query: string }) {
    const q = query.toLowerCase(), all = app.cell.nativeCatalog.filter((c) => c.supported && `${c.type} ${c.title}`.toLowerCase().includes(q));
    return { text: JSON.stringify(all.map((c) => ({ type: c.type, name: c.title, ...(c.present && { onChart: true }) }))) };
  },
  async set_chart({ symbol, timeframe }: { symbol?: string; timeframe?: string }) {
    const c = app.cell;
    if (symbol !== undefined) c.setSymbol(market(symbol).id);
    if (timeframe !== undefined) c.setTimeframe(timeframe);
    for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 200)); if (barsOf(c.chart).length && plain(c.chart.market.symbol ?? '') === plain(c.symbol)) break; }
    return { text: note() };
  },
  add_indicator({ type }: { type: string }) {
    const c = app.cell, known = c.nativeCatalog.find((n) => n.type === type);
    if (!known?.supported) throw new Error(`There is no indicator of type ${type}. Try search_indicators.`);
    const before = new Set(c.chart.indicators().map((h) => h.id));
    c.addNative(type);
    return { text: JSON.stringify({ added: known.title, id: c.chart.indicators().find((h) => !before.has(h.id))?.id }) };
  },
  remove_indicator({ id }: { id: string }) {
    const h = app.cell.chart.indicators().find((x) => x.id === id);
    if (!h) throw new Error(`There is no indicator with id ${id} on the active chart.`);
    h.remove();
    return { text: `${nameOf(h)} is off the chart.` };
  },
  draw({ items }: { items: { shape: string; points: Point[]; label?: string; color?: string }[] }) {
    const plan = items.map((it, i) => {
      const [type, points] = TYPES[it.shape]!;
      if (it.points.length !== points) throw new Error(`items[${i}]: a ${it.shape} needs ${points} point${points > 1 ? 's' : ''}`);
      const anchors = it.points.map((p) => { const time = Date.parse(p.time); if (!Number.isFinite(time)) throw new Error(`items[${i}]: ${p.time} is not a time`); return { time, price: p.price }; });
      if (it.shape === 'text' && !it.label) throw new Error(`items[${i}]: text needs a label`);
      const color = /^#[0-9a-f]{6}$/i.test(it.color ?? '') ? it.color! : app.theme.accent;
      return { type, init: { paneId: 'price', anchors, style: { lineColor: color, ...(it.shape === 'box' && { fillColor: `${color.slice(0, 7)}1f` }) }, ...(it.label && { text: { value: it.label.slice(0, 200), color, size: 'small', hAlign: 'left', vAlign: it.shape === 'box' ? 'top' : 'bottom' } }) } };
    });
    return { text: JSON.stringify({ drawn: plan.map((p) => app.cell.chart.drawings.add(p.type, p.init as never)?.id ?? null) }) };
  },
  remove_drawings({ ids }: { ids: string[] }) {
    const known = new Set((app.cell.chart.drawings.toJSON() as unknown as { drawings: { id: string }[] }).drawings.map((d) => d.id)), mine = ids.filter((i) => known.has(i));
    app.cell.chart.drawings.removeMany(mine);
    return { text: `Removed ${mine.length} of ${ids.length}.` };
  },
  run_pine: async ({ name, source }: { name: string; source: string }) => { const o = await runFor(name.slice(0, 80), source); return { text: result(o), failed: !!o.problem }; },
  get_script: async () => { const o = await outcomeOf(); return { text: `${result(o)}\n\n${o.source}` }; },
  add_alert: ({ symbol, price, condition, message }: { symbol?: string; price: number; condition: string; message?: string }) => ({ text: `Alert set: ${addAlert(market(symbol).id, price, ({ crossing: 'cross', 'crossing up': 'up', 'crossing down': 'down' } as Record<string, Condition>)[condition]!, message)}` }),
  async get_journal({ days }: { days: number }) {
    const { list, error } = await closedSince(Date.now() - days * 86_400_000), a = practiceAccount();
    return { text: `Practice balance ${a.balance.toFixed(2)} ${a.currency}. ${error}\n${list.length} closed trades${list.length > 400 ? ', the newest 400 follow' : ''}\naccount,market,side,lots,opened,closed,entry,exit,stop,target,result,currency\n${list.slice(0, 400).map((t) => [t.account, t.symbol, t.side, t.lots, iso(t.opened), iso(t.closed), t.price, t.exit, t.sl ?? '', t.tp ?? '', t.profit.toFixed(2), t.currency].join(',')).join('\n')}` };
  },
};

export async function work(name: string, input: unknown): Promise<ToolReply> {
  const tool = TOOLS.find((t) => t.name === name), wrong = tool ? mistake(tool.input, input) : `There is no tool ${name}`;
  if (wrong) return { text: wrong, failed: true };
  try {
    return await WORK[name]!(input as never);
  } catch (e) {
    return { text: e instanceof Error ? e.message : String(e), failed: true };
  }
}
export const titleOf = (name: string) => TOOLS.find((t) => t.name === name)?.title ?? name;
