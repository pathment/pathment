/**
 * Recordings that haven't reached the server yet, kept on the device.
 *
 * A recorded answer used to live only in the page until it was uploaded. On a
 * slow connection that can take minutes, and a reload, a crash or a dead
 * battery in that window lost the answer for good. IndexedDB holds a Blob
 * directly, so the take survives and is sent the next time the page opens.
 *
 * Best-effort throughout: a browser without IndexedDB (or private mode with it
 * blocked) behaves exactly as before, never worse.
 */

const DB = 'pathment-recordings';
const STORE = 'takes';

export interface StoredTake {
  key: string;
  scope: string;
  questionId: string;
  kind: 'voice' | 'video';
  blob: Blob;
  savedAt: number;
}

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: 'key' });
        store.createIndex('scope', 'scope');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onabort = () => { db.close(); resolve(null); };
    } catch { db.close(); resolve(null); }
  });
}

const keyOf = (scope: string, questionId: string) => `${scope}::${questionId}`;

/** Keep this take (replacing an older one of the same question). */
export function keepTake(scope: string, questionId: string, kind: StoredTake['kind'], blob: Blob): Promise<unknown> {
  const row: StoredTake = { key: keyOf(scope, questionId), scope, questionId, kind, blob, savedAt: Date.now() };
  return run('readwrite', (s) => s.put(row));
}

/** It reached the server (or they gave it up): let it go. */
export function forgetTake(scope: string, questionId: string): Promise<unknown> {
  return run('readwrite', (s) => s.delete(keyOf(scope, questionId)));
}

/** Every take still waiting for this attempt. */
export async function takesFor(scope: string): Promise<StoredTake[]> {
  const rows = await run<StoredTake[]>('readonly', (s) => s.index('scope').getAll(scope));
  return Array.isArray(rows) ? rows : [];
}
