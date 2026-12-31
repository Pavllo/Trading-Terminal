// One small HTTP service: static frontend, market-data API, and the endpoint MT5 polls.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { isTimeframe, type ApiError } from '../shared/protocol.ts';
import { Bridge, BridgeError, type BarsQuery, type MarketData } from './bridge.ts';
import { Copier } from './copier.ts';
import { Demo } from './demo.ts';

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

export function createApp({ bridge = new Bridge(), demo = new Demo(), copier = new Copier(), root = '' }: { bridge?: Bridge; demo?: MarketData; copier?: Copier; root?: string } = {}): Server {
  return createServer(async (req, res) => {
    const gone = new AbortController();
    res.on('close', () => { if (!res.writableFinished) gone.abort(); });
    const json = (code: number, body: unknown) => {
      if (res.destroyed) return;
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
    };
    // Only answer to local names, so a website cannot reach this service through DNS tricks.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') return void res.writeHead(403).end();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const source = url.searchParams.get('source') === 'demo' ? demo : bridge;
    try {
      if (url.pathname === '/bridge' || url.pathname.startsWith('/copier/')) {
        // The custom header stops ordinary web pages from posting here.
        if (req.method !== 'POST' || req.headers['x-pulse-bridge'] !== '1') return void res.writeHead(403).end();
        const body = await readBody(req);
        const reply = url.pathname === '/bridge' ? await bridge.poll(body, gone.signal)
          : url.pathname === '/copier/lead' ? copier.onLead(body)
          : url.pathname === '/copier/follow' ? await copier.onFollow(body, gone.signal) : null;
        if (reply === null) res.writeHead(404).end();
        else if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(reply);
      } else if (req.method !== 'GET') {
        res.writeHead(405).end();
      } else if (url.pathname === '/api/copier') {
        json(200, copier.status());
      } else if (url.pathname.startsWith('/api/')) {
        const body = await api(url.pathname.slice(5), url.searchParams, source, gone.signal);
        json(body === undefined ? 404 : 200, body ?? { error: 'bad-request', message: 'Unknown endpoint', status: source.status() });
      } else if (url.pathname === '/PulseBridge.mq5') {
        await serveFile(join(root, '..', '..', 'mt5'), url.pathname, res);
      } else {
        await serveFile(root, decodeURIComponent(url.pathname), res);
      }
    } catch (e) {
      const error = failure(e, source.status());
      json({ offline: 503, timeout: 504, mt5: 502, 'old-ea': 501, 'bad-request': 400 }[error.error], error);
    }
  });
}
