// Trading accounts and the copier between them. Used by the service and the page.

export type Mode = 'off' | 'test' | 'live';
export type Sizing = 'balance' | 'equity' | 'lead';
export interface Copy {
  mode: Mode;
  sizing: Sizing;
  multiplier: number;
  maxLots: number;
  /** No new copies once today's loss reaches this many percent. 0 turns it off. */
  dailyStop: number;
}
export interface Account { login: string; name: string; size: number; phase: string; program: string; server: string; copy: Copy }
export interface CopySettings { lead: string; maxGap: number; maxAge: number; symbols: string }
/** What PulseCopier reports from the account's own MT5. */
export interface Live {
  server: string; company: string; connected: boolean; balance: number; equity: number; currency: string;
  /** Algo Trading in the terminal, for the EA, and for the account. */
  trade: [terminal: boolean, program: boolean, account: boolean];
  hedging: boolean; positions: number; copies: number; note: string; ea: string;
  /** The value that today's loss is measured from: balance or equity at the start of the broker's day, whichever was higher. */
  dayStart: number;
}
export type Terminal = 'none' | 'ready' | 'running';
export interface AccountRow extends Account { live: Live | null; terminal: Terminal }
export interface AccountsReply { accounts: AccountRow[]; settings: CopySettings; canOpen: boolean; busy: string }

export const COPY: Copy = { mode: 'off', sizing: 'balance', multiplier: 1, maxLots: 1, dailyStop: 0 };
export const SETTINGS: CopySettings = { lead: '', maxGap: 0.05, maxAge: 10, symbols: '' };
export const PHASES = ['', 'Phase 1', 'Phase 2', 'Master'] as const;

/** FundingPips limits in percent, as published in December 2026. A program can differ, so the dashboard has the last word. */
export interface Program { id: string; name: string; targets: readonly number[]; daily: number; total: number }
export const PROGRAMS: readonly Program[] = [
  { id: 'standard-5', name: '2 Step Standard, 5% daily loss', targets: [8, 5], daily: 5, total: 10 },
  { id: 'standard-3', name: '2 Step Standard, 3% daily loss', targets: [8, 5], daily: 3, total: 10 },
  { id: 'flex-2', name: '2 Step Flex', targets: [10, 8], daily: 4, total: 12 },
  { id: 'pro', name: '2 Step Pro', targets: [6, 6], daily: 3, total: 6 },
  { id: 'flex-1-3', name: '1 Step Flex, 3% daily loss', targets: [12], daily: 3, total: 12 },
  { id: 'flex-1-2', name: '1 Step Flex, 2% daily loss', targets: [12], daily: 2, total: 12 },
];

export interface Progress { gain: number; target: number | null; day: number; daily: number | null; loss: number; total: number | null }
/** Where an account stands, in percent. Losses are positive numbers. */
export function progress(a: Account, live: Live): Progress {
  const size = a.size || live.balance, p = PROGRAMS.find((x) => x.id === a.program), gain = size ? (live.equity / size - 1) * 100 : 0;
  return {
    gain, target: p?.targets[a.phase === 'Phase 2' ? 1 : a.phase === 'Master' ? 9 : 0] ?? null,
    day: live.dayStart ? Math.max(0, (1 - live.equity / live.dayStart) * 100) : 0, daily: p?.daily ?? null,
    loss: Math.max(0, -gain), total: p?.total ?? null,
  };
}

export const isFundingPips = (text: string) => /funding\s*pips/i.test(text);

const SIZES = [1000, 2500, 5000, 10_000, 15_000, 25_000, 50_000, 100_000, 200_000, 300_000, 400_000, 500_000];
/** Reads accounts out of text copied from the FundingPips dashboard, or from a plain list of account numbers. */
export function readAccounts(text: string): Pick<Account, 'login' | 'size' | 'phase'>[] {
  const found = new Map<string, Pick<Account, 'login' | 'size' | 'phase'>>();
  const marks = [...text.matchAll(/(?<![\d.,$])#?(\d{5,12})(?![\d.,%]*\d)/g)];
  marks.forEach((m, i) => {
    const about = text.slice(m.index + m[0].length, marks[i + 1]?.index), login = m[1]!;
    const phase = /phase\s*([12])/i.exec(about)?.[1], money = /\$\s?([\d,]+(?:\.\d+)?)/.exec(about)?.[1], change = /([+\-−])\s?(\d+(?:\.\d+)?)\s?%/.exec(about);
    const balance = Number(money?.replaceAll(',', '') ?? 0), start = balance / (1 + (change ? Number(change[2]) * (change[1] === '+' ? 1 : -1) : 0) / 100);
    if (!found.has(login)) found.set(login, { login, size: SIZES.find((s) => Math.abs(start / s - 1) < 0.02) ?? Math.round(balance), phase: phase ? `Phase ${phase}` : /master|funded/i.test(about) ? 'Master' : '' });
  });
  return [...found.values()];
}
