// What an assistant may do in Pulse Charts. The Quant chat and connected agents get the same list.
// Nothing here can reach a trading account: assistants read, draw and write scripts.
import { VELA_FRAMES } from './frames.ts';

export interface Schema { type: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean'; description?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: string[]; minimum?: number; maximum?: number; maxItems?: number; additionalProperties?: false }
export interface Tool { name: string; title: string; description: string; input: Schema; changes: boolean }

const text = (description: string, list?: string[]): Schema => ({ type: 'string', description, ...(list && { enum: list }) });
const num = (description: string): Schema => ({ type: 'number', description });
const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: 'object', properties, required, additionalProperties: false });
const SYMBOL = text('Market, such as EURUSD. The active chart\'s market when left out.');
const FRAME = text('Timeframe: minutes ("15", "60", "240") or "1D", "1W", "1M".', VELA_FRAMES);
const POINT = obj({ time: text('ISO time, such as 2026-05-04T08:00:00Z.'), price: num('Price.') }, ['time', 'price']);
export const SHAPES = ['horizontal line', 'trend line', 'ray', 'vertical line', 'box', 'text', 'arrow', 'fib retracement'];

export const TOOLS: readonly Tool[] = [
  { name: 'get_chart', title: 'Look at the chart', changes: false, input: obj({}), description: 'What is on screen: every open chart with its market, timeframe, visible range, last price, spread, indicators with their newest values, and drawings. Start here when the question is about "this chart".' },
  { name: 'get_candles', title: 'Read candles', changes: false, input: obj({ symbol: SYMBOL, timeframe: FRAME, count: { type: 'integer', description: 'How many of the newest candles, 1 to 500.', minimum: 1, maximum: 500 } }, ['count']), description: 'Candles of any market and timeframe as CSV: time, open, high, low, close, tick volume. The last one is still forming.' },
  { name: 'take_picture', title: 'Take a picture', changes: false, input: obj({}), description: 'A picture of the charts as the person sees them now. Use it to check how drawings or a script look.' },
  { name: 'search_markets', title: 'Search markets', changes: false, input: obj({ query: text('Part of a name, such as "gold", "EUR" or "US100".') }, ['query']), description: 'Markets that this broker offers.' },
  { name: 'search_indicators', title: 'Search indicators', changes: false, input: obj({ query: text('Part of a name, or empty for all.') }, ['query']), description: 'Built-in indicators that add_indicator can put on a chart.' },
  { name: 'set_chart', title: 'Change the chart', changes: true, input: obj({ symbol: SYMBOL, timeframe: FRAME }), description: 'Opens another market or timeframe on the active chart.' },
  { name: 'add_indicator', title: 'Add an indicator', changes: true, input: obj({ type: text('The type from search_indicators.') }, ['type']), description: 'Adds a built-in indicator to the active chart.' },
  { name: 'remove_indicator', title: 'Remove an indicator', changes: true, input: obj({ id: text('The id from get_chart.') }, ['id']), description: 'Takes an indicator or script off the active chart.' },
  { name: 'draw', title: 'Draw on the chart', changes: true, input: obj({ items: { type: 'array', maxItems: 40, items: obj({ shape: text('What to draw.', SHAPES), points: { type: 'array', maxItems: 2, items: POINT, description: 'One point for horizontal line, vertical line and text. Two for the others.' }, label: text('Short text on it.'), color: text('Hex colour such as #4db6a0.') }, ['shape', 'points']) } }, ['items']), description: 'Draws on the active chart. Drawings stay with the market and show on all timeframes. Returns their ids.' },
  { name: 'remove_drawings', title: 'Remove drawings', changes: true, input: obj({ ids: { type: 'array', maxItems: 100, items: text('An id from get_chart or draw.') } }, ['ids']), description: 'Removes drawings from the active chart. Only remove ones you made, unless the person asked for more.' },
  { name: 'run_pine', title: 'Run a Pine script', changes: true, input: obj({ name: text('Short name.'), source: text('The complete Pine Script v6 source, starting with //@version=6.') }, ['name', 'source']), description: 'Opens a Pine Script v6 indicator or strategy in the Pine editor and runs it on the active chart. Returns the compile error, or the result: newest plot values, and for a strategy its backtest on the loaded candles. Fix errors and run again.' },
  { name: 'get_script', title: 'Read the Pine editor', changes: false, input: obj({}), description: 'The script that is open in the Pine editor, its last error, and its backtest if it is a running strategy.' },
  { name: 'add_alert', title: 'Set an alert', changes: true, input: obj({ symbol: SYMBOL, price: num('Price to watch.'), condition: text('When to alert.', ['crossing', 'crossing up', 'crossing down']), message: text('What the alert says.') }, ['price', 'condition']), description: 'Alerts the person once when the price gets there, while Pulse Charts is open.' },
  { name: 'get_journal', title: 'Read the journal', changes: false, input: obj({ days: { type: 'integer', description: 'How many days back.', minimum: 1, maximum: 3650 } }, ['days']), description: 'Closed trades with results: the practice account, and the MT5 history if it is connected.' },
];

