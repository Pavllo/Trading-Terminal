// The Quant chat. It passes the conversation on to Claude with the person's own account and streams the answer back.
// The key stays in this service. The page never gets to see it.
import Anthropic from '@anthropic-ai/sdk';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ServerResponse } from 'node:http';
import { INSTRUCTIONS, TOOLS } from '../shared/tools.ts';

export const MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'];
export interface QuantStatus { ready: boolean; from: 'key' | 'environment' | 'login' | null }
export class QuantError extends Error {
  readonly code: number;
  constructor(code: number, message: string) { super(message); this.code = code; }
}

export class Quant {
  private readonly folder: string;
  constructor(folder = process.env.PULSE_HOME ?? join(homedir(), '.pulse-charts')) { this.folder = folder; }
  private get file() { return join(this.folder, 'anthropic-key'); }
  private async key(): Promise<string | null> { return (await readFile(this.file, 'utf8').catch(() => '')).trim() || null; }

  async status(): Promise<QuantStatus> {
    if (await this.key()) return { ready: true, from: 'key' };
    if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return { ready: true, from: 'environment' };
    // A sign-in made with "ant auth login". The SDK finds and renews it by itself.
    const config = process.env.ANTHROPIC_CONFIG_DIR ?? (process.platform === 'win32' ? join(process.env.APPDATA ?? homedir(), 'Anthropic') : join(homedir(), '.config', 'anthropic'));
    const profile = process.env.ANTHROPIC_PROFILE ?? ((await readFile(join(config, 'active_config'), 'utf8').catch(() => '')).trim() || 'default');
    return (await readFile(join(config, 'credentials', `${profile}.json`), 'utf8').catch(() => '')) ? { ready: true, from: 'login' } : { ready: false, from: null };
  }
  async setKey(key: string): Promise<QuantStatus> {
    const k = key.trim();
    if (!k) await rm(this.file, { force: true });
    else {
      if (!/^sk-ant-[\w-]{20,}$/.test(k)) throw new QuantError(400, 'That does not look like an Anthropic API key. It starts with sk-ant-.');
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      await writeFile(this.file, k, { mode: 0o600 });
      await chmod(this.file, 0o600);
    }
    return this.status();
  }
  async chat(body: string, res: ServerResponse, signal: AbortSignal): Promise<void> {
    const { model, messages } = JSON.parse(body) as { model?: string; messages?: Anthropic.Beta.BetaMessageParam[] };
    if (!model || !MODELS.includes(model) || !Array.isArray(messages) || !messages.length) throw new QuantError(400, 'The request is not complete.');
    if (!(await this.status()).ready) throw new QuantError(401, 'Quant is not connected to an Anthropic account yet.');
    const apiKey = await this.key(), client = new Anthropic({ ...(apiKey && { apiKey }), maxRetries: 2 });
    try {
      const stream = client.beta.messages.stream({
        model, max_tokens: 64_000, messages, system: INSTRUCTIONS, cache_control: { type: 'ephemeral' },
        thinking: { type: 'adaptive', display: 'updates' }, output_config: { effort: 'medium' },
        tools: TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true })),
        // A request that a safety check stops by mistake is tried again on another model. Haiku has no such second try.
        ...(model !== 'claude-haiku-5-5' && { fallbacks: 'default' as const }),
        betas: ['thinking-display-updates-2026-08-18', ...(model !== 'claude-haiku-5-5' ? ['server-side-fallback-2026-07-01' as const] : [])],
      }, { signal });
      await stream.withResponse(); // API errors come up here, while a proper answer is still possible
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      Readable.fromWeb(stream.toReadableStream() as Parameters<typeof Readable.fromWeb>[0]).on('error', () => res.destroy()).pipe(res);
    } catch (e) {
      throw new QuantError(...explain(e));
    }
  }
}
function explain(e: unknown): [number, string] {
  if (e instanceof Anthropic.AuthenticationError) return [401, 'Anthropic did not accept the key or sign-in. Connect again in the Quant settings.'];
  if (e instanceof Anthropic.PermissionDeniedError) return [403, `This Anthropic account may not use the model. ${e.message}`];
  if (e instanceof Anthropic.RateLimitError) return [429, 'The limit of your Anthropic account is reached. Wait a little and try again.'];
  if (e instanceof Anthropic.BadRequestError) return [400, /credit balance/i.test(e.message) ? 'Your Anthropic account has no credit left. Add some in the Claude Console under Billing.' : `Anthropic refused the request: ${e.message}`];
  if (e instanceof Anthropic.APIConnectionError) return [502, 'Anthropic could not be reached. Check your internet connection.'];
  if (e instanceof Anthropic.APIError) return [502, `Anthropic answered with an error: ${e.message}`];
  return [502, e instanceof Error ? e.message : String(e)];
}
