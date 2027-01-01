// The accounts panel: every trading account with its profit target and loss limits, and the copier between them.
// This page only shows and changes settings. The orders are placed by PulseCopier in the account's own MT5.
import { registerIcon, registerSidePanel } from '@luxalgo/vela/plugin';
import { COPY, PHASES, PROGRAMS, SETTINGS, isFundingPips, progress, readAccounts, type AccountRow, type AccountsReply, type Copy, type Mode } from '../shared/accounts.ts';
import { app } from './app.ts';
import { button, confirmDialog, el, field, fixed, iconButton, openDialog, openMenu, select, signed, svg, tone } from './dom.ts';

let state: AccountsReply = { accounts: [], settings: SETTINGS, canOpen: false, busy: '' };
let shown = '', draw = () => {};

async function send(body?: object): Promise<boolean> {
  try {
    const res = await fetch('/api/accounts', { headers: { 'x-pulse': '1' }, ...(body && { method: 'POST', body: JSON.stringify(body) }) }), reply = (await res.json()) as AccountsReply & { message?: string };
    if (!res.ok) throw new Error(reply.message ?? 'Pulse Charts could not save this.');
    state = reply;
    const now = JSON.stringify(reply);
    if (now !== shown) { shown = now; draw(); app.emit('accounts', undefined); }
    return true;
  } catch (e) {
    if (body) app.toast((e as Error).message, 'error');
    return false;
  }
}
const put = (login: string, change: object) => send({ put: [{ login, ...change }] });
const title = (a: AccountRow) => a.name || `#${a.login}`;
const byLogin = (login: string) => state.accounts.find((a) => a.login === login);
const fundingPips = (a: AccountRow) => isFundingPips(`${a.server} ${a.live?.company ?? ''}`);

/** For the line under the charts. Empty when there is nothing to say. */
export function copierText(): { text: string; about: string } {
  const lead = byLogin(state.settings.lead), on = state.accounts.filter((a) => a.login !== lead?.login && a.copy.mode !== 'off');
  if (!lead || !on.length) return { text: '', about: '' };
  const live = on.filter((a) => a.copy.mode === 'live').length;
  return { text: live ? `Copier: ${live} live` : 'Copier: test', about: [`${title(lead)} leads${lead.live ? '' : ' (not connected)'}`, ...on.map((a) => `${title(a)}: ${a.copy.mode}, ${a.live ? a.live.note : 'not connected'}`)].join('\n') };
}

