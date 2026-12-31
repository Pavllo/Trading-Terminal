import type { ApiError, Source, Status } from '../shared/protocol.ts';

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
    throw new ApiFailure('service', 'The Pulse Charts service is not running. Start it again with npm start.', null);
  }
  if (!res.ok) {
    const { error, message, status } = body as ApiError;
    throw new ApiFailure(error, message, status);
  }
  return body as T;
};
