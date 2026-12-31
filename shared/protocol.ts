// Types shared by the service and the browser, plus the timeframe list.

export const TIMEFRAMES = [
  'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M10', 'M12', 'M15', 'M20', 'M30',
  'H1', 'H2', 'H3', 'H4', 'H6', 'H8', 'H12', 'D1', 'W1', 'MN1',
] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export const isTimeframe = (v: unknown): v is Timeframe => TIMEFRAMES.includes(v as Timeframe);

/** Nominal length in seconds. MN1 is only an approximation; never use it for boundaries. */
export const TF_SECONDS: Record<Timeframe, number> = {
  M1: 60, M2: 120, M3: 180, M4: 240, M5: 300, M6: 360, M10: 600, M12: 720, M15: 900, M20: 1200, M30: 1800,
  H1: 3600, H2: 7200, H3: 10800, H4: 14400, H6: 21600, H8: 28800, H12: 43200,
  D1: 86400, W1: 604800, MN1: 2629800,
};

/** D1, W1 and MN1 candles belong to a broker date, so they are never shifted to another timezone. */
export const isDateBased = (tf: Timeframe) => tf === 'D1' || tf === 'W1' || tf === 'MN1';

/** [open time, open, high, low, close, tick volume]. Time is MT5's own value: broker clock, in seconds. */
export type Bar = [time: number, open: number, high: number, low: number, close: number, volume: number];

export interface Tick {
  symbol: string;
  bid: number;
  ask: number;
  /** Broker clock, in milliseconds. 0 when the broker has not sent a quote yet. */
  timeMsc: number;
  digits: number;
}

export interface SymbolInfo {
  name: string;
  base: string;
  profit: string;
  /** ENUM_SYMBOL_CALC_MODE */
  calcMode: number;
  /** ENUM_SYMBOL_TRADE_MODE: 0 means the broker has disabled this contract. */
  tradeMode: number;
  digits: number;
  description: string;
  path: string;
  /** Units in one lot. 0 when the EA is older than 1.20 and does not report it. */
  contract: number;
  /** Smallest change of a trade's size, in lots. */
  lotStep: number;
}

export interface PeriodOpen {
  time: number;
  open: number;
}

export type Source = 'live' | 'demo';

export interface Status {
  source: Source;
  /** waiting: never seen since the service started. busy: MT5 is still working on a request. */
  bridge: 'waiting' | 'connected' | 'busy' | 'lost';
  /** Null until the first poll arrives. */
  broker: { server: string; company: string; connected: boolean } | null;
  /** Current broker clock in seconds. */
  serverTime: number | null;
  /** Broker clock minus UTC, in seconds, rounded to 15 minutes. */
  offset: number | null;
  /** Version of PulseBridge.mq5, "" before the first poll. Depth, ticks and the account history need 1.20. */
  ea: string;
}

export interface BarsReply {
  symbol: string;
  tf: Timeframe;
  digits: number;
  /** False while MT5 is still downloading this history. */
  synced: boolean;
  bars: Bar[];
  tick: Tick | null;
  opens: { W1?: PeriodOpen; MN1?: PeriodOpen };
  status: Status;
}

export interface QuotesReply {
  quotes: Tick[];
  status: Status;
}

export interface SymbolsReply {
  symbols: SymbolInfo[];
  status: Status;
}

/** One price level of the order book. */
export interface BookLevel {
  side: 'buy' | 'sell';
  price: number;
  /** Lots offered. */
  volume: number;
}
export interface BookReply {
  symbol: string;
  /** Highest price first. Empty when the broker does not publish depth for this symbol. */
  levels: BookLevel[];
  tick: Tick | null;
  status: Status;
}

/** [broker time in ms, bid, ask, last, volume, flags]. Forex has no last price or volume. Flags are MT5's TICK_FLAG values. */
export type RawTick = [time: number, bid: number, ask: number, last: number, volume: number, flags: number];
export interface TicksReply {
  symbol: string;
  ticks: RawTick[];
  /** False when more ticks follow after the last one in this reply. */
  complete: boolean;
  status: Status;
}

/** One executed deal from the account history. */
export interface Deal {
  ticket: string;
  position: string;
  /** Broker clock, in seconds. */
  time: number;
  /** ENUM_DEAL_TYPE: 0 buy, 1 sell, 2 balance, others are fees and corrections. */
  type: number;
  /** ENUM_DEAL_ENTRY: 0 in, 1 out, 2 reversal, 3 closed by an opposite position. */
  entry: number;
  symbol: string;
  volume: number;
  price: number;
  commission: number;
  swap: number;
  profit: number;
  sl: number;
  tp: number;
  comment: string;
}
export interface DealsReply {
  account: { login: string; currency: string; balance: number; equity: number } | null;
  deals: Deal[];
  status: Status;
}

export interface ApiError {
  error: 'offline' | 'timeout' | 'mt5' | 'old-ea' | 'bad-request';
  message: string;
  status: Status;
}

/** The optional trade copier. Pulse Charts only displays this; it cannot place or change trades. */
export interface CopierStatus {
  lead: { login: string; server: string; connected: boolean } | null;
  followers: { login: string; live: boolean; copies: number; note: string }[];
}
