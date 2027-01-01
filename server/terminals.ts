// One MetaTrader 5 for each account. A terminal holds one signed-in account, and the Mac app opens only one terminal, so
// Pulse Charts makes a copy of it for every account, with PulseCopier on its only chart. Signing in is left to the user,
// in MT5's own window: this file never sees a password, and does not copy the sign-ins saved in the first terminal.
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Terminal } from '../shared/accounts.ts';
import { AccountError } from './accounts.ts';
import { macPrograms, OWN } from './mailbox.ts';

const APP = '/Applications/MetaTrader 5.app/Contents/SharedSupport/wine/bin/wine';
const SOURCE = 'PulseCopier.mq5';
/** MT5 makes this file at the first sign-in. Only its presence is looked at. */
const SIGNED_IN = 'Config/accounts.dat';
/** What stays behind: history, logs, reports, other programs, charts, and everything in Config except the list of servers. */
const SKIP = /^(bases|tester|logs|temp|llm-agent|config(?!$|\/servers\.dat$)|mql5\/(logs|files|profiles|experts|scripts|services|indicators|shared projects))(\/|$)/i;
const PROGRAM = /\.(exe|dll|ico)$/i;
export const belongs = (path: string, folder: boolean): boolean => path === '' || (!SKIP.test(path) && (folder || path.includes('/') || PROGRAM.test(path)));

const utf16 = (text: string) => Buffer.from(`\ufeff${text.replaceAll('\n', '\r\n')}`, 'utf16le');
/** A chart of EUR/USD with the EA on it, the way MT5 saves one. The id has to differ between terminals. */
export const chartFile = (login: string) => `<chart>
id=${1_000_000_000_000_000 + Number(login.slice(-12))}
symbol=EURUSD
period_type=0
period_size=15
digits=5
scale=16
mode=1
grid=1
scroll=1
ohlc=1
bidline=1
tradelines=1
tradehistory=1
window_type=3
floating_type=1
background_color=1116935
foreground_color=16444904
barup_color=16758877
bardown_color=8082528
bullcandle_color=16758877
bearcandle_color=8082528
chartline_color=16758877
volumes_color=8082528
grid_color=2497298
bidline_color=8082528
askline_color=8082528
lastline_color=8082528
stops_color=7039999
windows_total=1

<expert>
name=PulseCopier
path=Experts\\PulseCopier.ex5
expertmode=1
<inputs>
</inputs>
</expert>

<window>
height=100.000000
objects=0

<indicator>
name=Main
path=
apply=1
show_data=1
scale_inherit=0
scale_line=0
scale_line_percent=50
scale_line_value=0.000000
scale_fix_min=0
scale_fix_min_val=0.000000
scale_fix_max=0
scale_fix_max_val=0.000000
expertmode=0
fixed_height=-1
</indicator>
</window>
</chart>
`;

/** On a Mac disk `cp -c` shares the blocks with the original, so a copy takes almost no space. Node's own copy does not do that there. */
async function copy(from: string, to: string, path = ''): Promise<void> {
  await mkdir(join(to, path), { recursive: true });
  const all = (await readdir(join(from, path), { withFileTypes: true })).filter((e) => belongs(join(path, e.name), e.isDirectory())), files = all.filter((e) => e.isFile()).map((e) => join(from, path, e.name));
  if (files.length) await promisify(execFile)('/bin/cp', [...(process.platform === 'darwin' ? ['-c'] : []), ...files, join(to, path)]);
  for (const e of all) if (e.isDirectory()) await copy(from, to, join(path, e.name));
}

const output = (command: string, args: string[], options: object): Promise<string> => new Promise((resolve) => { execFile(command, args, { timeout: 90_000, maxBuffer: 4e6, ...options }, (_error, out) => resolve(String(out))); });

export class Terminals {
  busy = '';
  private running = new Set<string>();
  private checked = 0;
  private readonly programs: string;
  private readonly wine: string;

  constructor({ programs = process.platform === 'darwin' ? macPrograms(homedir()).find((p) => existsSync(join(p, 'MetaTrader 5/terminal64.exe'))) ?? '' : '', wine = APP } = {}) {
    this.programs = programs;
    this.wine = wine;
  }
  get supported(): boolean { return this.programs !== '' && existsSync(this.wine); }
  private folder = (login: string) => join(this.programs, OWN, login);

