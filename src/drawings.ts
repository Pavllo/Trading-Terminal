// Drawings belong to a symbol. They stay through timeframe changes and are the same in every workspace.
import type { DrawingsDocument, Vela } from '@luxalgo/vela';
import type { VelaWorkspace } from '@luxalgo/vela/workspace';
import type { Source } from '../shared/protocol.ts';
import { app, plain } from './app.ts';
import { keyFor, read, write } from './store.ts';

type Doc = DrawingsDocument & { drawings: { id: string }[] };
/** Everything that makes a drawing what it is, apart from its id and place in the stack. */
const content = (d: object) => JSON.stringify({ ...d, id: 0, zIndex: 0 });
const same = (a: Doc | null, b: Doc | null) => JSON.stringify((a?.drawings ?? []).map(content).sort()) === JSON.stringify((b?.drawings ?? []).map(content).sort());

const EVENTS = ['drawing:created', 'drawing:edited', 'drawing:removed', 'drawing:history', 'drawing:groups'] as const;

export function keepDrawings(ws: VelaWorkspace, source: Source): void {
  const key = (symbol: string) => keyFor(source, `drawings.${symbol}`);
  const shown = new Map<string, { chart: Vela; symbol: string }>();
  const attach = (id: string) => {
    const cell = ws.cell(id)!, chart = cell.chart, me = { chart, symbol: plain(cell.symbol) };
    shown.set(id, me);
    const restore = () => {
      const doc = read<Doc | null>(key(me.symbol), null);
      if (!same(doc, chart.drawings.toJSON() as Doc)) chart.drawings.fromJSON(doc);
    };
    const save = () => {
      const doc = structuredClone(chart.drawings.toJSON()) as Doc, known = new Set(doc.drawings.map(content));
      // With "Sync drawings" off, another chart of this symbol can hold drawings of its own.
      for (const [other, o] of shown) {
        if (other === id || o.symbol !== me.symbol) continue;
        for (const d of (o.chart.drawings.toJSON() as Doc).drawings) if (!known.has(content(d))) { known.add(content(d)); doc.drawings.push(d); }
      }
      write(key(me.symbol), doc);
    };
    restore();
    for (const event of EVENTS) chart.on(event, save);
    chart.on('market:changed', () => {
      const next = plain(chart.market.symbol ?? '');
      if (next !== me.symbol) {
        me.symbol = next;
        restore();
      }
      app.emit('market', undefined);
    });
  };
  ws.cells().forEach((c) => attach(c.id));
  ws.on('cell:created', ({ id }) => attach(id));
  ws.on('cell:destroyed', ({ id }) => shown.delete(id));
  ws.on('cell:active', () => app.emit('market', undefined));
}
