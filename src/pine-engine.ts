// The optional Pine runtime. It has a licence of its own (AGPL-3.0) and is only part of builds made after "npm run pine".
import { registerDefaultEngine, type EngineFactory } from '@luxalgo/vela/plugin';
// @ts-ignore: not installed by default
import { PineWorkerEngine } from '@luxalgo/vela-pinets';
// @ts-ignore: not installed by default
import workerUrl from '../node_modules/@luxalgo/vela-pinets/dist/vela.pinets-worker.global.js?url';

export const available = true;
export interface LogLine { level: string; text: string }
/** Scripts write with log.info() and friends. The runtime prints that to the console of its worker, so it is passed on from there. */
const relay = `for (const level of ['log', 'info', 'warn', 'error']) { const print = console[level].bind(console); console[level] = (...a) => { if (typeof a[0] === 'string' && /^\\[\\d{4}-/.test(a[0])) self.postMessage({ kind: 'pulse.log', level, text: a[0] }); else print(...a); }; }`;
export function installEngine(log: (line: LogLine) => void, resolveImport: (path: string) => string | null): void {
  const createWorker = () => {
    const url = URL.createObjectURL(new Blob([`${relay}\nimportScripts(${JSON.stringify(new URL(workerUrl as string, location.href).href)});`], { type: 'application/javascript' })), worker = new Worker(url);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    worker.addEventListener('message', (e: MessageEvent<{ kind?: string } & LogLine>) => { if (e.data?.kind === 'pulse.log') log(e.data); });
    return worker;
  };
  registerDefaultEngine('pine', (() => new PineWorkerEngine({ createWorker, props: 'strategy', importResolver: (path: string) => resolveImport(path) })) as EngineFactory);
}
