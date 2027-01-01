import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Accounts } from '../server/accounts.ts';
import { createApp } from '../server/app.ts';
import { Terminals, belongs, chartFile } from '../server/terminals.ts';
import { COPY, progress, readAccounts, type Account, type AccountsReply, type Live } from '../shared/accounts.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'pulse-accounts-'));

test('reads accounts from a copied dashboard or a list of numbers', () => {
  const page = '#10000646\nPhase 1\n$5,075.26\n•\n+1.5%\nFree Reset\nOngoing\n#10000645\nPhase 2\n$4,890.00\n-2.2%\nNew\n#10000644 Master $101,000.00 +1.0%';
  assert.deepEqual(readAccounts(page), [{ login: '10000646', size: 5000, phase: 'Phase 1' }, { login: '10000645', size: 5000, phase: 'Phase 2' }, { login: '10000644', size: 100_000, phase: 'Master' }]);
  assert.deepEqual(readAccounts('10000646, 10000645\n10000646').map((a) => a.login), ['10000646', '10000645']);
  assert.deepEqual(readAccounts('Balance $25000.00 and 12,345,678 nothing'), []);
});

test('measures target and losses the way the rules do', () => {
  const account: Account = { login: '1', name: '', size: 5000, phase: 'Phase 1', program: 'standard-5', server: '', copy: COPY };
  const live: Live = { server: '', company: '', connected: true, balance: 5100, equity: 4845, currency: 'USD', trade: [true, true, true], hedging: true, positions: 1, copies: 0, note: '', ea: '2.00', dayStart: 5100 };
  const p = progress(account, live);
  assert.deepEqual([p.target, p.daily, p.total], [8, 5, 10]);
  assert.deepEqual([p.gain.toFixed(2), p.day.toFixed(2), p.loss.toFixed(2)], ['-3.10', '5.00', '3.10']);
  assert.equal(progress({ ...account, phase: 'Phase 2' }, live).target, 5);
  assert.equal(progress({ ...account, phase: 'Master' }, live).target, null);
  assert.equal(progress({ ...account, program: '' }, live).daily, null);
});

const report = (o: { login?: string; session?: string; equity?: number; balance?: number; clock?: number; today?: number; connected?: number } = {}) =>
  `ACCOUNT\t2\t${o.session ?? 'C1'}\t${o.login ?? '111'}\tFundingPips2-SIM\tFundingPips\t${o.connected ?? 1}\t${o.balance ?? 5000}\t${o.equity ?? 5000}\tUSD\t111\t1\t${o.clock ?? 1_767_200_000}\t${o.today ?? 0}\t2.00\t0\tconnected\n`;