/** The first thing wrong with an input, or null. Models can send incomplete input, so it is always checked. */
export function mistake(s: Schema, v: unknown, at = 'input'): string | null {
  if (s.type === 'array') {
    if (!Array.isArray(v)) return `${at} must be a list`;
    if (s.maxItems !== undefined && v.length > s.maxItems) return `${at} has more than ${s.maxItems} entries`;
    for (const [i, x] of v.entries()) { const m = s.items && mistake(s.items, x, `${at}[${i}]`); if (m) return m; }
    return null;
  }
  if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return `${at} must be an object`;
    const o = v as Record<string, unknown>;
    for (const k of s.required ?? []) if (o[k] === undefined) return `${at}.${k} is missing`;
    for (const [k, x] of Object.entries(o)) {
      const p = s.properties?.[k];
      if (!p) return `${at}.${k} is not known`;
      const m = mistake(p, x, `${at}.${k}`);
      if (m) return m;
    }
    return null;
  }
  if (s.type === 'integer' ? !Number.isInteger(v) : typeof v !== s.type || (s.type === 'number' && !Number.isFinite(v))) return `${at} must be ${s.type === 'integer' ? 'a whole number' : `a ${s.type}`}`;
  if (s.enum && !s.enum.includes(v as string)) return `${at} must be one of: ${s.enum.join(', ')}`;
  if ((s.minimum !== undefined && (v as number) < s.minimum) || (s.maximum !== undefined && (v as number) > s.maximum)) return `${at} must be from ${s.minimum} to ${s.maximum}`;
  return null;
}

/** What comes back from a tool: text, and sometimes a PNG picture in base64. */
export interface ToolReply { text: string; image?: string; failed?: boolean }

/** Kept word for word the same for every request. What is on the chart goes into the messages instead. */
export const INSTRUCTIONS = `You are Quant, the assistant inside Pulse Charts, a desktop charting app that shows prices from the person's own MetaTrader 5 terminal. The person trades forex, and sometimes metals and indices.

You see and change the charts through your tools. Use them instead of guessing: read candles before you speak about price action, and check numbers you quote. Every message from the person comes with a short note on the active chart.

How the app works:
- Prices are bid prices. Forex has no central volume, so volume here is the number of price changes (tick volume). Say so when it matters.
- Daily, weekly and monthly candles follow the broker's day. Times from tools are UTC.
- You cannot place, change or close trades, in MetaTrader or in the practice account. The person does that.
- Backtests cover only the candles loaded on the chart, and only include spread and slippage if the script sets them. Say how many trades a result rests on.
- Demo prices are simulated. If the chart note says demo, do not treat them as the real market.

When you write a script, use Pine Script v6, run it with run_pine, and fix what fails before you call it done. When you draw, draw few things and say what each one means.

Explain what the chart shows and what would prove an idea wrong. Do not tell the person what to buy or sell with their money, do not promise results, and say plainly when the data does not support an answer. Answer in the language the person writes in. Keep answers short unless they ask for more.`;
