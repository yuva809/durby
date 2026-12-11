/** What the till needs to open without a connection, on this device (ADR 0099). */
export interface TillRow {
  key: string;
  /** Whose it is: `user|organization`. */
  owner: string;
  savedAt: number;
  value: unknown;
}

export interface TillDb {
  all: () => Promise<TillRow[]>;
  put: (row: TillRow) => Promise<void>;
  clear: () => Promise<void>;
}

const ROWS = 'rows';

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open('durby-till', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(ROWS, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB did not open'));
  });
}

export function indexedDbTill(factory: IDBFactory): TillDb {
  const run = async <T>(mode: IDBTransactionMode, act: (rows: IDBObjectStore) => IDBRequest<T>) => {
    const db = await openDb(factory);
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(ROWS, mode);
        const request = act(tx.objectStore(ROWS));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB failed'));
      });
    } finally {
      db.close();
    }
  };
  return {
    all: () => run<TillRow[]>('readonly', (rows) => rows.getAll() as IDBRequest<TillRow[]>),
    put: async (row) => {
      await run('readwrite', (rows) => rows.put(row));
    },
    clear: async () => {
      await run('readwrite', (rows) => rows.clear());
    },
  };
}

export const browserTillDb = (): TillDb | null =>
  typeof indexedDB === 'undefined' ? null : indexedDbTill(indexedDB);