const ACCOUNT = '<path d="m12 5 9 4-9 4-9-4 9-4ZM7 11v4.5c1.4 1.3 3 2 5 2s3.6-.7 5-2V11M21 9v5"/>';
registerIcon('pulse-accounts', svg('<path d="M4 7h13a3 3 0 0 1 3 3v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7Zm0 0a2 2 0 0 1 2-2h10v2"/><circle cx="16" cy="13" r="1.1"/>'));
registerSidePanel({
  id: 'pulse.accounts', title: 'Accounts', icon: 'pulse-accounts', order: 6, width: 400, minWidth: 340, maxWidth: 620, resizable: true, placement: 'column',
  mount(_ctx, body) {
    body.classList.add('p-body', 'p-accounts');
    draw = () => {
      if (!body.isConnected || !body.clientWidth) return;
      if (body.querySelector(':active')) return void setTimeout(() => draw(), 200); // not under a finger
      const { settings } = state, lead = byLogin(settings.lead), accounts = [...state.accounts].sort((a, b) => Number(b === lead) - Number(a === lead));
      if (!accounts.length) return body.replaceChildren(el('div', { class: 'none' }, el('h3', {}, 'All your accounts in one place'),
        el('p', { class: 'note' }, 'Add your FundingPips accounts to follow profit targets and loss limits, and to copy trades from one account to the others.'), button('Add accounts…', addDialog, 'btn primary')));
      const live = accounts.filter((a) => a.live?.connected), currency = live[0]?.live!.currency ?? '', mixed = live.some((a) => a.live!.currency !== currency);
      const sum = (f: (a: AccountRow) => number) => live.reduce((s, a) => s + f(a), 0), today = sum((a) => (a.live!.dayStart ? a.live!.equity - a.live!.dayStart : 0));
      const from: HTMLSelectElement = select([['', 'Nobody'], ...accounts.map((a): [string, string] => [a.login, `${title(a)}${a.phase ? `, ${a.phase}` : ''}`])], settings.lead, (v) => { from.value = settings.lead; chooseLead(v); });
      place(body, [
        el('div', { class: 'total' },
          el('div', {}, el('small', {}, live.length ? `Equity of ${live.length} connected` : 'No account is connected yet'), el('b', { class: 'num' }, live.length && !mixed ? `${fixed(sum((a) => a.live!.equity), 2)} ${currency}` : '–')),
          el('div', {}, el('small', {}, 'Today'), el('b', { class: `num ${mixed ? '' : tone(today)}` }, live.length && !mixed ? signed(today, 2) : '–'))),
        el('div', { class: 'p-actions start' }, button('Add accounts…', addDialog), state.canOpen && accounts.some((a) => a.terminal !== 'running') ? button(state.busy ? 'Preparing MT5…' : 'Open all in MT5', () => void openAll(), 'btn', { disabled: !!state.busy }) : null),
        el('section', { class: 'copier' },
          field('Copy trades from', from),
          el('p', { class: 'note' }, lead ? leadNote(lead) : 'Choose the account you trade on. Then set each of the others to Test or Live.'),
          lead ? button('Copier settings…', settingsDialog, 'link') : null),
        ...accounts.map((a) => card(a, lead)),
      ], accounts.map(({ live: _live, ...a }) => a));
    };
    setTimeout(() => void send());
    const timer = setInterval(() => void send(), 1500);
    return { onOpen: () => setTimeout(draw), destroy: () => clearInterval(timer) };
  },
});
/** Replaces only the parts that changed, so an open list stays open and the focus stays where it is. */
const keys = new WeakMap<Element, string>();
function place(body: HTMLElement, parts: HTMLElement[], data: unknown): void {
  const known = JSON.stringify(data);
  parts.forEach((part, i) => {
    const old = body.children[i], key = (part.localName === 'article' ? known : '') + part.outerHTML, buttons = (e: Element) => [...e.querySelectorAll('button')];
    if (old && keys.get(old) === key) return;
    keys.set(part, key);
    const focus = old ? buttons(old).indexOf(document.activeElement as HTMLButtonElement) : -1;
    if (old) old.replaceWith(part);
    else body.append(part);
    if (focus >= 0) buttons(part)[focus]?.focus({ preventScroll: true });
  });
  while (body.children.length > parts.length) body.lastElementChild!.remove();
}
function leadNote(lead: AccountRow): string {
  if (!lead.live) return `Open the MT5 of ${title(lead)}. Nothing is copied while it is closed.`;
  return lead.live.hedging || !lead.live.connected ? `New trades on ${title(lead)} go to the accounts below that are on Live. Trades that are already open are not copied.` : `${title(lead)} is not a hedging account, so its trades cannot be copied one by one.`;
}

