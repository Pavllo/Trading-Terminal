// The Quant panel: a chat with Claude that can see and use the charts, and the switch that lets other agents do the same.
import type { BetaContentBlock, BetaContentBlockParam, BetaMessage, BetaMessageParam, BetaToolResultBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { registerIcon, registerSidePanel, registerWidgetAttachment } from '@luxalgo/vela/plugin';
import { createAiConversation } from '@luxalgo/vela-ui/ai-conversation';
import { createAiMessage } from '@luxalgo/vela-ui/ai-message';
import { createAiPromptInput } from '@luxalgo/vela-ui/ai-prompt-input';
import { createAiReasoning } from '@luxalgo/vela-ui/ai-reasoning';
import { createAiResponse } from '@luxalgo/vela-ui/ai-response';
import { createAiTool } from '@luxalgo/vela-ui/ai-tool';
import { highlight } from '../shared/pine.ts';
import type { ToolReply } from '../shared/tools.ts';
import { app } from './app.ts';
import { note, picture, titleOf, work } from './assistant.ts';
import { selectPart } from './capture.ts';
import { allChats, dropChat, keepChat, type Chat } from './chats.ts';
import { ICONS, button, confirmDialog, el, field, iconButton, id, openDialog, openMenu, select, svg } from './dom.ts';
import { isLeader, onOtherWindow } from './leader.ts';
import { openInEditor } from './pine.ts';
import { read, write } from './store.ts';

const MODELS: [string, string][] = [['claude-opus-5-6', 'Claude Opus 5.6'], ['claude-sonnet-5-6', 'Claude Sonnet 5.6'], ['claude-haiku-5-5', 'Claude Haiku 5.5']];
const MODEL = 'pulse.quant', AGENTS = 'pulse.agents', ROUNDS = 40;
let model = MODELS.find(([m]) => m === read(MODEL, ''))?.[0] ?? MODELS[0]![0];
const fresh = (): Chat => ({ id: id(), title: '', at: Date.now(), model, messages: [], read: 0, written: 0 });
let chat = fresh();

/** Requests to the local service. The extra header keeps other websites out. */
async function ask<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/${path}`, { headers: { 'X-Pulse': '1' }, ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }), ...(signal && { signal }) });
  const reply = (await res.json()) as T & { message?: string };
  if (!res.ok) throw new Error(reply.message ?? 'The Pulse Charts service did not answer.');
  return reply;
}
interface QuantStatus { ready: boolean; from: 'key' | 'environment' | 'login' | null }
let account: QuantStatus = { ready: false, from: null };

// Opening it: an account of the person's own

function connectForm(done: () => void): HTMLElement {
  const key = el<HTMLInputElement>('input', { type: 'password', class: 'wide', autocomplete: 'off', placeholder: 'sk-ant-…', 'aria-label': 'Anthropic API key' });
  const save = async () => { try { account = await ask('quant/key', { key: key.value }); key.value = ''; if (account.ready) app.toast('Quant is connected.', 'success'); done(); } catch (e) { app.toast((e as Error).message, 'error'); } };
  const again = async () => { account = await ask('quant'); if (!account.ready) app.toast('No sign-in was found yet.', 'error'); done(); };
  key.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') void save(); };
  return el('div', { class: 'p-connect' },
    el('p', {}, 'Quant answers with Claude through your own Anthropic account. Anthropic charges you for what you use, separately from any Claude subscription.'),
    el('h4', {}, 'Sign in from the terminal'), el('pre', { class: 'command' }, 'ant auth login'),
    el('p', { class: 'note' }, 'Needs the ', el('a', { href: 'https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart', target: '_blank', rel: 'noreferrer' }, 'ant command line tool'), '. ', button('I have signed in', () => void again(), 'link')),
    el('h4', {}, 'Or use an API key'), el('div', { class: 'p-inline' }, key, button('Connect', () => void save(), 'btn primary')),
    el('p', { class: 'note' }, 'Create one in the ', el('a', { href: 'https://platform.claude.com/settings/keys', target: '_blank', rel: 'noreferrer' }, 'Claude Console'), '. It is kept in a file on this computer that only you can read, and goes only to Anthropic.'),
    el('p', { class: 'note' }, 'What you write, pictures you attach and what Quant reads from the charts and the journal are sent to Anthropic.'));
}
function settingsDialog(changed: () => void): void {
  openDialog('Quant settings', (body) => {
    const draw = () => {
      const from = { key: 'the API key saved here', environment: 'the key from your environment', login: 'your terminal sign-in' };
      body.replaceChildren(
        field('Model', select(MODELS, model, (m) => { model = m; write(MODEL, m); changed(); draw(); })),
        el('p', { class: 'note' }, model === 'claude-opus-5-6' ? 'The strongest of the three, and the most expensive. Anthropic keeps its conversations for 30 days.' : model === 'claude-sonnet-5-6' ? 'Costs about half as much as Opus.' : 'The fastest and by far the cheapest. Weaker at writing scripts.'),
        account.ready ? el('div', { class: 'p-inline' }, el('span', {}, `Connected with ${from[account.from!]}.`), ...(account.from === 'key' ? [button('Delete the key', () => confirmDialog('Delete the API key', 'The key will be deleted from this computer. It stays valid in the Claude Console until you delete it there too.', 'Delete', () => void ask<QuantStatus>('quant/key', { key: '' }).then((s) => { account = s; changed(); draw(); })))] : [])) : connectForm(() => { changed(); draw(); }),
      );
    };
    draw();
  });
}

// Agents: Claude Code, Codex and the ChatGPT app can work on the charts through this window

let allowed = read(AGENTS, false), listening = false, agentLog: { at: number; agent: string; text: string }[] = [], agentsChanged = () => {};
async function serve(): Promise<void> {
  if (listening) return;
  listening = true;
  while (allowed) {
    if (!isLeader()) { await new Promise((r) => setTimeout(r, 2000)); continue; }
    try {
      const job = await ask<{ id: string; tool: string; input: unknown; agent: string } | null>('agents/next', {});
      if (!job) continue;
      if (!allowed) { await ask('agents/done', { id: job.id, reply: { text: 'The person switched agents off.', failed: true } }); break; }
      const reply = await work(job.tool, job.input);
      agentLog = [{ at: Date.now(), agent: job.agent, text: `${titleOf(job.tool)}${reply.failed ? ' (failed)' : ''}` }, ...agentLog].slice(0, 30);
      agentsChanged();
      await ask('agents/done', { id: job.id, reply });
    } catch { await new Promise((r) => setTimeout(r, 3000)); }
  }
  listening = false;
}
function agentsDialog(): void {
  const url = `http://127.0.0.1:${location.port || '80'}/mcp`;
  openDialog('Agents', (body) => {
    const copy = (text: string) => el('div', { class: 'p-copy' }, el('pre', { class: 'command' }, text), button('Copy', () => void navigator.clipboard.writeText(text).then(() => app.toast('Copied.', 'success'))));
    const log = el('div', { class: 'p-list free' }), draw = () => log.replaceChildren(...(agentLog.length ? agentLog.map((l) => el('div', { class: 'p-row' }, el('span', { class: 'p-main' }, el('b', {}, l.text), el('small', {}, `${l.agent}, ${new Date(l.at).toLocaleTimeString([], { hour12: false })}`)))) : [el('p', { class: 'empty' }, 'Nothing yet.')]));
    const box = el<HTMLInputElement>('input', { type: 'checkbox', checked: allowed, onchange: () => { allowed = box.checked; write(AGENTS, allowed); if (allowed) void serve(); } });
    agentsChanged = draw;
    draw();
    body.append(
      el('p', {}, 'An assistant that already runs on this computer can read the charts, draw on them and run Pine scripts. It uses your subscription there, so no API key is needed. It cannot trade.'),
      field('Let agents use the charts', box),
      el('h4', {}, 'Claude Code'), copy(`claude mcp add --transport http --scope user pulse-charts ${url}`),
      el('h4', {}, 'Codex'), copy(`codex mcp add pulse-charts --url ${url}`),
      el('h4', {}, 'ChatGPT desktop app'), el('p', { class: 'note' }, 'Settings, MCP servers, Add server, Streamable HTTP, then this address:'), copy(url),
      el('p', { class: 'note' }, 'Keep Pulse Charts open while the assistant works. What it reads goes to the company behind it.'),
      el('h4', {}, 'What agents did'), log);
  }, { onOpenChange: (o) => { if (!o) agentsChanged = () => {}; } });
}
onOtherWindow(AGENTS, () => { allowed = read(AGENTS, false); if (allowed) void serve(); });
registerWidgetAttachment({ id: 'pulse.quant', mount: () => { if (allowed) setTimeout(() => void serve(), 1500); return () => {}; } });

