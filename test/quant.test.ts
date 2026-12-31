import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { BetaMessageStream } from '@anthropic-ai/sdk/lib/BetaMessageStream';
import { Agents } from '../server/agents.ts';
import { createApp } from '../server/app.ts';
import { Quant } from '../server/quant.ts';
import { TOOLS, mistake } from '../shared/tools.ts';
import { fakeClaude, type Reply } from './fake-claude.ts';

const cleanup: (() => unknown)[] = [];
after(async () => { for (const f of cleanup) await f(); });
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE']) delete process.env[k];

async function setup(replies: Reply[] = []) {
  const home = await mkdtemp(join(tmpdir(), 'pulse-')), { server: claude, seen } = fakeClaude(replies), agents = new Agents(2000);
  process.env.ANTHROPIC_CONFIG_DIR = join(home, 'none');
  await new Promise<void>((r) => claude.listen(0, '127.0.0.1', r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(claude.address() as AddressInfo).port}`;
  const server = createApp({ quant: new Quant(home), agents });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanup.push(() => server.closeAllConnections(), () => server.close(), () => claude.close(), () => rm(home, { recursive: true }));
  const call = (path: string, body?: unknown, headers: Record<string, string> = { 'X-Pulse': '1' }) => fetch(base + path, { headers, ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }) });
  return { home, seen, call, base, agents };
}
const KEY = 'sk-ant-test-0123456789abcdefghijkl';

test('the key stays in a private file and is never sent back to the page', async () => {
  const { home, call } = await setup();
  assert.deepEqual(await (await call('/api/quant')).json(), { ready: false, from: null });
  assert.equal((await call('/api/quant/key', { key: 'hunter2' })).status, 400);
  const reply = await (await call('/api/quant/key', { key: ` ${KEY}\n` })).text();
  assert.deepEqual(JSON.parse(reply), { ready: true, from: 'key' });
  assert.equal(await readFile(join(home, 'anthropic-key'), 'utf8'), KEY);
  if (process.platform !== 'win32') assert.equal((await stat(join(home, 'anthropic-key'))).mode & 0o777, 0o600);
  assert.deepEqual(await (await call('/api/quant/key', { key: '' })).json(), { ready: false, from: null });
});

test('other websites cannot use the chat, the key or the agent connection', async () => {
  const { call, base } = await setup();
  assert.equal((await call('/api/quant', undefined, {})).status, 403);
  assert.equal((await call('/api/quant/key', { key: KEY }, { 'X-Pulse': '1', Origin: 'https://example.com' })).status, 403);
  assert.equal((await call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'Content-Type': 'application/json', Origin: 'https://example.com' })).status, 403);
  assert.equal((await call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await fetch(`${base}/mcp`)).status, 405);
});

test('a conversation reaches Claude complete and its answer streams back', async () => {
  const { call, seen } = await setup([{ stop: 'tool_use', blocks: [{ type: 'thinking', thinking: 'Reading the candles.' }, { type: 'text', text: 'Let me look at the chart first.' }, { type: 'tool_use', id: 'toolu_1', name: 'get_candles', input: { count: 50 } }] }]);
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }];
  assert.equal((await call('/api/quant/chat', { model: 'claude-opus-5-6', messages })).status, 401);
  await call('/api/quant/key', { key: KEY });
  assert.equal((await call('/api/quant/chat', { model: 'gpt-5', messages })).status, 400);
  const res = await call('/api/quant/chat', { model: 'claude-opus-5-6', messages });
  assert.equal(res.status, 200);
  const message = await BetaMessageStream.fromReadableStream(res.body!).finalMessage();
  assert.equal(message.stop_reason, 'tool_use');
  assert.deepEqual(message.content.map((b) => b.type), ['thinking', 'text', 'tool_use']);
  assert.deepEqual((message.content[2] as { input: unknown }).input, { count: 50 });
  const { headers, body } = seen[0]!;
  assert.equal(headers.authorization, `Bearer ${KEY}`);
  assert.match(String(headers['anthropic-beta']), /server-side-fallback-2026-07-01/);
  assert.deepEqual(body.messages, messages);
  assert.equal(body.fallbacks, 'default');
  assert.equal(body.tools.length, TOOLS.length);
  assert.ok(!body.tools.some((t) => /trade|order|close|buy|sell/i.test(t.name)), 'no tool can trade');
  await (await call('/api/quant/chat', { model: 'claude-haiku-5-5', messages })).text();
  assert.equal(seen[1]!.body.fallbacks, undefined);
});

test('errors of the account are explained', async () => {
  const { call } = await setup([{ stop: '', blocks: [], status: 401 }, { stop: '', blocks: [], status: 400, error: 'Your credit balance is too low' }]);
  await call('/api/quant/key', { key: KEY });
  const ask = async () => { const r = await call('/api/quant/chat', { model: 'claude-opus-5-6', messages: [{ role: 'user', content: 'Hi' }] }); return [r.status, ((await r.json()) as { message: string }).message] as const; };
  const [code, text] = await ask();
  assert.equal(code, 401);
  assert.match(text, /did not accept/);
  assert.match((await ask())[1], /no credit left/);
});

test('tool input is checked before anything happens', () => {
  const tool = (n: string) => TOOLS.find((t) => t.name === n)!.input;
  assert.equal(mistake(tool('get_candles'), { count: 100, timeframe: '60' }), null);
  assert.match(mistake(tool('get_candles'), {})!, /count is missing/);
  assert.match(mistake(tool('get_candles'), { count: 501 })!, /from 1 to 500/);
  assert.match(mistake(tool('get_candles'), { count: 5, timeframe: '7' })!, /one of/);
  assert.match(mistake(tool('draw'), { items: [{ shape: 'box', points: [{ time: 'x' }] }] })!, /price is missing/);
  assert.match(mistake(tool('get_chart'), { x: 1 })!, /not known/);
});

const JSON_TYPE = { 'Content-Type': 'application/json' };
test('an agent that begins with initialize can use the charts once this is allowed', async () => {
  const { call } = await setup();
  const mcp = async (method: string, params: object = {}, id: number | undefined = 1) => call('/mcp', { jsonrpc: '2.0', ...(id && { id }), method, params }, JSON_TYPE);
  const hello = (await (await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })).json()) as { result: { protocolVersion: string; capabilities: object } };
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  assert.equal((await call('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, JSON_TYPE)).status, 202);
  const { result } = (await (await mcp('tools/list')).json()) as { result: { tools: { name: string; inputSchema: object }[] } };
  assert.deepEqual(result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  const off = (await (await mcp('tools/call', { name: 'get_chart', arguments: {} })).json()) as { result: { isError: boolean; content: { text: string }[] } };
  assert.equal(off.result.isError, true);
  assert.match(off.result.content[0]!.text, /switch on/);

  const job = call('/api/agents/next', {}); // what an open window does
  await new Promise((r) => setTimeout(r, 50));
  const answer = mcp('tools/call', { name: 'get_candles', arguments: { count: 10 } });
  const { id, tool, input, agent } = (await (await job).json()) as { id: string; tool: string; input: unknown; agent: string };
  assert.deepEqual([tool, input, agent], ['get_candles', { count: 10 }, 'claude-code']);
  await call('/api/agents/done', { id, reply: { text: 'time,open', image: 'AAAA' } });
  const done = (await (await answer).json()) as { result: { isError: boolean; content: object[] } };
  assert.deepEqual(done.result, { content: [{ type: 'text', text: 'time,open' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }], isError: false });
  const bad = (await (await mcp('tools/call', { name: 'get_candles', arguments: { count: 0 } })).json()) as { result: { isError: boolean } };
  assert.equal(bad.result.isError, true);
});

test('an agent of the 2026-07-28 revision works without initialize', async () => {
  const { call } = await setup(), META = 'io.modelcontextprotocol/';
  const mcp = async (method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, version = '2026-07-28') => {
    const r = await call('/mcp', { jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: { [`${META}protocolVersion`]: version, [`${META}clientInfo`]: { name: 'codex', version: '1' }, [`${META}clientCapabilities`]: {} } } }, { ...JSON_TYPE, 'MCP-Protocol-Version': version, 'Mcp-Method': method, ...headers });
    return { status: r.status, body: (await r.json()) as { result: Record<string, unknown>; error: { code: number; data: { supported: string[] } } } };
  };
  const found = await mcp('server/discover');
  assert.equal(found.body.result.resultType, 'complete');
  assert.ok((found.body.result.supportedVersions as string[]).includes('2026-07-28'));
  assert.equal((await mcp('tools/list')).body.result.cacheScope, 'public');
  assert.equal((await mcp('tools/call', { name: 'get_chart', arguments: {} })).body.error.code, -32020);
  assert.equal((await mcp('tools/call', { name: 'get_chart', arguments: {} }, { 'Mcp-Name': 'get_chart' })).body.result.isError, true);
  const old = await mcp('tools/list', {}, {}, '1900-01-01');
  assert.equal(old.status, 400);
  assert.equal(old.body.error.code, -32022);
  assert.equal((await mcp('resources/list')).status, 404);
});