function badge(a: AccountRow, lead: AccountRow | undefined): HTMLElement {
  const [text, kind] = !a.live ? (a.terminal === 'running' ? ['Waiting for sign-in', 'wait'] : ['Not open', '']) : !a.live.connected ? ['No connection', 'bad']
    : a === lead ? ['Leads', 'lead'] : lead && a.copy.mode === 'live' ? (a.live.note.startsWith('LIVE') ? ['Copying', 'good'] : a.live.note.startsWith('connected') ? ['Starting', 'wait'] : ['Needs attention', 'bad']) : lead && a.copy.mode === 'test' ? ['Testing', 'wait'] : ['Connected', 'wait'];
  return el('span', { class: `badge ${kind}` }, text!);
}
function card(a: AccountRow, lead: AccountRow | undefined): HTMLElement {
  const { live } = a, p = live?.connected ? progress(a, live) : null, icon = el('span', { class: 'cap' });
  icon.innerHTML = svg(ACCOUNT);
  const bar = (name: string, value: number, limit: number | null, kind: string) => (limit === null ? null : el('div', { class: `meter ${kind}${kind !== 'goal' && value >= limit * 0.8 ? ' near' : ''}`, title: `${name}: ${fixed(value, 2)}% of ${limit}%` },
    el('small', {}, name), el('i', { style: `--part:${Math.max(0, Math.min(100, (value / limit) * 100))}%` }), el('small', { class: 'num' }, `${fixed(value, 1)} / ${limit}%`)));
  const copy = lead && a !== lead ? el('div', { class: 'p-tabs', role: 'group', 'aria-label': `Copy trades to ${title(a)}` }, ...(['off', 'test', 'live'] as const).map((m) => el('button', { type: 'button', class: m, 'aria-pressed': a.copy.mode === m, onclick: () => setMode(a, lead, m) }, { off: 'Off', test: 'Test', live: 'Live' }[m]))) : null;
  const say = live && (a === lead ? '' : a.copy.mode !== 'off' && lead && !/^(LIVE|test|connected)/.test(live.note) ? live.note : '');
  return el('article', { class: a === lead ? 'lead' : '' },
    el('header', {}, icon, el('b', { title: a.name ? `#${a.login}` : '' }, title(a)), el('span', {}, a.phase), el('span', { class: 'gap' }), badge(a, lead), iconButton('<circle cx="12" cy="5" r=".8"/><circle cx="12" cy="12" r=".8"/><circle cx="12" cy="19" r=".8"/>', `Options for ${title(a)}`, (e) => menu(e.currentTarget as HTMLElement, a, lead))),
    el('div', { class: 'money num' }, live?.connected ? `${fixed(live.equity, 2)} ${live.currency}` : a.size ? `${fixed(a.size, 0)} account` : 'Size not set', p ? el('b', { class: tone(Math.round(p.gain * 100)) }, `${signed(p.gain, 2)}%`) : null, live?.positions ? el('span', {}, `${live.positions} open${live.copies ? `, ${live.copies} copied` : ''}`) : null),
    p ? el('div', { class: 'meters' }, bar('Target', Math.max(0, p.gain), p.target, 'goal'), bar("Today's loss", p.day, p.daily, 'loss'), bar('Total loss', p.loss, p.total, 'loss')) : null,
    p && !a.program ? button('Choose the program to see its limits', () => editDialog(a), 'link') : null,
    say ? el('p', { class: 'say' }, `${say[0]!.toUpperCase()}${say.slice(1)}`) : null,
    copy || (!live && a.terminal !== 'running' && state.canOpen) ? el('footer', {}, copy, el('span', { class: 'gap' }), !live && a.terminal !== 'running' && state.canOpen ? button(state.busy === a.login ? 'Preparing MT5…' : a.terminal === 'none' ? 'Sign in with MT5' : 'Open MT5', () => void open(a), 'btn', { disabled: !!state.busy }) : null) : null);
}
function menu(at: HTMLElement, a: AccountRow, lead: AccountRow | undefined): void {
  openMenu(at, [
    { id: 'edit', label: 'Edit account…', run: () => editDialog(a) },
    ...(a !== lead ? [{ id: 'lead', label: 'Copy trades from this account', run: () => chooseLead(a.login) }, { id: 'copy', label: 'How much to copy…', run: () => copyDialog(a) }] : []),
    { id: 'remove', label: 'Remove from the list…', run: () => confirmDialog(`Remove ${title(a)}?`, 'It leaves this list and is no longer copied. The account itself and its open trades stay as they are. While its MT5 is open with PulseCopier, it comes back.', 'Remove', () => void send({ remove: a.login })) },
  ]);
}