// The chat

const image = (data: string, media_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' = 'image/png'): BetaContentBlockParam => ({ type: 'image', source: { type: 'base64', media_type, data } });
async function toBlocks(files: readonly { url?: string; filename?: string; mediaType?: string }[]): Promise<BetaContentBlockParam[]> {
  return Promise.all(files.map(async (f): Promise<BetaContentBlockParam> => {
    const blob = await (await fetch(f.url!)).blob(), name = f.filename ?? 'file';
    if (blob.type.startsWith('image/')) { const map = await createImageBitmap(blob), c = document.createElement('canvas'); c.width = map.width; c.height = map.height; c.getContext('2d')!.drawImage(map, 0, 0); return image(await picture(c)); }
    if (blob.type === 'application/pdf') return { type: 'document', title: name, source: { type: 'base64', media_type: 'application/pdf', data: (await dataOf(blob)).split(',')[1]! } };
    return { type: 'document', title: name, source: { type: 'text', media_type: 'text/plain', data: await blob.text() } };
  }));
}
const dataOf = (b: Blob) => new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => fail(r.error); r.readAsDataURL(b); });
const NOTE = /^<chart>[^]*<\/chart>$/;
const paint = (code: string, language: string) => { if (!/^pine/i.test(language)) return null; const s = el('span', { class: 'p-pinecode' }); s.innerHTML = highlight(code); return s; };

