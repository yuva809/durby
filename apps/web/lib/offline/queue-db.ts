import type { PrepStation, Product, SendTicketRequest } from '@durby/shared';
import type { ApiErrorCode } from '../auth/errors';
import type { DevicePrint } from './device-tickets';

/** What the waiter had in the cart: enough to show the order and to put it back for editing. */
export interface QueuedLine {
  product: Product;
  station: PrepStation;
  quantity: number;
  note: string;
  seat: string;
}

/** An order saved on this device until the api has it (ADR 0098). */
export interface QueuedOrder {
  /** Also its Idempotency-Key: every try sends the same one, so the api applies it once. */
  id: string;
  userId: string;
  organizationId: string;
  tableId: string;
  tableName: string;
  body: SendTicketRequest;
  lines: QueuedLine[];
  /** What the till showed, two decimals. */
  total: string;
  savedAt: number;
  /** It was sent at least once, so the api may have it. */
  tried: boolean;
  /** The api's refusal; null while it waits. */
  refused: ApiErrorCode | 'unknown' | null;
  /** The waiter checked the table and chose to send it although it is old. */
  confirmed: boolean;
  /** The table's location; missing on orders saved before ADR 0104 (they print nothing on the device). */
  locationId?: string;
  /**
   * A try went unanswered or failed (ADR 0104): later tries tell the api when it was taken and what this device
   * printed. The first try never does, so an order sent at once looks as it always did.
   */
  waited?: boolean;
  /** The kitchen and bar tickets this device prints itself (ADR 0104); missing or null: none. */
  devicePrint?: DevicePrint | null;
}

export interface QueueDb {
  all: () => Promise<QueuedOrder[]>;
  put: (order: QueuedOrder) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

const DB = 'durby-offline';
const ORDERS = 'orders';

function asPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

/** The queue in IndexedDB: it survives a reload and a restart of the device. */
export function indexedDbQueue(factory: IDBFactory): QueueDb {
  let opening: Promise<IDBDatabase> | null = null;
  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DB, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(ORDERS, { keyPath: 'id' });
      };
      request.onsuccess = () => {
        // The browser may close it (storage cleared): open again next time.
        request.result.onclose = () => {
          opening = null;
        };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error ?? new Error('IndexedDB did not open'));
    }).catch((error: unknown) => {
      opening = null;
      throw error;
    });
    return opening;
  };

  /** Resolves once the change is on disk, not just accepted. */
  const change = async (run: (store: IDBObjectStore) => void) => {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ORDERS, 'readwrite', { durability: 'strict' });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write failed'));
      run(tx.objectStore(ORDERS));
    });
  };

  return {
    async all() {
      const db = await open();
      const rows = await asPromise<QueuedOrder[]>(
        db.transaction(ORDERS).objectStore(ORDERS).getAll() as IDBRequest<QueuedOrder[]>,
      );
      return rows.sort((a, b) => a.savedAt - b.savedAt);
    },
    put: (order) =>
      change((store) => {
        store.put(order);
      }),
    remove: (id) =>
      change((store) => {
        store.delete(id);
      }),
  };
}

/** This browser's saved orders, or null where it has no IndexedDB. */
export const browserQueueDb = (): QueueDb | null =>
  typeof indexedDB === 'undefined' ? null : indexedDbQueue(indexedDB);
