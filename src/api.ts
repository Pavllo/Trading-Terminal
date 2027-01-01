import type { ApiError, BarsReply, Source, Status } from '../shared/protocol.ts';
import { pause } from './clock.ts';

/** `service` means the local Pulse Charts service itself did not answer. */
export class ApiFailure extends Error {
  readonly kind: ApiError['error'] | 'service';
  readonly status: Status | null;
  constructor(kind: ApiFailure['kind'], message: string, status: Status | null) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

export type Params = Record<string, string | number | string[]>;
export type Request = <T>(path: string, source: Source, params: Params, signal?: AbortSignal) => Promise<T>;

export const createRequest = (base = ''): Request => async <T>(path: string, source: Source, params: Params, signal?: AbortSignal) => {
  const query = new URLSearchParams({ source });
  for (const [k, v] of Object.entries(params)) for (const item of [v].flat()) query.append(k, String(item));
  let res: Response, body: unknown;
  try {
    res = await fetch(`${base}/api/${path}?${query}`, signal ? { signal } : {});
    body = await res.json();
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiFailure('service', 'The Pulse Charts service is not running. Start Pulse Charts again.', null);
  }
  if (!res.ok) {
    const { error, message, status } = body as ApiError;
    throw new ApiFailure(error, message, status);
  }
  return body as T;
};

/**
 * Keeps many charts within the six connections a browser opens to one site. The updates of all charts are
 * sent as one request, and only a few history downloads run at a time.
 */
export function pooled(request: Request): Request {
  type Waiting = { chart: string; resolve(reply: unknown): void; reject(error: unknown): void; signal: AbortSignal | undefined };
  const groups = new Map<Source, Waiting[]>();
  const flush = async (source: Source) => {
    const group = groups.get(source)!.filter((w) => !w.signal?.aborted);
    groups.delete(source);
    if (!group.length) return;
    try {
      const replies = await request<(BarsReply | ApiError)[]>('updates', source, { chart: group.map((w) => w.chart) });
      group.forEach((w, i) => {
        const r = replies[i]!;
        if ('error' in r) w.reject(new ApiFailure(r.error, r.message, r.status));
        else w.resolve(r);
      });
    } catch (e) {
      for (const w of group) w.reject(e);
    }
  };

  let running = 0;
  const line: (() => void)[] = [];
  const turn = async <T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (running >= 3) await new Promise<void>((go) => line.push(go));
    running++;
    try {
      signal?.throwIfAborted();
      return await work();
    } finally {
      running--;
      line.shift()?.();
    }
  };

  return <T>(path: string, source: Source, params: Params, signal?: AbortSignal): Promise<T> => {
    if (path !== 'bars') return path === 'symbols' || path === 'ticks' || path === 'deals' ? turn(() => request<T>(path, source, params, signal), signal) : request<T>(path, source, params, signal);
    if (params.since === undefined) return turn(() => request<T>(path, source, params, signal), signal);
    return new Promise<T>((resolve, reject) => {
      const chart = [params.symbol, params.tf, params.since, params.opens].join('\t');
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      const waiting = { chart, resolve: resolve as Waiting['resolve'], reject, signal };
      const group = groups.get(source);
      if (group) group.push(waiting);
      else {
        groups.set(source, [waiting]);
        void pause(15).then(() => flush(source));
      }
    });
  };
}