type Row = { el: HTMLElement };
registerIcon('pulse-quant', svg(ICONS.spark));
registerSidePanel({
  id: 'pulse.quant', title: 'Quant', icon: 'pulse-quant', order: 8, width: 420, minWidth: 320, maxWidth: 900, resizable: true, placement: 'column',
  mount(_ctx, body, header) {
    body.classList.add('p-body', 'p-quant');
    let running: AbortController | null = null, stopped = false;
    const talk = createAiConversation({ label: 'Conversation with Quant' }), start = el('div', { class: 'p-start' }), foot = el('small', { class: 'foot num' });

    const pictureOf = async (part: boolean) => {
      const c = part ? (await selectPart())?.canvas : undefined;
      if (part && !c) return;
      const data = await picture(c), bytes = Uint8Array.from(atob(data), (x) => x.charCodeAt(0));
      input.addFiles([new File([bytes], part ? 'part of the chart.png' : 'chart.png', { type: 'image/png' })]);
      input.focus();
    };
    const Speech = (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;
    let hearing: Recognition | null = null;
    const mic = iconButton('<path d="M12 4a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0v-5A2.5 2.5 0 0 1 12 4ZM6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3"/>', 'Speak (your browser turns it into text)', () => {
      if (hearing) return hearing.stop();
      const r = (hearing = new Speech!()), before = input.value ? `${input.value.trimEnd()} ` : '';
      r.lang = navigator.language;
      r.interimResults = true;
      r.continuous = true;
      r.onresult = (e) => input.setValue(before + [...e.results].map((x) => x[0]!.transcript).join(''));
      r.onerror = (e) => { if (e.error !== 'aborted' && e.error !== 'no-speech') app.toast(e.error === 'not-allowed' ? 'Allow the microphone for this page first.' : 'Speech input does not work in this browser.', 'error'); };
      r.onend = () => { hearing = null; mic.setAttribute('aria-pressed', 'false'); input.focus(); };
      mic.setAttribute('aria-pressed', 'true');
      r.start();
    });
    const input = createAiPromptInput({
      placeholder: 'Ask about the chart, or describe a script', files: { accept: ['image/*', 'application/pdf', '.txt', '.pine', '.csv', '.json', '.md', '.log', '.mq4', '.mq5'], maxFiles: 8, maxFileSize: 20 * 1024 * 1024 },
      tools: el('span', { class: 'tools' }, iconButton(ICONS.camera, 'Attach a picture of the charts', () => void pictureOf(false).catch(() => app.toast('The picture could not be made.', 'error'))), iconButton('<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M9 9h6v6H9z"/>', 'Attach a part of the chart', () => void pictureOf(true).catch(() => app.toast('The picture could not be made.', 'error'))), Speech ? mic : null),
      onSubmit: async ({ text, files }) => { hearing?.stop(); await send(text, await toBlocks(files)); files.forEach((f) => f.url && URL.revokeObjectURL(f.url)); },
      onStop: () => { stopped = true; running?.abort(); },
      onFileReject: () => app.toast('Attach pictures, PDFs or text files of up to 20 MB.', 'error'),
    });
    input.textarea.addEventListener('keydown', (e) => e.stopPropagation());

    const add = (row: Row) => { talk.append(row.el); return row; };
    const said = (blocks: readonly BetaContentBlockParam[]) => {
      const text = blocks.flatMap((b) => (b.type === 'text' && !NOTE.test(b.text) ? [b.text] : [])).join('\n'), extra = blocks.flatMap((b): Node[] => {
        if (b.type === 'image' && b.source.type === 'base64') return [el('img', { src: `data:${b.source.media_type};base64,${b.source.data}`, alt: 'Attached picture' })];
        return b.type === 'document' ? [el('span', { class: 'p-file' }, b.title ?? 'File')] : [];
      });
      add(createAiMessage({ from: 'user', content: text, ...(extra.length && { attachments: el('span', { class: 'p-attached' }, ...extra) }) }));
    };
    const problem = (text: string, again?: () => void) => add({ el: el('div', { class: 'problem' }, text, again ? el('div', {}, button('Try again', again)) : null) });
    const answer = (streaming: boolean, text = '') => { const r = createAiResponse({ text, streaming, highlight: paint, size: 'sm' }); add(createAiMessage({ from: 'assistant', content: r.el })); return r; };
    /** A script written into the answer can go straight to the editor. */
    const offer = (text: string) => { const code = /```pine\w*\n([^]*?)```/i.exec(text)?.[1]; if (code) add({ el: el('div', { class: 'p-actions start' }, button('Open in the Pine editor', () => openInEditor('From Quant', code))) }); };
    const toolRow = (name: string) => { const t = createAiTool({ name: titleOf(name), state: 'running' }); add(t); return t; };
    const finishRow = (row: ReturnType<typeof toolRow>, content: BetaToolResultBlockParam['content'], failed: boolean) => {
      const text = typeof content === 'string' ? content : (content ?? []).flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n'), shot = typeof content === 'string' ? undefined : content?.find((c) => c.type === 'image');
      if (failed) { row.setError(text); row.setState('error'); return; }
      row.setOutput(shot?.type === 'image' && shot.source.type === 'base64' ? el('img', { src: `data:image/png;base64,${shot.source.data}`, alt: 'The charts' }) : el('pre', { class: 'p-out' }, text.length > 3000 ? `${text.slice(0, 3000)}\n…` : text));
      row.setState('completed');
    };
    const drawFoot = () => { const last = chat.read + chat.written; foot.textContent = last ? `${(chat.read / 1000).toFixed(0)}k tokens read, ${(chat.written / 1000).toFixed(1)}k written` : MODELS.find(([m]) => m === model)![1]; };
    /** The whole conversation again, after opening an earlier one. */
    const redraw = () => {
      talk.clear();
      const rows = new Map<string, ReturnType<typeof toolRow>>();
      for (const m of chat.messages) {
        const blocks = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : m.content ?? [];
        if (m.role === 'user' && blocks.some((b) => b.type !== 'tool_result')) said(blocks);
        for (const b of blocks) {
          if (b.type === 'tool_result') { const r = rows.get(b.tool_use_id); if (r) finishRow(r, b.content, !!b.is_error); }
          else if (m.role === 'assistant' && b.type === 'text' && b.text.trim()) { answer(false, b.text); offer(b.text); }
          else if (m.role === 'assistant' && b.type === 'thinking' && b.thinking.trim()) add({ el: el('p', { class: 'p-update' }, b.thinking) });
          else if (b.type === 'tool_use') { const r = toolRow(b.name); r.setInput(b.input); rows.set(b.id, r); }
        }
      }
      drawFoot();
      layout();
      talk.scrollToEnd('instant');
    };

    /** One answer of the model, shown while it arrives. */
    async function listen(signal: AbortSignal): Promise<{ message: BetaMessage; rows: Map<string, ReturnType<typeof toolRow>> }> {
      const [{ BetaMessageStream }, res] = await Promise.all([import('@anthropic-ai/sdk/lib/BetaMessageStream'), fetch('/api/quant/chat', { method: 'POST', headers: { 'X-Pulse': '1' }, body: JSON.stringify({ model: chat.model, messages: chat.messages }), signal })]);
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { message?: string }).message ?? 'The Pulse Charts service did not answer.');
      const stream = BetaMessageStream.fromReadableStream(res.body!), rows = new Map<string, ReturnType<typeof toolRow>>();
      signal.addEventListener('abort', () => stream.abort());
      let think: ReturnType<typeof createAiReasoning> | null = null, reply: ReturnType<typeof answer> | null = null, update = '';
      const rest = () => { think?.el.remove(); think?.destroy(); think = null; if (update.trim()) add({ el: el('p', { class: 'p-update' }, update) }); update = ''; };
      const wait_ = () => { if (!think) { think = createAiReasoning({ streaming: true }); add(think); } };
      wait_();
      stream.on('streamEvent', (e) => {
        if (e.type === 'content_block_start') {
          const b = e.content_block;
          if (b.type === 'thinking') { rest(); wait_(); }
          else if (b.type === 'text') { rest(); reply = answer(true); }
          else if (b.type === 'tool_use') { rest(); rows.set(b.id, toolRow(b.name)); }
        } else if (e.type === 'content_block_delta') {
          if (e.delta.type === 'text_delta') reply?.append(e.delta.text);
          else if (e.delta.type === 'thinking_delta') update += e.delta.thinking;
        } else if (e.type === 'content_block_stop') { if (reply) { reply.setStreaming(false); offer(reply.text); reply = null; } rest(); }
      });
      try { return { message: await stream.finalMessage(), rows }; }
      catch (e) { throw stopped || e instanceof TypeError ? e : new Error('The answer was cut off. Check your connection and try again.'); }
      finally { rest(); (reply as ReturnType<typeof answer> | null)?.setStreaming(false); }
    }
    /** Lets the model work until it has nothing more to look up or do. */
    async function converse(): Promise<void> {
      const me = chat, control = (running = new AbortController());
      stopped = false;
      input.setStatus('streaming');
      layout();
      const unfinished: { rows: Map<string, ReturnType<typeof toolRow>> } = { rows: new Map() };
      try {
        for (let round = 0; ; round++) {
          if (round >= ROUNDS) { problem(`Quant has taken ${ROUNDS} steps and is still working.`, () => void converse()); break; }
          const { message, rows } = await listen(control.signal);
          unfinished.rows = rows;
          me.read += message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0);
          me.written += message.usage.output_tokens;
          drawFoot();
          const calls = message.content.filter((b): b is Extract<BetaContentBlock, { type: 'tool_use' }> => b.type === 'tool_use');
          if (message.stop_reason === 'refusal') { rows.forEach((r) => { r.setError('Not run'); r.setState('error'); }); problem('Claude declined to answer this. Start a new chat, or ask in another way.'); break; }
          if (calls.length && message.stop_reason !== 'tool_use') { rows.forEach((r) => { r.setError('Not run'); r.setState('error'); }); problem('The answer became too long and was cut off.', () => void converse()); break; }
          me.messages.push({ role: 'assistant', content: message.content as BetaContentBlockParam[] });
          if (!calls.length) { if (message.stop_reason === 'max_tokens') problem('The answer became too long and was cut off.'); break; }
          const results: BetaToolResultBlockParam[] = [];
          for (const c of calls) {
            const row = rows.get(c.id);
            row?.setInput(c.input);
            const r: ToolReply = control.signal.aborted ? { text: 'The person stopped you before this ran.', failed: true } : await work(c.name, c.input);
            const content: BetaToolResultBlockParam['content'] = [{ type: 'text', text: r.text }, ...(r.image ? [image(r.image) as Extract<BetaContentBlockParam, { type: 'image' }>] : [])];
            results.push({ type: 'tool_result', tool_use_id: c.id, content, ...(r.failed && { is_error: true }) });
            if (row) finishRow(row, content, !!r.failed);
          }
          me.messages.push({ role: 'user', content: results });
          await keepChat(me);
          if (control.signal.aborted) break;
        }
      } catch (e) {
        unfinished.rows.forEach((r) => { if (r.state === 'running') { r.setError('Not run'); r.setState('error'); } });
        if (!stopped) { problem((e as Error).message, () => void converse()); void ask<QuantStatus>('quant').then((s) => { account = s; layout(); }).catch(() => {}); }
      }
      if (stopped) add({ el: el('p', { class: 'p-update' }, 'Stopped.') });
      running = null;
      input.setStatus('ready');
      await keepChat(me).catch(() => app.toast('This chat could not be saved in the browser.', 'error'));
      if (me.read && me.messages.length > 2 && me.messages.length % 40 < 2) app.toast('Long chats cost more per question. Start a new one for a new subject.');
    }
    async function send(text: string, files: BetaContentBlockParam[] = []): Promise<void> {
      if (running) return;
      if (!account.ready) { app.toast('Connect Quant first.', 'error'); return; }
      if (!text.trim() && !files.length) return;
      if (!chat.messages.length) { chat.title = (text.trim() || 'Picture').slice(0, 80); chat.model = model; }
      chat.model = model;
      chat.at = Date.now();
      talk.el.querySelectorAll('.problem button').forEach((b) => b.remove());
      const content: BetaContentBlockParam[] = [...files, { type: 'text', text: `<chart>${note()}</chart>` }, { type: 'text', text: text.trim() || 'What do you see here?' }];
      const message: BetaMessageParam = { role: 'user', content };
      chat.messages.push(message);
      said(content);
      talk.scrollToEnd();
      await converse();
    }

    const IDEAS: [string, string, () => void][] = [
      ['My chart', 'What is happening on it', () => void send('What is happening on my chart? Look at the candles, the indicators and my drawings.')],
      ['Indicator', 'Describe it, get it on the chart', () => fill('Write an indicator that ')],
      ['Strategy', 'Written and backtested', () => fill('Write a strategy and backtest it: ')],
      ['Fix my code', 'The script in the Pine editor', () => void send('Fix the script that is open in the Pine editor, run it, and tell me what was wrong.')],
      ['From a screenshot', 'Rebuild what a picture shows', () => { fill('Rebuild the indicator in this picture as a Pine script and put it on my chart.'); body.querySelector<HTMLInputElement>('.p-ask input[type="file"]')?.click(); }],
      ['Brainstorm', 'Ideas worth testing', () => void send('Give me three ideas to test on this market and timeframe. Base them on what its recent candles show, and say how each could be proved wrong.')],
    ];
    const fill = (text: string) => { input.setValue(text); input.focus(); input.textarea.setSelectionRange(text.length, text.length); };
    const layout = () => {
      const empty = !chat.messages.length && !running;
      start.hidden = !empty;
      talk.el.hidden = empty;
      input.el.hidden = !account.ready;
      if (empty) start.replaceChildren(...(account.ready ? [el('h3', {}, 'What shall we look at?'), el('div', { class: 'ideas' }, ...IDEAS.map(([name, about, run]) => el('button', { type: 'button', onclick: run }, el('b', {}, name), el('small', {}, about)))), el('p', { class: 'note' }, 'Quant sees the open charts, draws on them and writes Pine scripts. It cannot place trades. It can be wrong, so check what matters.')]
        : [el('h3', {}, 'Connect Quant'), connectForm(layout), el('h4', {}, 'Already use Claude Code, Codex or ChatGPT?'), el('p', { class: 'note' }, 'They can work on these charts too, without a key.'), button('Connect an agent…', agentsDialog)]));
      drawFoot();
    };
    const open = (c: Chat) => { if (running) { app.toast('Stop the answer first.'); return; } chat = c; redraw(); };
    const earlier = async () => {
      let all = await allChats();
      openDialog('Earlier chats', (b, close) => {
        const rows = el('div', { class: 'p-list' }), draw = () => rows.replaceChildren(...(all.length ? all.map((c) => el('div', { class: 'p-row' },
          el('button', { type: 'button', class: 'p-main', onclick: () => { close(); open(c); } }, el('b', {}, c.title || 'Chat'), el('small', {}, new Date(c.at).toLocaleString())),
          iconButton(ICONS.trash, `Delete ${c.title}`, () => confirmDialog('Delete chat', `“${c.title}” will be deleted for good.`, 'Delete', () => void dropChat(c.id).then(() => { all = all.filter((x) => x.id !== c.id); if (c.id === chat.id) open(fresh()); draw(); }))))) : [el('p', { class: 'empty' }, 'No chats yet.')]));
        draw();
        b.append(rows);
      });
    };
    const more = iconButton('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>', 'Quant menu', () => openMenu(more, [{ id: 'e', label: 'Earlier chats…', run: () => void earlier() }, { id: 'a', label: 'Agents…', run: agentsDialog }, { id: 's', label: 'Settings…', separatorBefore: true, run: () => settingsDialog(layout) }]));
    header.slot.append(iconButton(ICONS.plus, 'New chat', () => { open(fresh()); input.focus(); }), more);
    body.append(start, talk.el, el('div', { class: 'p-ask' }, input.el, foot));
    layout();
    const refresh = () => void ask<QuantStatus>('quant').then((s) => { account = s; layout(); }).catch(() => {});
    refresh();
    return { onOpen: () => { refresh(); if (account.ready) input.focus(); }, destroy: () => { running?.abort(); hearing?.stop(); input.destroy(); talk.destroy(); } };
  },
});
interface Recognition { lang: string; interimResults: boolean; continuous: boolean; onresult: (e: { results: Iterable<{ [i: number]: { transcript: string } }> }) => void; onerror: (e: { error: string }) => void; onend: () => void; start(): void; stop(): void }