test('an account that reports is added, settings survive a restart, and bad values are refused', async () => {
  const folder = temp();
  try {
    const a = new Accounts({ folder, holdMs: 20 });
    assert.equal(await a.report(report()), 'OK\tnone\n');
    assert.equal(await a.report(report({ session: 'C2' })), 'WAIT\n'); // a second chart with the same account
    assert.match(await a.report('PULSE\t1'), /^ERROR/);
    a.put([{ login: '#222', size: 5000, phase: 'Phase 1', copy: { mode: 'live', maxLots: 2 } }]);
    a.set({ lead: '111' });
    assert.equal(a.status().accounts[1]!.copy.mode, 'test', 'nobody goes live by choosing a leading account');
    a.put([{ login: '222', copy: { mode: 'live' } }]);
    for (const bad of [[{ login: 'x' }], [{ login: '222', copy: { maxLots: 0 } }], [{ login: '222', copy: { mode: 'yes' } }], [{ login: '222', copy: { multiplier: 'NaN' } }], [], 'no']) assert.throws(() => a.put(bad));
    assert.throws(() => a.set({ lead: '999' }));
    assert.equal(statSync(join(folder, 'accounts.json')).mode & 0o777, 0o600);
    const again = new Accounts({ folder }).status();
    assert.deepEqual([again.settings.lead, again.accounts.length, again.accounts[1]!.copy.maxLots, again.accounts[1]!.copy.mode], ['111', 2, 2, 'live']);
    a.remove('111');
    assert.deepEqual([a.status().settings.lead, a.status().accounts[0]!.copy.mode], ['', 'test']);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test("today's loss starts from the higher of balance and equity at the broker's midnight", async () => {
  const folder = temp(), midnight = 20_455 * 86_400;
  try {
    const a = new Accounts({ folder }), start = () => a.status().accounts[0]!.live!.dayStart;
    await a.report(report({ clock: midnight - 2, balance: 5000, equity: 5060 }));
    assert.equal(start(), 5000);
    await a.report(report({ clock: midnight + 1, balance: 5000, equity: 5050 }));
    assert.equal(start(), 5050);
    await a.report(report({ clock: midnight + 600, balance: 4900, equity: 4900, today: -100 }));
    assert.equal(start(), 5050);
    await a.report(report({ connected: 0, clock: 0 }));
    assert.equal(a.status().accounts[0]!.live!.connected, false);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('only the app itself can change accounts', async () => {
  const folder = temp(), server = createApp({ accounts: new Accounts({ folder }), terminals: new Terminals({ programs: '' }) });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/accounts`, body = JSON.stringify({ put: [{ login: '5' }] });
  try {
    assert.equal((await fetch(url, { method: 'POST', body })).status, 403);
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(url, { method: 'POST', body, headers: { 'x-pulse': '1', origin: 'https://example.com' } })).status, 403);
    const r = (await (await fetch(url, { method: 'POST', body, headers: { 'x-pulse': '1' } })).json()) as AccountsReply;
    assert.deepEqual([r.accounts.length, r.accounts[0]!.copy.mode, r.canOpen], [1, 'off', false]);
    assert.equal((await fetch(url, { method: 'POST', body: '{"put":[{"login":"a"}]}', headers: { 'x-pulse': '1' } })).status, 400);
    assert.equal((await fetch(url, { method: 'POST', body: '{"open":"5"}', headers: { 'x-pulse': '1' } })).status, 400);
  } finally { server.close(); server.closeAllConnections(); rmSync(folder, { recursive: true, force: true }); }
});

test('makes a second MT5 without sign-ins, history or other programs', async () => {
  for (const [path, folder, wanted] of [['terminal64.exe', false, true], ['report.html', false, false], ['Config', true, true], ['Config/servers.dat', false, true], ['Config/accounts.dat', false, false], ['config/common.ini', false, false], ['Bases', true, false], ['MQL5/logs', true, false],
    ['MQL5/Experts', true, false], ['MQL5/Include/Trade/Trade.mqh', false, true], ['MQL5/Profiles/Charts', true, false], ['Sounds/ok.wav', false, true]] as const) assert.equal(belongs(path, folder), wanted, path);
  const home = temp(), programs = join(home, 'prefix/drive_c/Program Files'), first = join(programs, 'MetaTrader 5'), wine = join(home, 'wine'), calls = join(home, 'calls');
  try {
    for (const d of ['Config', 'Bases/Demo', 'MQL5/Experts']) mkdirSync(join(first, d), { recursive: true });
    for (const f of ['terminal64.exe', 'metaeditor64.exe', 'Config/servers.dat', 'Config/accounts.dat', 'Bases/Demo/x.hcc', 'MQL5/Experts/Mine.ex5']) writeFileSync(join(first, f), 'x');
    // Stands in for Wine: notes the call, and "compiles".
    writeFileSync(wine, `#!/bin/sh\necho "$PWD|$WINEPREFIX|$*" >> "${calls}"\ncase "$1" in metaeditor64.exe) echo x > MQL5/Experts/PulseCopier.ex5;; esac\n`);
    chmodSync(wine, 0o755);
    const t = new Terminals({ programs, wine }), folder = join(programs, 'Pulse Accounts/10000646');
    assert.equal(t.state('10000646'), 'none');
    await t.open('10000646', 'FundingPips2-SIM');
    await assert.rejects(t.open('../x', ''), /Unknown account/);
    assert.deepEqual(['Config/servers.dat', 'MQL5/Experts/PulseCopier.mq5', 'Config/accounts.dat', 'Bases', 'MQL5/Experts/Mine.ex5'].map((f) => existsSync(join(folder, f))), [true, true, false, false, false]);
    assert.equal(readFileSync(join(folder, 'pulse.ini'), 'utf8'), '[Common]\r\nLogin=10000646\r\nServer=FundingPips2-SIM\r\n');
    assert.equal(t.state('10000645'), 'none');
    const chart = readFileSync(join(folder, 'MQL5/Profiles/Charts/Default/chart01.chr'));
    assert.deepEqual([...chart.subarray(0, 2)], [0xff, 0xfe]);
    assert.match(chart.toString('utf16le'), /path=Experts\\PulseCopier\.ex5\r\n/);
    assert.notEqual(chartFile('10000646'), chartFile('10000645'));
    for (let i = 0; i < 100 && (!existsSync(calls) || !/terminal64/.test(readFileSync(calls, 'utf8'))); i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), [
      `${folder}|${join(home, 'prefix')}|metaeditor64.exe /compile:MQL5\\Experts\\PulseCopier.mq5 /log:MQL5\\Experts\\PulseCopier.log`,
      `${folder}|${join(home, 'prefix')}|terminal64.exe /portable /login:10000646 /config:pulse.ini`]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
