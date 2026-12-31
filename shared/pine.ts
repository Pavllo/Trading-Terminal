// What the script editor knows about the Pine language: colouring, suggestions, and where an error is.

export type Token = [kind: '' | 'comment' | 'string' | 'number' | 'color' | 'keyword' | 'type' | 'builtin' | 'call' | 'operator', text: string];
const KEYWORDS = new Set('if else for to by in while switch var varip import export type method enum and or not true false na as break continue'.split(' '));
const TYPES = new Set('int float bool string color line label box table linefill polyline array matrix map series simple const void chart footprint'.split(' '));
const PARTS = /(\/\/[^\n]*)|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?\b)|(\b\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+)|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)|([-+*/%=<>!?:]+)|(\s+|[^])/g;
export function* tokens(source: string): Generator<Token> {
  for (const m of source.matchAll(PARTS)) {
    const [text, comment, quoted, hex, number, word, operator] = m;
    if (comment) yield ['comment', text];
    else if (quoted) yield ['string', text];
    else if (hex) yield ['color', text];
    else if (number) yield ['number', text];
    else if (word) {
      const next = source[m.index + text.length];
      yield [KEYWORDS.has(text) ? 'keyword' : TYPES.has(text) && next !== '(' ? 'type' : BUILTINS.has(text) || /^(ta|math|str|input|request|strategy|color|array|matrix|map|line|label|box|table|syminfo|timeframe|barstate|ticker|chart|plot|shape|location|size|position|extend|text|xloc|yloc|session|format|currency|dayofweek|order|alert|log|runtime|polyline|linefill|hline|font|display|scale|barmerge|adjustment|dividends|earnings|splits|settlement_as_close|backadjustment)\./.test(text) ? 'builtin' : next === '(' ? 'call' : '', text];
    } else yield [operator ? 'operator' : '', text];
  }
}
const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
export const highlight = (source: string) => [...tokens(source)].map(([kind, text]) => (kind ? `<i class="${kind}">${escape(text)}</i>` : escape(text))).join('');

