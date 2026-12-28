/** One key-value store. Every call degrades to a miss when storage is blocked (private mode, sandboxed frames). */
const DB = 'airglobe';
const STORE = 'kv';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
}

async function use<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  let db: IDBDatabase | undefined;
  try {
    db = await open();
    const req = op(db.transaction(STORE, mode).objectStore(STORE));
    return await new Promise<T>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

export const idbGet = (key: string) => use('readonly', (s) => s.get(key) as IDBRequest<unknown>);
export const idbSet = (key: string, value: unknown) => use('readwrite', (s) => s.put(value, key));