  state = (login: string): Terminal => {
    if (!this.supported) return 'none';
    void this.look();
    return this.running.has(login) ? 'running' : existsSync(join(this.folder(login), SIGNED_IN)) ? 'ready' : 'none';
  };
  /** Every terminal is started with its account number, which also tells them apart here. */
  private async look(): Promise<void> {
    if (Date.now() - this.checked < 2000) return;
    this.checked = Date.now();
    const list = await output('ps', ['-axo', 'command='], {});
    this.running = new Set([...list.matchAll(/terminal64\.exe"? +\/portable +\/login:(\d+)( +\/config:pulse\.ini)?\s*$/gim)].map((m) => m[1]!));
  }

  /** Makes the account's MT5 when there is none yet, and opens it. */
  async open(login: string, server: string): Promise<void> {
    if (!/^\d{1,20}$/.test(login)) throw new AccountError('Unknown account.');
    if (!this.supported) throw new AccountError('MetaTrader 5 was not found in the Applications folder.');
    if (this.busy) throw new AccountError('Another MT5 is being prepared. Try again in a moment.');
    this.checked = 0;
    await this.look();
    if (this.running.has(login)) throw new AccountError('The MT5 of this account is already open. In the Dock it can be called “wine”.');
    this.busy = login;
    try {
      const folder = this.folder(login);
      if (!existsSync(join(folder, 'terminal64.exe'))) await this.make(login, folder);
      await this.install(folder);
      // Before the first sign-in MT5 gets the number and the server, so that only the password is missing.
      const first = !existsSync(join(folder, SIGNED_IN)), start = first && server && !/[\r\n]/.test(server);
      if (start) await writeFile(join(folder, 'pulse.ini'), `[Common]\r\nLogin=${login}\r\nServer=${server}\r\n`);
      const child = spawn(this.wine, ['terminal64.exe', '/portable', `/login:${login}`, ...(start ? ['/config:pulse.ini'] : [])], { cwd: folder, env: this.env(), stdio: 'ignore', detached: true });
      await new Promise<void>((resolve, reject) => { child.on('spawn', resolve); child.on('error', reject); });
      child.unref();
      this.running.add(login);
      this.checked = Date.now();
    } finally {
      this.busy = '';
    }
  }
  private env = () => ({ ...process.env, WINEPREFIX: dirname(dirname(this.programs)), WINEDEBUG: '-all' });

  private async make(login: string, folder: string): Promise<void> {
    const from = join(this.programs, 'MetaTrader 5'), fresh = `${folder}.new`;
    await rm(fresh, { recursive: true, force: true });
    await mkdir(dirname(folder), { recursive: true });
    await copy(from, fresh);
    const charts = join(fresh, 'MQL5/Profiles/Charts/Default');
    await mkdir(charts, { recursive: true });
    await writeFile(join(charts, 'chart01.chr'), utf16(chartFile(login)));
    await writeFile(join(charts, 'order.wnd'), utf16('chart01.chr\n'));
    await rename(fresh, folder);
  }
  /** Puts the current PulseCopier into the terminal and compiles it with MT5's own compiler. */
  private async install(folder: string): Promise<void> {
    const experts = join(folder, 'MQL5/Experts'), source = readFileSync(join(fileURLToPath(new URL('.', import.meta.url)), ...(import.meta.url.includes('/dist/') ? ['..', '..'] : ['..']), 'mt5', SOURCE)), ready = join(experts, 'PulseCopier.ex5');
    if (existsSync(ready) && (await readFile(join(experts, SOURCE)).catch(() => Buffer.alloc(0))).equals(source)) return;
    await mkdir(experts, { recursive: true });
    await rm(ready, { force: true });
    await writeFile(join(experts, SOURCE), source);
    await output(this.wine, ['metaeditor64.exe', `/compile:MQL5\\Experts\\${SOURCE}`, '/log:MQL5\\Experts\\PulseCopier.log'], { cwd: folder, env: this.env() });
    if (existsSync(ready)) return;
    await rm(join(experts, SOURCE), { force: true }); // so that the next try compiles again
    const log = await readFile(join(experts, 'PulseCopier.log'), 'utf16le').catch(() => '');
    throw new AccountError(`MetaEditor could not compile PulseCopier. ${log.split(/\r?\n/).filter((l) => /error/i.test(l)).slice(0, 2).join(' ')}`.trim());
  }
}
