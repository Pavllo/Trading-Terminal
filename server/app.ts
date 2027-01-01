// One small HTTP service: static frontend, market-data API, and the endpoint MT5 polls.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { isTimeframe, type ApiError } from '../shared/protocol.ts';
import type { ToolReply } from '../shared/tools.ts';
import about from '../package.json' with { type: 'json' };
import { AccountError, Accounts } from './accounts.ts';
import { Agents } from './agents.ts';
import { Bridge, BridgeError, type BarsQuery, type MarketData } from './bridge.ts';
import { Demo } from './demo.ts';
import { Quant, QuantError } from './quant.ts';
import { Terminals } from './terminals.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
};

class BadRequest extends Error {}

async function readBody(req: IncomingMessage, limit = 16 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new BadRequest('Body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const failure = (e: unknown, status: ApiError['status']): ApiError => ({
  error: e instanceof BridgeError ? e.kind : e instanceof BadRequest || e instanceof URIError ? 'bad-request' : 'mt5',
  message: e instanceof Error ? e.message : String(e),
  status,
});

const symbolParam = (v: string | null): string => {
  if (!v || v.length > 64 || /[\t\r\n]/.test(v)) throw new BadRequest('Missing or invalid symbol');
  return v;
};
const intParam = (v: string | null, fallback: number, max: number): number => {
  if (v === null) return fallback;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new BadRequest('Invalid number');
  return Math.min(n, max);
};

async function api(path: string, params: URLSearchParams, source: MarketData, signal: AbortSignal): Promise<unknown> {
  if (path === 'status') return source.status();
  if (path === 'symbols') return { symbols: await source.symbols(signal), status: source.status() };
  if (path === 'quotes') {
    const list = params.getAll('symbol').slice(0, 60).map(symbolParam);
    return { quotes: list.length ? await source.quotes(list, signal) : [], status: source.status() };
  }
  const symbol = () => symbolParam(params.get('symbol')), MSC = 32_503_680_000_000;
  if (path === 'book') { const s = symbol(); return { symbol: s, ...(await source.book(s, signal)), status: source.status() }; }
  if (path === 'ticks') {
    const s = symbol(), from = intParam(params.get('from'), 0, MSC), until = intParam(params.get('until'), MSC, MSC);
    return { symbol: s, ...(await source.ticks(s, from, until, signal)), status: source.status() };
  }
  if (path === 'deals') return { ...(await source.deals(intParam(params.get('from'), 0, MSC / 1000), intParam(params.get('until'), MSC / 1000, MSC / 1000), signal)), status: source.status() };
  if (path === 'updates') {
    // The newest candles of several charts at once. One that fails does not affect the others.
    return Promise.all(params.getAll('chart').slice(0, 200).map(async (text) => {
      try {
        const [symbol = null, tf, since = null, opens] = text.split('\t');
        if (!isTimeframe(tf)) throw new BadRequest('Unknown timeframe');
        const query: BarsQuery = { symbol: symbolParam(symbol), tf, mode: 'since', time: intParam(since, 0, 32_503_680_000), count: 5000, opens: opens === '1', tick: true };
        const result = await source.bars(query, signal);
        return { symbol: query.symbol, tf, ...result, status: source.status() };
      } catch (e) {
        return failure(e, source.status());
      }
    }));
  }
  if (path === 'bars') {
    const tf = params.get('tf');
    if (!isTimeframe(tf)) throw new BadRequest('Unknown timeframe');
    const mode = params.has('since') ? 'since' : params.has('before') ? 'before' : 'last';
    const query: BarsQuery = {
      symbol: symbolParam(params.get('symbol')), tf, mode,
      time: mode === 'last' ? 0 : intParam(params.get(mode), 0, 32_503_680_000),
      count: Math.max(1, intParam(params.get('count'), 500, 5000)),
      opens: params.get('opens') === '1', tick: mode !== 'before',
    };
    const result = await source.bars(query, signal);
    return { symbol: query.symbol, tf, ...result, status: source.status() };
  }
  return undefined;
}

const own = (origin: string, host: string | undefined) => origin === `http://${host}`;
const parse = (body: string): never => {
  try { return JSON.parse(body) as never; } catch { throw new BadRequest('Invalid JSON'); }
};

async function serveFile(root: string, path: string, res: ServerResponse): Promise<void> {
  const file = normalize(join(root, path === '/' ? 'index.html' : path));
  if (!file.startsWith(root + sep)) return void res.writeHead(403).end();
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    }).end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
}

