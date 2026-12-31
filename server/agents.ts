// Lets an assistant on this computer (Claude Code, Codex, the ChatGPT desktop app) use the charts through MCP.
// It answers only while the person has switched this on in an open Pulse Charts window, which does the work.
import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { INSTRUCTIONS, TOOLS, mistake, type ToolReply } from '../shared/tools.ts';

export interface AgentJob { id: string; tool: string; input: unknown; agent: string }
interface Running { job: AgentJob; taken: boolean; done(reply: ToolReply): void }
interface Rpc { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: Record<string, unknown> }
export interface McpAnswer { code: number; body?: unknown }

const OLD = ['2025-11-25', '2025-06-18', '2025-03-26'], NOW = '2026-07-28', META = 'io.modelcontextprotocol/';
const ME = { name: 'pulse-charts', title: 'Pulse Charts', version: '2.0.0' };
const GUIDE = INSTRUCTIONS.replace(/^.*\n/, 'Pulse Charts is a charting app that shows prices from the person\'s own MetaTrader 5 terminal.\n').replace('Every message from the person comes with a short note on the active chart.', 'Call get_chart to see what is on screen.');
const OFF = 'Pulse Charts is not open to agents. Ask the person to open Pulse Charts in a browser and switch on "Let agents use the charts" in the Quant panel.';

export class Agents {
  private readonly running = new Map<string, Running>();
  private waiting: ((job: AgentJob | null) => void) | null = null;
  private seen = 0;
  private lastAgent: { name: string; at: number } | null = null;
  private readonly patience: number;
  constructor(patience = 45_000) { this.patience = patience; }

  status() { return { listening: this.open(), agent: this.lastAgent }; }
  private open() { return !!this.waiting || Date.now() - this.seen < 5000; }

  /** The Pulse Charts window asks for work here and holds the line for up to 25 seconds. */
  async next(signal: AbortSignal): Promise<AgentJob | null> {
    this.waiting?.(null);
    const ready = [...this.running.values()].find((r) => !r.taken);
    this.seen = Date.now();
    if (ready) { ready.taken = true; return ready.job; }
    return new Promise((resolve) => {
      const finish = (job: AgentJob | null) => { clearTimeout(timer); signal.removeEventListener('abort', gone); if (this.waiting === finish) this.waiting = null; this.seen = job || !signal.aborted ? Date.now() : 0; resolve(job); };
      const gone = () => finish(null), timer = setTimeout(() => finish(null), 25_000);
      signal.addEventListener('abort', gone);
      this.waiting = finish;
    });
  }
  finish(id: string, reply: ToolReply): boolean {
    const r = this.running.get(id);
    r?.done(reply);
    return !!r;
  }
  private call(tool: string, input: unknown, agent: string, signal: AbortSignal): Promise<ToolReply> {
    if (!this.open()) return Promise.resolve({ text: OFF, failed: true });
    const id = randomUUID();
    return new Promise((resolve) => {
      const done = (reply: ToolReply) => { clearTimeout(timer); this.running.delete(id); resolve(reply); };
      const timer = setTimeout(() => done({ text: 'The Pulse Charts window did not answer in time.', failed: true }), this.patience);
      signal.addEventListener('abort', () => done({ text: 'Cancelled', failed: true }));
      const r: Running = { job: { id, tool, input, agent }, taken: false, done };
      this.running.set(id, r);
      if (this.waiting) { r.taken = true; this.waiting(r.job); }
    });
  }

  /** One MCP message. Knows the current revision and the older ones that begin with "initialize". */
  async mcp(message: Rpc, headers: IncomingHttpHeaders, signal: AbortSignal): Promise<McpAnswer> {
    const { id, method, params = {} } = message ?? {};
    const error = (code: number, number: number, text: string, data?: unknown): McpAnswer => ({ code, body: { jsonrpc: '2.0', ...(id !== undefined && { id }), error: { code: number, message: text, ...(data !== undefined && { data }) } } });
    if (message?.jsonrpc !== '2.0' || typeof method !== 'string') return error(400, -32600, 'Invalid request');
    if (id === undefined || id === null) return { code: 202 };
    const meta = (params._meta ?? {}) as Record<string, unknown>, asked = meta[`${META}protocolVersion`], modern = asked !== undefined;
    if (modern) {
      if (asked !== NOW) return error(400, -32022, 'Unsupported protocol version', { supported: [NOW, ...OLD], requested: asked });
      const wrong = headers['mcp-protocol-version'] !== asked ? 'MCP-Protocol-Version' : headers['mcp-method'] !== method ? 'Mcp-Method' : method === 'tools/call' && plain(headers['mcp-name']) !== params.name ? 'Mcp-Name' : null;
      if (wrong) return error(400, -32020, `Header mismatch: ${wrong} is missing or does not match the message`);
    } else if (method !== 'initialize' && headers['mcp-protocol-version'] && !OLD.includes(String(headers['mcp-protocol-version']))) return error(400, -32022, 'Unsupported protocol version', { supported: [NOW, ...OLD], requested: headers['mcp-protocol-version'] });
    const result = (r: object, cache = false): McpAnswer => ({ code: 200, body: { jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...r, ...(cache && { ttlMs: 3_600_000, cacheScope: 'public' }), _meta: { [`${META}serverInfo`]: ME } } : r } });

    if (method === 'initialize' && !modern) {
      this.meet((params.clientInfo as { name?: unknown } | undefined)?.name);
      return result({ protocolVersion: OLD.includes(String(params.protocolVersion)) ? params.protocolVersion : OLD[0], capabilities: { tools: {} }, serverInfo: ME, instructions: GUIDE });
    }
    if (modern) this.meet((meta[`${META}clientInfo`] as { name?: unknown } | undefined)?.name);
    if (method === 'ping' && !modern) return result({});
    if (method === 'server/discover' && modern) return result({ supportedVersions: [NOW, ...OLD], capabilities: { tools: {} }, instructions: GUIDE }, true);
    if (method === 'tools/list') return result({ tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.input, annotations: { readOnlyHint: !t.changes, destructiveHint: t.name.startsWith('remove'), openWorldHint: false } })) }, true);
    if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === params.name), input = params.arguments ?? {};
      if (!tool) return error(modern ? 400 : 200, -32602, `Unknown tool: ${String(params.name)}`);
      const wrong = mistake(tool.input, input), reply = wrong ? { text: wrong, failed: true } : await this.call(tool.name, input, this.lastAgent?.name ?? 'An agent', signal);
      return result({ content: [{ type: 'text', text: reply.text }, ...('image' in reply && reply.image ? [{ type: 'image', data: reply.image, mimeType: 'image/png' }] : [])], isError: !!reply.failed });
    }
    return error(modern ? 404 : 200, -32601, `Method not found: ${method}`);
  }
  private meet(name: unknown): void { this.lastAgent = { name: typeof name === 'string' && name ? name.slice(0, 60) : this.lastAgent?.name ?? 'An agent', at: Date.now() }; }
}
const plain = (h: string | string[] | undefined) => { const m = /^=\?base64\?(.*)\?=$/.exec(String(h ?? '')); return m ? Buffer.from(m[1]!, 'base64').toString('utf8') : h; };