async function open(a: AccountRow): Promise<boolean> {
  state = { ...state, busy: a.login };
  draw();
  const made = a.terminal === 'none', done = await send({ open: a.login });
  shown = '';
  if (!done) { await send(); return false; }
  app.toast(made ? `MT5 opens for ${title(a)}. Sign in there and tick “Save password”.` : `MT5 opens for ${title(a)}.`);
  return true;
}
async function openAll(): Promise<void> {
  const closed = state.accounts.filter((a) => a.terminal !== 'running');
  const go = async () => { for (const a of closed) if (!(await open(a))) return; };
  if (closed.length < 3) return go();
  confirmDialog(`Open MT5 ${closed.length} times?`, `Each account needs its own MT5, and each one uses about 400 MB of memory. The first time you sign in to every one.`, 'Open', () => void go());
}

function chooseLead(login: string): void {
  const live = state.accounts.filter((a) => a.copy.mode === 'live' && a.login !== login).length;
  const go = () => void send({ settings: { lead: login } });
  if (live) confirmDialog('Change the leading account?', `${live === 1 ? 'One account is' : `${live} accounts are`} on Live. ${live === 1 ? 'It goes' : 'They go'} back to Test, and you switch Live on again yourself. Copies that are open stay open.`, 'Change', go);
  else go();
}
function setMode(a: AccountRow, lead: AccountRow, mode: Mode): void {
  if (mode === a.copy.mode) return;
  if (mode !== 'live') {
    const go = () => void put(a.login, { copy: { mode } });
    if (a.live?.copies) return confirmDialog(`Stop copying to ${title(a)}?`, `${a.live.copies === 1 ? 'One copy is' : `${a.live.copies} copies are`} still open there. ${a.live.copies === 1 ? 'It stays' : 'They stay'} open with stop loss and take profit, but no longer close together with ${title(lead)}.`, 'Stop copying', go);
    return go();
  }
  openDialog(`Copy to ${title(a)} with real orders?`, (body, close) => {
    const c = a.copy;
    body.append(
      el('p', {}, `When you trade on ${title(lead)}, PulseCopier places the same trade on ${title(a)}: ${c.sizing === 'lead' ? 'the same lots' : `lots in proportion to ${c.sizing}`}${c.multiplier === 1 ? '' : ` times ${c.multiplier}`}, at most ${c.maxLots} lots.`),
      el('p', {}, 'Nothing is placed until you also press Algo Trading in the MT5 of this account.'),
      ...(fundingPips(a) && !fundingPips(lead) ? [el('p', { class: 'problem' }, 'FundingPips closes accounts that copy trades in from another broker or firm. Your leading account does not look like a FundingPips account.')] : []),
      ...(fundingPips(a) ? [el('p', { class: 'note' }, 'FundingPips allows copying between your own accounts. It can ask for proof that a trading EA is yours, so ask its support about PulseCopier first.')] : []),
      el('div', { class: 'p-actions' }, button('Cancel', close), button('Copy live', () => { close(); void put(a.login, { copy: { mode: 'live' } }); }, 'btn primary')));
  });
}

const number = (v: number | string, step = 'any') => el<HTMLInputElement>('input', { type: 'number', value: String(v), step, min: '0' });
const line = (v: string, placeholder = '') => el<HTMLInputElement>('input', { type: 'text', value: v, placeholder });
const programs = (value: string) => select([['', 'Not chosen'], ...PROGRAMS.map((p): [string, string] => [p.id, p.name])], value, () => {});