const names = (prefix: string, list: string) => list.split(' ').map((n) => prefix + n);
/** Offered while typing. */
export const COMPLETIONS: readonly string[] = [
  ...names('', 'indicator strategy library plot plotshape plotchar plotarrow plotcandle plotbar hline fill bgcolor barcolor alertcondition alert open high low close volume hl2 hlc3 ohlc4 hlcc4 time time_close timenow bar_index last_bar_index na nz fixnan year month dayofmonth dayofweek hour minute second timestamp input max_bars_back'),
  ...names('ta.', 'sma ema wma hma rma vwma alma swma vwap rsi macd stoch cci mfi mom roc tsi cmo wpr bb bbw kc kcw atr tr supertrend sar dmi highest lowest highestbars lowestbars pivothigh pivotlow crossover crossunder cross change rising falling stdev variance dev correlation linreg median mode percentile_linear_interpolation percentile_nearest_rank percentrank cum obv accdist pvt wad wvad iii nvi pvi barssince valuewhen cog range max min'),
  ...names('math.', 'abs max min avg sum round floor ceil sqrt pow exp log log10 sin cos tan asin acos atan sign random todegrees toradians pi e phi round_to_mintick'),
  ...names('str.', 'tostring tonumber format format_time length contains startswith endswith split replace replace_all substring lower upper trim match pos repeat'),
  ...names('input.', 'int float bool string color source timeframe session symbol price time text_area enum'),
  ...names('request.', 'security security_lower_tf'),
  ...names('strategy.', 'entry exit close close_all cancel cancel_all order long short cash fixed percent_of_equity equity position_size position_avg_price initial_capital netprofit openprofit closedtrades opentrades wintrades losstrades grossprofit grossloss max_drawdown risk.allow_entry_in risk.max_drawdown commission.percent commission.cash_per_contract'),
  ...names('color.', 'new rgb r g b t from_gradient aqua black blue fuchsia gray green lime maroon navy olive orange purple red silver teal white yellow'),
  ...names('line.', 'new delete set_xy1 set_xy2 set_x1 set_x2 set_y1 set_y2 set_color set_width set_style set_extend get_price style_solid style_dashed style_dotted'),
  ...names('label.', 'new delete set_text set_xy set_x set_y set_color set_textcolor set_style style_label_up style_label_down style_label_left style_label_right style_none'),
  ...names('box.', 'new delete set_left set_right set_top set_bottom set_bgcolor set_border_color set_text'),
  ...names('table.', 'new cell clear delete merge_cells'),
  ...names('array.', 'new from push pop shift unshift get set size clear sort sum avg max min median stdev includes indexof insert remove slice join last first reverse'),
  ...names('map.', 'new put get remove contains keys values size clear'), ...names('matrix.', 'new get set rows columns add_row add_col mult'),
  ...names('syminfo.', 'ticker tickerid mintick pointvalue currency basecurrency type timezone session description'),
  ...names('timeframe.', 'period multiplier isintraday isdaily isweekly ismonthly in_seconds change main_period'),
  ...names('barstate.', 'isfirst islast ishistory isrealtime isnew isconfirmed islastconfirmedhistory'),
  ...names('plot.', 'style_line style_stepline style_histogram style_columns style_area style_circles style_cross style_linebr'),
  ...names('shape.', 'triangleup triangledown arrowup arrowdown circle cross diamond flag labelup labeldown square xcross'), ...names('location.', 'abovebar belowbar top bottom absolute'), ...names('size.', 'auto tiny small normal large huge'),
  ...names('log.', 'info warning error'), ...names('runtime.', 'error'),
];
const BUILTINS = new Set(COMPLETIONS);
/** Suggestions for the word in front of the cursor. */
export function complete(source: string, at: number): { from: number; list: string[] } {
  const word = /[A-Za-z_][\w.]*$/.exec(source.slice(Math.max(0, at - 60), at))?.[0] ?? '', from = at - word.length;
  if (word.length < 2 || /\/\/[^\n]*$/.test(source.slice(source.lastIndexOf('\n', at - 1) + 1, from))) return { from, list: [] };
  const own = [...new Set(source.match(/\b[A-Za-z_]\w{2,}\b/g) ?? [])].filter((w) => w !== word && !KEYWORDS.has(w) && !BUILTINS.has(w)), low = word.toLowerCase();
  const all = [...own.filter((w) => w.toLowerCase().startsWith(low)), ...COMPLETIONS.filter((w) => w !== word && w.startsWith(low)), ...COMPLETIONS.filter((w) => !w.startsWith(low) && w.includes(`.${low}`))];
  return { from, list: all.slice(0, 8) };
}
/** Line an error message talks about, counted from 1. */
export function errorLine(message: string, source: string): number | null {
  const at = /\bat (\d+):\d+/.exec(message) ?? /\bline (\d+)/i.exec(message);
  if (at) return Math.min(Number(at[1]), source.split('\n').length);
  const name = /["'`]([A-Za-z_][\w.]*)["'`]/.exec(message)?.[1];
  if (!name) return null;
  const i = source.split('\n').findIndex((l) => new RegExp(`\\b${name.replaceAll('.', '\\.')}\\b`).test(l.replace(/\/\/.*/, '')));
  return i < 0 ? null : i + 1;
}
/** Title and kind from the script's own declaration. */
export function declaration(source: string): { kind: 'indicator' | 'strategy' | 'library' | null; title: string } {
  const m = /^\s*(indicator|strategy|library|study)\s*\(\s*(?:title\s*=\s*)?(["'])(.*?)\2/m.exec(source);
  return { kind: m ? (m[1] === 'study' ? 'indicator' : (m[1] as 'indicator')) : null, title: m?.[3] ?? '' };
}

export const NEW_INDICATOR = `//@version=6
indicator("My indicator", overlay = true)

length = input.int(20, "Length", minval = 1)
average = ta.ema(close, length)

plot(average, "Average", color = close > average ? color.teal : color.red, linewidth = 2)
`;
export const NEW_STRATEGY = `//@version=6
strategy("My strategy", overlay = true, initial_capital = 100000, default_qty_type = strategy.fixed, default_qty_value = 10000)

fast = ta.ema(close, input.int(10, "Fast"))
slow = ta.ema(close, input.int(30, "Slow"))
stop = input.float(2.0, "Stop loss (ATR)", step = 0.5)
target = input.float(3.0, "Take profit (ATR)", step = 0.5)
atr = ta.atr(14)

if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
    strategy.exit("Exit long", "Long", stop = close - stop * atr, limit = close + target * atr)
if ta.crossunder(fast, slow)
    strategy.entry("Short", strategy.short)
    strategy.exit("Exit short", "Short", stop = close + stop * atr, limit = close - target * atr)

plot(fast, "Fast", color.teal)
plot(slow, "Slow", color.orange)
`;
export const NEW_LIBRARY = `//@version=6
library("MyLibrary")

// @function Distance from a moving average, in ATRs
export stretch(float source, simple int length) =>
    (source - ta.sma(source, length)) / ta.atr(length)
`;
