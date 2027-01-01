// The service side of the file exchange with MT5. ea.test.ts runs it together with the real PulseBridge.mq5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bridge } from '../server/bridge.ts';
import { Mailbox, terminals } from '../server/mailbox.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, what: string, ms = 5000) {
  for (const end = Date.now() + ms; !check(); await sleep(2)) if (Date.now() > end) assert.fail(`Timed out: ${what}`);
}
function place() {
  const files = mkdtempSync(join(tmpdir(), 'pulse-mt5-')), folder = join(files, 'PulseCharts');
  mkdirSync(folder);
  return { files, folder, end: () => rmSync(files, { recursive: true, force: true }) };
}
const hello = (session: string) => `PULSE\t1\t${session}\tServer\tCompany\t1\t1767200000\t1.30\t6235\n`;
function ask(folder: string, name: string, body: string) {
  writeFileSync(join(folder, `${name}.tmp`), body);
  renameSync(join(folder, `${name}.tmp`), join(folder, `${name}.ask`));
}

test('finds every terminal, also a broker\'s own one', () => {
  const home = mkdtempSync(join(tmpdir(), 'pulse-home-'));
  try {
    const mac = join(home, 'Library/Application Support/net.metaquotes.wine.metatrader5/drive_c/Program Files');
    const win = join(home, 'AppData/Roaming/MetaQuotes/Terminal');
    for (const p of [join(mac, 'MetaTrader 5/MQL5/Files'), join(mac, 'Some Broker MT5/MQL5/Files'), join(mac, 'Common Files'), join(mac, 'Pulse Accounts/42/MQL5/Files'), join(win, 'A1B2/MQL5/Files'), join(win, 'Common/Files'), join(home, 'odd/MQL5/Files')]) mkdirSync(p, { recursive: true });
    assert.deepEqual(terminals(home, {}, 'darwin').sort(), [join(mac, 'MetaTrader 5/MQL5'), join(mac, 'Pulse Accounts/42/MQL5'), join(mac, 'Some Broker MT5/MQL5')]);
    assert.deepEqual(terminals(home, { APPDATA: join(home, 'AppData/Roaming'), PULSE_MT5: join(home, 'odd') }, 'win32'), [join(home, 'odd/MQL5'), join(win, 'A1B2/MQL5')]);
    assert.deepEqual(terminals(join(home, 'nowhere'), {}, 'darwin'), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('answers a request, tells a second chart to wait, and clears only its own leftovers', async () => {
  const p = place(), bridge = new Bridge({ holdMs: 300 });
  for (const name of ['7-1.reply', '7-1.tmp', 'notes.csv']) {
    writeFileSync(join(p.folder, name), 'x');
    utimesSync(join(p.folder, name), 1, 1);
  }
  const box = new Mailbox((body, closed) => bridge.poll(body, closed), () => [p.folder]);
  try {
    assert.deepEqual(readdirSync(p.folder), ['notes.csv']);
    ask(p.folder, '7-2', hello('7'));
    await until(() => bridge.status().bridge === 'connected', 'first request');
    ask(p.folder, '8-1', hello('8'));
    await until(() => existsSync(join(p.folder, '8-1.reply')), 'second chart');
    assert.equal(readFileSync(join(p.folder, '8-1.reply'), 'utf8'), 'WAIT\n');
    const symbols = bridge.symbols().catch(() => null);
    await until(() => existsSync(join(p.folder, '7-2.reply')), 'work');
    assert.match(readFileSync(join(p.folder, '7-2.reply'), 'utf8'), /^OK\n\d+\tSYMBOLS\n/);
    ask(p.folder, '7-3', `${hello('7')}BEGIN\t1\nS\tEURUSD\tEUR\tUSD\t0\t4\t5\tEuro\tForex\t100000\t0.01\nEND\t1\n`);
    assert.equal((await symbols)![0]!.name, 'EURUSD');
  } finally { box.close(); p.end(); }
});
