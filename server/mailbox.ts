// The way to MetaTrader 5 that needs no permission there. The EA writes NAME.ask into MQL5/Files/PulseCharts and
// waits for NAME.reply. Each file is renamed into place, so nobody ever reads half of one.
import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Bridge } from './bridge.ts';

const list = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };

/** The MQL5 folders of the terminals on this computer. PULSE_MT5 adds a data folder in an unusual place. */
export function terminals(home = homedir(), env = process.env, platform: string = process.platform): string[] {
  const parents = platform === 'win32'
    ? [join(env.APPDATA ?? join(home, 'AppData/Roaming'), 'MetaQuotes/Terminal')]
    : list(join(home, 'Library/Application Support')).filter((n) => n.startsWith('net.metaquotes.')).map((n) => join(home, 'Library/Application Support', n, 'drive_c/Program Files'));
  const found = parents.flatMap((p) => list(p).map((n) => join(p, n, 'MQL5')));
  return [...(env.PULSE_MT5 ? [join(env.PULSE_MT5, 'MQL5')] : []), ...found].filter((p) => list(p).length);
}

/** An EA that gets no answer gives up after three seconds and asks again. */
const STALE = 4000;
const OURS = /\.(ask|reply|tmp|part)$/;

export class Mailbox {
  private readonly bridge: Bridge;
  private readonly find: () => string[];
  private folders: string[] = [];
  private looked = 0;
  private heard = 0;
  private readonly open = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private readonly closed = new AbortController();

  constructor(bridge: Bridge, find = () => terminals().map((t) => join(t, 'Files/PulseCharts'))) {
    this.bridge = bridge;
    this.find = find;
    this.look();
  }

  private look = (): void => {
    const now = Date.now();
    if (now - this.looked > 2000 && !this.open.size) { this.looked = now; this.folders = this.find(); }
    for (const folder of this.folders) for (const name of list(folder)) {
      const path = join(folder, name);
      if (!OURS.test(name) || this.open.has(path)) continue;
      try {
        const old = now - statSync(path).mtimeMs > STALE;
        if (old) rmSync(path, { force: true });
        else if (name.endsWith('.ask')) void this.answer(path);
      } catch { /* the EA took it away in the meantime */ }
    }
    // While the EA waits for an answer there is nothing to look for, and after a while without one there is no hurry.
    this.timer = setTimeout(this.look, this.open.size ? 100 : now - this.heard < 5000 ? 4 : 250);
  };

  private async answer(path: string): Promise<void> {
    this.open.add(path);
    this.heard = Date.now();
    try {
      const body = readFileSync(path, 'utf8');
      rmSync(path, { force: true });
      const reply = await this.bridge.poll(body, this.closed.signal), base = path.slice(0, -4);
      if (this.closed.signal.aborted) return;
      writeFileSync(`${base}.part`, reply);
      renameSync(`${base}.part`, `${base}.reply`);
    } catch (e) {
      console.error('MT5 files:', e instanceof Error ? e.message : e);
    } finally {
      this.open.delete(path);
      this.heard = Date.now();
      if (!this.closed.signal.aborted) { clearTimeout(this.timer); this.timer = setTimeout(this.look, 1); }
    }
  }

  close(): void {
    this.closed.abort();
    clearTimeout(this.timer);
  }
}
