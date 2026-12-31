// Conversations with Quant, kept in this browser. They hold pictures, which is too much for local storage.
import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';

export interface Chat { id: string; title: string; at: number; model: string; messages: BetaMessageParam[]; read: number; written: number }
const KEEP = 60;
const wait = <T>(r: IDBRequest<T>) => new Promise<T>((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
let opened: Promise<IDBDatabase> | null = null;
function store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  opened ??= (() => { const r = indexedDB.open('pulse-quant', 1); r.onupgradeneeded = () => r.result.createObjectStore('chats', { keyPath: 'id' }); return wait(r); })();
  return opened.then((db) => db.transaction('chats', mode).objectStore('chats'));
}
export const allChats = async (): Promise<Chat[]> => (await wait((await store('readonly')).getAll() as IDBRequest<Chat[]>)).sort((a, b) => b.at - a.at);
export async function keepChat(c: Chat): Promise<void> {
  await wait((await store('readwrite')).put(structuredClone(c)));
  for (const old of (await allChats()).slice(KEEP)) await dropChat(old.id);
}
export async function dropChat(id: string): Promise<void> { await wait((await store('readwrite')).delete(id)); }