export function createApp({ bridge = new Bridge(), demo = new Demo(), accounts = new Accounts(), terminals = new Terminals(), quant = new Quant(), agents = new Agents(), root = '' }: { bridge?: Bridge; demo?: MarketData; accounts?: Accounts; terminals?: Terminals; quant?: Quant; agents?: Agents; root?: string } = {}): Server {
  return createServer(async (req, res) => {
    const gone = new AbortController();
    res.on('close', () => { if (!res.writableFinished) gone.abort(); });
    const json = (code: number, body: unknown) => {
      if (res.destroyed || res.headersSent) return;
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
    };
    // Only answer to local names, so a website cannot reach this service through DNS tricks.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') return void res.writeHead(403).end();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const source = url.searchParams.get('source') === 'demo' ? demo : bridge;
    try {
      if (url.pathname === '/bridge') {
        // The custom header stops ordinary web pages from posting here.
        if (req.method !== 'POST' || req.headers['x-pulse-bridge'] !== '1') return void res.writeHead(403).end();
        const body = await readBody(req);
        const reply = await bridge.poll(body, gone.signal);
        if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(reply);
      } else if (url.pathname === '/mcp') {
        // Programs on this computer have no Origin. A web page always has one, and is turned away.
        if (req.headers.origin && !own(req.headers.origin, req.headers.host)) return void res.writeHead(403).end();
        if (req.method !== 'POST') return void res.writeHead(405, { Allow: 'POST' }).end();
        if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return void res.writeHead(415).end();
        const reply = await agents.mcp(parse(await readBody(req)), req.headers, gone.signal);
        if (reply.body === undefined) res.writeHead(reply.code).end();
        else json(reply.code, reply.body);
      } else if (/^\/api\/(quant|agents|accounts)/.test(url.pathname)) {
        if (req.headers['x-pulse'] !== '1' || (req.headers.origin && !own(req.headers.origin, req.headers.host))) return void res.writeHead(403).end();
        const post = req.method === 'POST', path = url.pathname.slice(5);
        if (path === 'quant' && !post) json(200, await quant.status());
        else if (path === 'quant/key' && post) json(200, await quant.setKey(String((parse(await readBody(req)) as { key?: unknown }).key ?? '')));
        else if (path === 'quant/chat' && post) await quant.chat(await readBody(req, 64 * 1024 * 1024), res, gone.signal);
        else if (path === 'accounts') {
          if (post) {
            const v = parse(await readBody(req)) as { put?: unknown; remove?: unknown; settings?: object; open?: unknown };
            if (v.put) accounts.put(v.put);
            if (v.remove) accounts.remove(String(v.remove));
            if (v.settings) accounts.set(v.settings);
            if (v.open) await terminals.open(String(v.open), accounts.status().accounts.find((a) => a.login === v.open)?.server ?? '');
          }
          json(200, { ...accounts.status(terminals.state), canOpen: terminals.supported, busy: terminals.busy });
        }
        else if (path === 'agents' && !post) json(200, agents.status());
        else if (path === 'agents/next' && post) json(200, await agents.next(gone.signal));
        else if (path === 'agents/done' && post) { const { id, reply } = parse(await readBody(req)) as unknown as { id: string; reply: ToolReply }; json(200, { ok: agents.finish(id, reply) }); }
        else res.writeHead(404).end();
      } else if (req.method !== 'GET') {
        res.writeHead(405).end();
      } else if (url.pathname === '/api/app') {
        json(200, { name: 'Pulse Charts', version: about.version });
      } else if (url.pathname.startsWith('/api/')) {
        const body = await api(url.pathname.slice(5), url.searchParams, source, gone.signal);
        json(body === undefined ? 404 : 200, body ?? { error: 'bad-request', message: 'Unknown endpoint', status: source.status() });
      } else if (url.pathname === '/PulseBridge.mq5' || url.pathname === '/PulseCopier.mq5') {
        await serveFile(join(root, '..', '..', 'mt5'), url.pathname, res);
      } else {
        await serveFile(root, decodeURIComponent(url.pathname), res);
      }
    } catch (e) {
      if (e instanceof AccountError) return void json(400, { message: e.message });
      if (e instanceof QuantError) return void json(e.code, { message: e.message });
      const error = failure(e, source.status());
      json({ offline: 503, timeout: 504, mt5: 502, 'old-ea': 501, 'bad-request': 400 }[error.error], error);
    }
  });
}
