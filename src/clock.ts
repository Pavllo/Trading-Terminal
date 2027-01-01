// A browser slows the timers of a page that nobody sees down to one a minute. A worker's timers keep their pace,
// so alerts and practice trades get the newest price there too.
let worker: Worker | undefined, last = 0;
const waiting = new Map<number, () => void>();

function wake(ms: number, run: () => void): void {
  if (!worker) {
    const url = URL.createObjectURL(new Blob(['onmessage = ({ data: [id, ms] }) => setTimeout(postMessage, ms, id)'], { type: 'text/javascript' }));
    worker = new Worker(url);
    worker.onmessage = ({ data }: MessageEvent<number>) => { waiting.get(data)?.(); waiting.delete(data); };
  }
  waiting.set(++last, run);
  worker.postMessage([last, ms]);
}
export const pause = (ms: number): Promise<void> => new Promise((done) => { if (document.hidden) wake(ms, done); else setTimeout(done, ms); });
