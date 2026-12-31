// Types shared by the service and the browser, plus the timeframe list.

export const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN1'] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export const isTimeframe = (v: unknown): v is Timeframe => TIMEFRAMES.includes(v as Timeframe);

/** Nominal length in seconds. MN1 is only an approximation; never use it for boundaries. */
export const TF_SECONDS: Record<Timeframe, number> = {
  M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H4: 14400,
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

export interface ApiError {
  error: 'offline' | 'timeout' | 'mt5' | 'bad-request';
  message: string;
  status: Status;
}

/** The optional trade copier. Pulse Charts only displays this; it cannot place or change trades. */
export interface CopierStatus {
  lead: { login: string; server: string; connected: boolean } | null;
  followers: { login: string; live: boolean; copies: number; note: string }[];
}
