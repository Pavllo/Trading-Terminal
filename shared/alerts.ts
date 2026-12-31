// When an alert goes off. Kept apart from the interface so that it can be tested.

export type Condition = 'cross' | 'up' | 'down' | 'above' | 'below';
export const CONDITIONS: [Condition, string][] = [['cross', 'Crossing'], ['up', 'Crossing up'], ['down', 'Crossing down'], ['above', 'Greater than'], ['below', 'Less than']];

export type Subject =
  | { kind: 'price' }
  | { kind: 'indicator'; type: string; title: string; plot: string; plotTitle: string; timeframe: string };
export type Target =
  | { kind: 'price'; price: number }
  | { kind: 'drawing'; id: string; title: string };

export interface Alert {
  id: string;
  symbol: string;
  subject: Subject;
  condition: Condition;
  target: Target;
  /** once: off after the first time. each: every time, at most once a minute. */
  repeat: 'once' | 'each';
  message: string;
  on: boolean;
  created: number;
  fired: number | null;
  sound: boolean;
  popup: boolean;
}

/** `before` and `now` are value minus target. Null means that it is not known. */
export function triggered(condition: Condition, before: number | null, now: number | null): boolean {
  if (now === null) return false;
  if (condition === 'above') return now > 0;
  if (condition === 'below') return now < 0;
  if (before === null) return false;
  const up = before < 0 && now >= 0, down = before > 0 && now <= 0;
  return condition === 'cross' ? up || down : condition === 'up' ? up : down;
}
export const PAUSE = 60_000;
export const resting = (a: Alert, at: number) => !a.on || (a.fired !== null && (a.repeat === 'once' || at - a.fired < PAUSE));

export interface Anchor { time: number; price: number }
/** A line drawing's price at a time, or null where it has none. Straight in time, for when no chart shows it. */
export function lineAt(type: string, anchors: readonly Anchor[], time: number): number | null {
  const [a, b] = anchors;
  if (!a) return null;
  if (type === 'hline') return a.price;
  if (type === 'hray') return time >= a.time ? a.price : null;
  if (!b || a.time === b.time) return null;
  if (type === 'trendline' && (time < Math.min(a.time, b.time) || time > Math.max(a.time, b.time))) return null;
  if (type === 'ray' && (b.time > a.time ? time < a.time : time > a.time)) return null;
  if (!['trendline', 'ray', 'extendedline'].includes(type)) return null;
  return a.price + ((b.price - a.price) * (time - a.time)) / (b.time - a.time);
}
export const ALERT_LINES = ['trendline', 'ray', 'extendedline', 'hline', 'hray'];
