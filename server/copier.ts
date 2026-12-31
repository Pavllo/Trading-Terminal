// Passes the Lead account's open positions from one MT5 terminal to another on this computer.
// It holds the latest snapshot in memory and takes no trading decisions; those live in PulseFollower.mq5.
import type { CopierStatus } from '../shared/protocol.ts';

const VERSION = '1';

export class Copier {
  private lead: { login: string; server: string; connected: boolean; text: string; positions: string; version: number; at: number } | null = null;
  private followers = new Map<string, { live: boolean; copies: number; note: string; seen: number; at: number }>();
  private waiting = new Set<() => void>();
  private readonly holdMs: number;
  private readonly lostMs: number;

  constructor({ holdMs = 400, lostMs = 4000 } = {}) {
    this.holdMs = holdMs;
    this.lostMs = lostMs;
  }

  /** LEAD, version, login, server, company, connected, balance, equity; then P and C lines. */
  onLead(body: string): string {
    const text = body.replace(/\0+$/, '').trimEnd();
    const [head = '', ...rows] = text.split('\n');
    const [magic, protocol, login, server, , connected] = head.split('\t');
    if (magic !== 'LEAD' || protocol !== VERSION || !login) return 'ERROR\tNot a Pulse Lead request, or the EA needs an update\n';
    if (this.lead && this.lead.login !== login && Date.now() - this.lead.at < this.lostMs) return 'WAIT\n';
    // Wake followers when a trade changed. Everything else reaches them on their next poll.
    const positions = rows.map((r) => (r.startsWith('P\t') ? r.slice(0, r.lastIndexOf('\t')) : r)).join('\n');
    const changed = positions !== this.lead?.positions;
    const version = (this.lead?.version ?? 0) + (changed ? 1 : 0);
    this.lead = { login, server: server ?? '', connected: connected === '1', text, positions, version, at: Date.now() };
    if (changed) for (const wake of [...this.waiting]) wake();
    return 'OK\n';
  }

  /** FOLLOW, version, login, live, open copies, note. The reply is the snapshot and its age in ms. */
  async onFollow(body: string, closed?: AbortSignal): Promise<string> {
    const [magic, version, login, live, copies, note] = body.replace(/\0+$/, '').trimEnd().split('\t');
    if (magic !== 'FOLLOW' || version !== VERSION || !login) return 'ERROR\tNot a Pulse Follower request, or the EA needs an update\n';
    const me = { live: live === '1', copies: Number(copies) || 0, note: note ?? '', seen: this.followers.get(login)?.seen ?? 0, at: Date.now() };
    this.followers.set(login, me);
    // Answer at once if a trade changed while this follower was busy, otherwise wait a moment for news.
    if ((this.lead?.version ?? 0) === me.seen) await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); this.waiting.delete(done); closed?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, this.holdMs);
      this.waiting.add(done);
      closed?.addEventListener('abort', done);
    });
    me.at = Date.now();
    me.seen = this.lead?.version ?? 0;
    return this.lead ? `OK\t${Date.now() - this.lead.at}\n${this.lead.text}\n` : 'NONE\n';
  }

  status(): CopierStatus {
    const now = Date.now();
    const { lead } = this;
    return {
      lead: lead && now - lead.at < this.lostMs ? { login: lead.login, server: lead.server, connected: lead.connected } : null,
      followers: [...this.followers].filter(([, f]) => now - f.at < this.lostMs).map(([login, { live, copies, note }]) => ({ login, live, copies, note })),
    };
  }
}
