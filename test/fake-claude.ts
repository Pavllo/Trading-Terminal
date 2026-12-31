// Stands in for the Anthropic API in tests: answers each request with the next scripted reply, as a stream.
import { createServer, type Server } from 'node:http';

type Block = { type: 'text'; text: string } | { type: 'thinking'; thinking: string } | { type: 'tool_use'; id: string; name: string; input: unknown };
export interface Reply { stop: string; blocks: Block[]; status?: number; error?: string }
export interface Seen { headers: Record<string, unknown>; body: { model: string; messages: { role: string; content: never }[]; system: string; tools: { name: string; eager_input_streaming?: boolean }[]; [k: string]: unknown } }

export function fakeClaude(replies: Reply[], delay = 0): { server: Server; seen: Seen[] } {
  const seen: Seen[] = [], pause = () => new Promise((r) => setTimeout(r, delay));
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    seen.push({ headers: req.headers, body: JSON.parse(text) as Seen['body'] });
    const r = replies[Math.min(seen.length, replies.length) - 1]!;
    if (r.status) return void res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'error', message: r.error ?? 'No' } }));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 200, cache_creation_input_tokens: 0 } } });
    for (const [index, b] of r.blocks.entries()) {
      const [open, parts]: [object, object[]] = b.type === 'text' ? [{ type: 'text', text: '' }, b.text.match(/[^]{1,12}/g)!.map((t) => ({ type: 'text_delta', text: t }))]
        : b.type === 'thinking' ? [{ type: 'thinking', thinking: '', signature: '' }, [{ type: 'thinking_delta', thinking: b.thinking }, { type: 'signature_delta', signature: 'sig' }]]
        : [{ type: 'tool_use', id: b.id, name: b.name, input: {} }, JSON.stringify(b.input).match(/[^]{1,40}/g)!.map((t) => ({ type: 'input_json_delta', partial_json: t }))];
      send('content_block_start', { index, content_block: open });
      for (const delta of parts) { send('content_block_delta', { index, delta }); if (delay) await pause(); }
      send('content_block_stop', { index });
    }
    send('message_delta', { delta: { stop_reason: r.stop, stop_sequence: null }, usage: { output_tokens: 80 } });
    send('message_stop', {});
    res.end();
  });
  return { server, seen };
}
