// The line under the charts: is MT5 connected, how old is the last quote, and which contract is shown.
// The two are separate, because a connected terminal can still have a closed market.
import { registerWidgetAttachment } from '@luxalgo/vela/plugin';
import type { CopierStatus, SymbolInfo } from '../shared/protocol.ts';
import { formatOffset, ruleOffset, type BrokerSetting } from '../shared/time.ts';
import { app } from './app.ts';
import { button, el, field, fixed, openDialog, select } from './dom.ts';
import { saveSettings, settings } from './store.ts';

const CLOCKS: [BrokerSetting, string][] = [
  ['auto', 'Automatic'], ['ny', 'New York close (UTC+2/+3, US daylight saving)'], ['eet', 'Eastern Europe (UTC+2/+3, EU daylight saving)'],
  ...[-5, -4, 0, 1, 2, 3, 4, 5, 8].map((h): [BrokerSetting, string] => [`fixed:${h}`, `Always ${formatOffset(h * 3600)}`]),
];

export function bridgeText(): { text: string; state: 'good' | 'wait' | 'bad' } {
  const s = app.market.status;
  if (app.market.source === 'demo') return { text: 'Demo: simulated prices', state: 'wait' };
  if (!s) return { text: 'Pulse Charts service is not running', state: 'bad' };
  if (s.bridge === 'waiting') return { text: 'Waiting for MT5', state: 'wait' };
  if (s.bridge === 'lost') return { text: 'MT5 bridge lost, trying again', state: 'bad' };
  if (s.bridge === 'busy') return { text: 'MT5 is loading history', state: 'wait' };
  if (s.broker && !s.broker.connected) return { text: 'MT5 is not signed in to your broker', state: 'bad' };
  return { text: `MT5 connected · ${s.broker?.server ?? ''}`, state: 'good' };
}
function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 2 ? 'now' : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 172_800 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86_400)} days ago`;
}

registerWidgetAttachment({
  id: 'pulse.status',
  mount(ctx) {
    const bridge = el('span', { role: 'status' }), dot = el('i', { class: 'dot' }), quote = el('span', { class: 'num' }), prices = el('span', { class: 'num prices' });
    const details = button('', () => showDetails(), 'link', { title: 'Chart details' });
    const copier = el('span', { hidden: true });
    const bar = el('div', { class: 'p-status' }, el('span', { class: 'bridge' }, dot, bridge), quote, prices, el('span', { class: 'gap' }), copier, details,
      app.market.source === 'demo' ? button('Connect MT5', () => { sessionStorage.removeItem('pulse.demo'); location.reload(); }, 'link') : null);
    const undock = ctx.dockStrip(bar, { position: 'below-bottombar' });
    let stop = () => {}, watched = '';
    const draw = () => {
      const b = bridgeText(), i = app.market.find(app.symbol);
      dot.className = `dot ${b.state}`;
      bridge.textContent = b.text;
      if ((i?.info.name ?? '') !== watched) {
        stop();
        watched = i?.info.name ?? '';
        stop = watched ? app.market.watch(watched, draw) : () => {};
        if (watched) return;
      }
      const tick = app.market.quote(app.symbol);
      details.textContent = i ? `${i.info.name}, tick volume` : app.symbol;
      if (!tick?.timeMsc) { quote.textContent = 'No quote yet'; prices.textContent = ''; return; }
      const age = app.market.brokerNow() * 1000 - tick.timeMsc;
      quote.textContent = `Last quote ${ago(age)}`;
      quote.classList.toggle('stale', age > 60_000);
      const spread = (tick.ask - tick.bid) / (tick.digits % 2 ? 10 : 1) * 10 ** tick.digits;
      prices.textContent = `Bid ${fixed(tick.bid, tick.digits)}   Ask ${fixed(tick.ask, tick.digits)}   Spread ${fixed(spread, tick.digits % 2 ? 1 : 0)}`;
    };
    const readCopier = async () => {
      try {
        const c = (await (await fetch('/api/copier')).json()) as CopierStatus;
        copier.hidden = !c.lead && !c.followers.length;
        copier.textContent = `Copier: ${c.followers.filter((f) => f.live).length} live of ${c.followers.length}`;
        copier.title = [c.lead ? `Lead ${c.lead.login}${c.lead.connected ? '' : ' (offline)'}` : 'No lead account', ...c.followers.map((f) => `${f.login}: ${f.copies} copies${f.live ? '' : ', test mode'}${f.note ? `, ${f.note}` : ''}`)].join('\n');
      } catch { copier.hidden = true; }
    };
    if (app.market.source === 'live') void readCopier();
    const timers = [setInterval(draw, 1000), app.market.source === 'live' ? setInterval(readCopier, 5000) : 0];
    const offMarket = app.on('market', draw);
    draw();
    return () => { stop(); offMarket(); timers.forEach(clearInterval); undock(); };
  },
});

export function chooseContract(market: string, options: SymbolInfo[], done: () => void): void {
  openDialog(`Which ${market} contract?`, (body, close) => {
    body.append(el('p', {}, 'Your broker offers more than one. The choice is remembered for this broker.'), el('div', { class: 'p-list' }, ...options.map((o) =>
      el('button', { type: 'button', class: 'p-row p-main', onclick: () => { close(); app.market.choose(market, o.name); done(); } }, el('b', {}, o.name), el('small', {}, o.description || o.path)))));
  });
}

function showDetails(): void {
  const i = app.market.find(app.symbol), s = app.market.status;
  if (!i) return;
  openDialog('Chart details', (body, close) => {
    const options = app.market.options(i.id), now = Date.now() / 1000;
    const row = (name: string, value: string) => el('div', { class: 'field' }, el('span', {}, name), el('b', { class: 'num' }, value));
    body.append(
      row('Market', i.name), row('Broker symbol', i.info.name), row('Description', i.info.description || '–'), row('Price digits', String(i.info.digits)),
      row('Volume', 'Tick volume (price changes, not lots)'), row('Source', app.market.source === 'demo' ? 'Demo, simulated prices' : `${s?.broker?.company ?? ''} · ${s?.broker?.server ?? ''}`),
      row('Broker clock now', formatOffset(ruleOffset(app.market.rule, now))),
      field('Broker clock', select(CLOCKS, app.market.clockSetting, (v) => { settings.brokerTime[app.market.server] = v; saveSettings(); location.reload(); }, 'Broker clock')),
      el('p', { class: 'note' }, 'The broker clock only decides how candle times are written. Daily, weekly and monthly candles always keep the broker’s own boundaries.'),
      options.length > 1 ? button('Choose another contract…', () => { close(); chooseContract(i.id, options, () => location.reload()); }) : '',
    );
  });
}