function addDialog(): void {
  openDialog('Add accounts', (body, close) => {
    const text = el<HTMLTextAreaElement>('textarea', { class: 'wide', rows: 7, placeholder: '#12345678 Phase 1 $5,000.00\n#12345679 Phase 1 $5,000.00', 'aria-label': 'Account list' }), found = el('p', { class: 'note' }), program = programs(''), server = line('', 'FundingPips2-SIM');
    const add = button('Add', () => {
      const list = readAccounts(text.value);
      if (list.length) void send({ put: list.map((a) => ({ ...a, ...(!byLogin(a.login)?.program && { program: program.value }), ...(server.value.trim() && { server: server.value.trim() }) })) }).then((ok) => { if (ok) close(); });
    }, 'btn primary', { disabled: true });
    text.oninput = () => {
      const list = readAccounts(text.value);
      add.disabled = !list.length;
      add.textContent = list.length > 1 ? `Add ${list.length} accounts` : 'Add';
      found.textContent = list.map((a) => `#${a.login}${a.phase ? ` ${a.phase}` : ''}${a.size ? ` ${fixed(a.size, 0)}` : ''}`).join(', ');
    };
    body.append(el('p', {}, 'Select the whole account list on the FundingPips dashboard, copy it and paste it here. A list of account numbers works too.'), text, found, field('Program', program), field('MT5 server', server),
      el('p', { class: 'note' }, 'No passwords here. You sign in to each account in its own MT5.'), el('div', { class: 'p-actions' }, button('Cancel', close), add));
    setTimeout(() => text.focus(), 50);
  });
}
function editDialog(a: AccountRow): void {
  openDialog(`Account #${a.login}`, (body, close) => {
    const name = line(a.name, `#${a.login}`), size = number(a.size || ''), phase = select(PHASES.map((p): [string, string] => [p, p || 'Not chosen']), a.phase, () => {}), program = programs(a.program), server = line(a.server, 'FundingPips2-SIM');
    body.append(field('Name', name), field('Account size', size), field('Phase', phase), field('Program', program), field('MT5 server', server),
      el('p', { class: 'note' }, 'The limits are the ones published in December 2026. Your dashboard has the last word.'),
      el('div', { class: 'p-actions' }, button('Cancel', close), button('Save', () => void put(a.login, { name: name.value, size: Number(size.value) || 0, phase: phase.value, program: program.value, server: server.value }).then((ok) => { if (ok) close(); }), 'btn primary')));
  });
}
function copyDialog(a: AccountRow): void {
  openDialog(`How much to copy to ${title(a)}`, (body, close) => {
    const c = a.copy, sizing = select<Copy['sizing']>([['balance', 'In proportion to balance'], ['equity', 'In proportion to equity'], ['lead', 'Same lots']], c.sizing, () => {}), multiplier = number(c.multiplier), maxLots = number(c.maxLots), dailyStop = number(c.dailyStop);
    body.append(field('Lots', sizing), field('Multiplier', multiplier), field('Largest lot size', maxLots), field("Stop at today's loss of (%)", dailyStop),
      el('p', { class: 'note' }, 'At that loss no new copies are opened until the next day of the broker. 0 turns this off. Open copies keep following the leading account.'),
      el('div', { class: 'p-actions' }, button('Use for all accounts', () => save(state.accounts.map((x) => x.login))), button('Save', () => save([a.login]), 'btn primary')));
    const save = (logins: string[]) => {
      const { mode: _, ...rest }: Copy = { ...COPY, sizing: sizing.value as Copy['sizing'], multiplier: Number(multiplier.value), maxLots: Number(maxLots.value), dailyStop: Number(dailyStop.value) };
      void send({ put: logins.map((login) => ({ login, copy: rest })) }).then((ok) => { if (ok) close(); });
    };
  });
}
function settingsDialog(): void {
  openDialog('Copier settings', (body, close) => {
    const s = state.settings, gap = number(s.maxGap), age = number(s.maxAge, '1'), symbols = line(s.symbols, 'NDX100=US100.cash;XAUUSD=GOLD');
    body.append(field('Skip when the price moved more than (%)', gap), field('Skip trades older than (seconds)', age), el('h4', {}, 'Symbols with another name'), symbols,
      el('p', { class: 'note' }, 'Equal names and currency pairs match by themselves. Write others as leading=copying, with a semicolon between them.'),
      el('div', { class: 'p-actions' }, button('Cancel', close), button('Save', () => void send({ settings: { maxGap: Number(gap.value), maxAge: Number(age.value), symbols: symbols.value } }).then((ok) => { if (ok) close(); }), 'btn primary')));
    symbols.classList.add('wide');
  });
}
/** Opens the panel, for the line under the charts. */
export const showAccounts = () => { app.ws.context().togglePanel('pulse.accounts', true); };
