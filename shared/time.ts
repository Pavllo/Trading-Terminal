// Broker clock to UTC to display timezone.
//
// MT5 stamps candles with the broker's wall clock, stored as if it were UTC. The chart keeps those raw
// values as its time axis and only converts them when it writes a label. That is why switching between
// Europe/Zagreb and UTC can never move or regroup a candle.

const HOUR = 3600;
const DAY = 86400;

const formatters = new Map<string, Intl.DateTimeFormat>();
function intlOffset(zone: string, utc: number): number {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(zone, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(utc * 1000)) p[part.type] = Number(part.value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) / 1000 - utc;
}

// Offset changes per zone and year, so a label costs a lookup instead of an Intl call.
const transitions = new Map<string, [from: number, offset: number][]>();
export function zoneOffset(zone: string, utc: number): number {
  if (zone === 'UTC') return 0;
  const year = new Date(utc * 1000).getUTCFullYear();
  const key = `${zone}:${year}`;
  let list = transitions.get(key);
  if (!list) {
    let t = Date.UTC(year, 0, 1) / 1000;
    const end = Date.UTC(year + 1, 0, 1) / 1000;
    list = [[t, intlOffset(zone, t)]];
    while (t < end) {
      const next = Math.min(t + 14 * DAY, end);
      const before = list[list.length - 1]![1];
      const after = intlOffset(zone, next);
      if (after !== before) {
        let lo = t, hi = next;
        while (hi - lo > 60) {
          const mid = Math.floor((lo + hi) / 120) * 60;
          if (intlOffset(zone, mid) === before) lo = mid; else hi = mid;
        }
        list.push([hi, after]);
      }
      t = next;
    }
    transitions.set(key, list);
  }
  let offset = list[0]![1];
  for (const [from, value] of list) if (utc >= from) offset = value;
  return offset;
}

/** auto, ny (New York close), eet (EU daylight saving), or fixed:<hours>. */
export type BrokerSetting = 'auto' | 'ny' | 'eet' | `fixed:${number}`;
export type BrokerRule = { kind: 'ny' } | { kind: 'eet' } | { kind: 'fixed'; offset: number };

const NY: BrokerRule = { kind: 'ny' };
const EET: BrokerRule = { kind: 'eet' };

/** Broker offset from UTC at a UTC instant. */
export function ruleOffset(rule: BrokerRule, utc: number): number {
  if (rule.kind === 'fixed') return rule.offset;
  // "New York close" servers run 7 hours ahead of New York, so the trading day ends at 17:00 there.
  return rule.kind === 'ny' ? zoneOffset('America/New_York', utc) + 7 * HOUR : zoneOffset('Europe/Athens', utc);
}

/** Turns the setting and the offset MT5 reports right now into a rule that also covers past candles. */
export function resolveRule(setting: BrokerSetting, liveOffset: number | null, nowUtc: number): BrokerRule {
  if (setting === 'ny') return NY;
  if (setting === 'eet') return EET;
  if (setting !== 'auto') return { kind: 'fixed', offset: Number(setting.slice(6)) * HOUR };
  if (liveOffset === null || ruleOffset(NY, nowUtc) === liveOffset) return NY;
  if (ruleOffset(EET, nowUtc) === liveOffset) return EET;
  return { kind: 'fixed', offset: liveOffset };
}

export function brokerToUtc(rule: BrokerRule, broker: number): number {
  let utc = broker - ruleOffset(rule, broker);
  utc = broker - ruleOffset(rule, utc);
  return utc;
}

/** A shifted timestamp whose UTC fields read as wall-clock time in the display zone. */
export function brokerToDisplay(rule: BrokerRule, zone: string, broker: number): number {
  const utc = brokerToUtc(rule, broker);
  return utc + zoneOffset(zone, utc);
}

export function formatOffset(seconds: number): string {
  const abs = Math.abs(seconds);
  const minutes = Math.round((abs % HOUR) / 60);
  return `UTC${seconds < 0 ? '−' : '+'}${Math.floor(abs / HOUR)}${minutes ? ':' + String(minutes).padStart(2, '0') : ''}`;
}
