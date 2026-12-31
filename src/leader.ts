// With several windows open, only one of them watches prices for alerts and practice trades.
// The others follow through local storage. When that window closes, another one takes over.
let leading = !('locks' in navigator);
export const isLeader = () => leading;
if ('locks' in navigator) void navigator.locks.request('pulse.leader', () => { leading = true; return new Promise<void>(() => {}); });

/** Calls back when another window changed this key. */
export function onOtherWindow(key: string, changed: () => void): void {
  addEventListener('storage', (e) => { if (e.key === key) changed(); });
}
