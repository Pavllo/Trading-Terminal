// The way to MetaTrader 5 that needs no permission there. An EA writes NAME.ask into MQL5/Files/PulseCharts and
// waits for NAME.reply. Each file is renamed into place, so nobody ever reads half of one.
import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const list = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };

/** Program folders with MetaTrader 5 terminals, on a Mac inside the Wine folder of the official app. */
export const macPrograms = (home = homedir()): string[] => list(join(home, 'Library/Application Support')).filter((n) => n.startsWith('net.metaquotes.')).map((n) => join(home, 'Library/Application Support', n, 'drive_c/Program Files'));
/** Where Pulse Charts puts the terminals it makes, one for each account. */
export const OWN = 'Pulse Accounts';

/** The MQL5 folders of the terminals on this computer. PULSE_MT5 adds a data folder in an unusual place. */
export function terminals(home = homedir(), env = process.env, platform: string = process.platform): string[] {
  const parents = platform === 'win32' ? [join(env.APPDATA ?? join(home, 'AppData/Roaming'), 'MetaQuotes/Terminal')] : macPrograms(home).flatMap((p) => [p, join(p, OWN)]);
  const found = parents.flatMap((p) => list(p).map((n) => join(p, n, 'MQL5')));
  return [...(env.PULSE_MT5 ? [join(env.PULSE_MT5, 'MQL5')] : []), ...found].filter((p) => list(p).length);
}

/** An EA that gets no answer gives up after three seconds and asks again. */
const STALE = 4000;
const OURS = /\.(ask|reply|tmp|part)$/;

interface Folder { path: string; due: number; /** When each EA in this terminal was last heard. */ heard: Map<string, number>; /** Requests that wait for an answer. */ open: Set<string> }

export class Mailbox {
  private readonly answerTo: (body: string, closed: AbortSignal) => Promise<string>;
  private readonly find: () => string[];
  private folders: Folder[] = [];
  private looked = 0;
  private timer: NodeJS.Timeout | undefined;
  private readonly closed = new AbortController();

  constructor(answerTo: (body: string, closed: AbortSignal) => Promise<string>, find = () => terminals().map((t) => join(t, 'Files/PulseCharts'))) {
    this.answerTo = answerTo;
    this.find = find;
    this.look();
  }

  private look = (): void => {
    const now = Date.now();
    if (now - this.looked > 2000) {
      this.looked = now;
      const paths = this.find();
      this.folders = paths.map((path) => this.folders.find((f) => f.path === path) ?? { path, due: 0, heard: new Map(), open: new Set() });
    }
    let next = 250;
    for (const f of this.folders) {
      if (f.due <= now) { this.read(f, now); f.due = now + this.pace(f, now); }
      next = Math.min(next, f.due - now);
    }
    this.timer = setTimeout(this.look, Math.max(1, next));
  };
  /** While every EA of a terminal waits for an answer there is nothing new to find, and without an EA there is no hurry. */
  private pace(f: Folder, now: number): number {
    for (const [ea, at] of f.heard) if (now - at > 5000) f.heard.delete(ea);
    return !f.heard.size ? 250 : f.open.size >= f.heard.size ? 100 : 4;
  }
  private read(f: Folder, now: number): void {
    for (const name of list(f.path)) {
      if (!OURS.test(name) || f.open.has(name)) continue;
      const path = join(f.path, name);
      try {
        if (now - statSync(path).mtimeMs > STALE) rmSync(path, { force: true });
        else if (name.endsWith('.ask')) void this.answer(f, name);
      } catch { /* the EA took it away in the meantime */ }
    }
  }

  private async answer(f: Folder, name: string): Promise<void> {
    const path = join(f.path, name), ea = name.slice(0, name.lastIndexOf('-')), base = path.slice(0, -4);
    f.open.add(name);
    f.heard.set(ea, Date.now());
    try {
      const body = readFileSync(path, 'utf8');
      rmSync(path, { force: true });
      const reply = await this.answerTo(body, this.closed.signal);
      if (this.closed.signal.aborted) return;
      writeFileSync(`${base}.part`, reply);
      renameSync(`${base}.part`, `${base}.reply`);
    } catch (e) {
      console.error('MT5 files:', e instanceof Error ? e.message : e);
    } finally {
      f.open.delete(name);
      f.heard.set(ea, Date.now());
      f.due = 0;
      if (!this.closed.signal.aborted) { clearTimeout(this.timer); this.timer = setTimeout(this.look, 1); }
    }
  }

  close(): void {
    this.closed.abort();
    clearTimeout(this.timer);
  }
}
