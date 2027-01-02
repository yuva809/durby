import {
  type SendTicketRequest,
  type SendTicketResponse,
  sendTicketResponseSchema,
} from '@durby/shared';
import type { Api } from '../api-call';
import { type ApiErrorCode } from '../auth/errors';
import { errorCode, type Session } from '../auth/session';
import { withIdempotencyKey } from '../idempotency';
import { sum } from '../pos/format';
import { isGatewayDown, isOffline, reportAnswered, reportUnreachable } from './connection';
import { devicePrintsOf, type DevicePrint, isPrinting } from './device-tickets';
import { browserQueueDb, type QueueDb, type QueuedOrder } from './queue-db';

/**
 * Orders waiting on this device for the api (docs/modules/pos.md → Offline orders, ADR 0098). Saved before they are
 * sent; each keeps one Idempotency-Key until the api answers; per table first in, first out; only the person who took
 * them, in that organization, sends them.
 */

/** The api forgets keys after 24 h (IDEMPOTENCY_KEY_TTL_HOURS); well before that a person has to look. */
export const STALE_AFTER_MS = 12 * 3_600_000;
export const DELIVERY_TIMEOUT_MS = 15_000;
const LOCK = 'durby-order-queue';

export interface Owner {
  userId: string;
  organizationId: string;
}

export function ownerOf(session: Session | null): Owner | null {
  return session?.activeOrganizationId
    ? { userId: session.user.id, organizationId: session.activeOrganizationId }
    : null;
}

export const isOwn = (order: Owner, owner: Owner | null): boolean =>
  owner !== null && order.userId === owner.userId && order.organizationId === owner.organizationId;

export const isStale = (order: QueuedOrder, now: number): boolean =>
  !order.confirmed && now - order.savedAt > STALE_AFTER_MS;

/** A person has to decide: refused, or too old to send on its own. */
export const needsAttention = (order: QueuedOrder, now: number): boolean =>
  order.refused !== null || isStale(order, now);

/** A tried order may already be in the kitchen, so it can't be deleted until the api said no or it is old. */
export const canDelete = (order: QueuedOrder, now: number): boolean =>
  !order.tried || needsAttention(order, now);

export type Delivery =
  | { kind: 'sent'; response: SendTicketResponse | null }
  | { kind: 'refused'; code: ApiErrorCode | 'unknown' }
  /**
   * `down`: nothing else would get through either. `unreached`: the api surely didn't get it (the device was already
   * without a connection, or the gateway said the api is down), so this device may print its tickets (ADR 0104).
   */
  | { kind: 'waiting'; down: boolean; unreached?: boolean };

/** An order that went out in the background, for the till to tell. */
export interface Arrival extends Owner {
  id: string;
  tableId: string;
  tableName: string;
  /** Tickets no printer of the location prints: someone has to print them here. */
  needsPrint: boolean;
  /** What the till showed, and what the api charged if that is different. */
  shown: string;
  charged: string | null;
}

/**
 * What an order sends. After a try that wasn't answered (ADR 0104) also when it was taken and what this device printed;
 * the first try sends only the order, so an order sent at once looks as it always did.
 */
export function bodyOf(order: QueuedOrder): SendTicketRequest {
  if (!order.waited) return order.body;
  const devicePrints = devicePrintsOf(order.devicePrint);
  return {
    ...order.body,
    takenAt: new Date(order.savedAt).toISOString(),
    ...(devicePrints && { devicePrints }),
  };
}

const offlineNow = (): boolean =>
  isOffline() || (typeof navigator !== 'undefined' && navigator.onLine === false);

/** Sends one order with its own key. */
export async function deliver(store: Api, order: QueuedOrder): Promise<Delivery> {
  const body = bodyOf(order);
  const delivery = await deliverBody(store, order, body);
  // The api has this key with the plain order from a try whose answer was lost: replay that, never a second order.
  // (Its tickets were queued then, so a till prints them as well as this device: rare, and never lost.)
  if (
    delivery.kind === 'refused' &&
    delivery.code === 'idempotency.key_reused' &&
    body !== order.body
  ) {
    return deliverBody(store, order, order.body);
  }
  return delivery;
}

async function deliverBody(
  store: Api,
  order: QueuedOrder,
  body: SendTicketRequest,
): Promise<Delivery> {
  const wasOffline = offlineNow();
  let res: Response;
  try {
    res = await store.apiFetch(
      `/api/v1/pos/tables/${order.tableId}/tickets`,
      withIdempotencyKey(
        {
          method: 'POST',
          cache: 'no-store',
          signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        order.id,
      ),
    );
  } catch (error) {
    // Unanswered after waiting: the api may have it. Failing on a device already without a connection (or one the
    // browser says has none): it never left.
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    const unreached = !timedOut && (wasOffline || offlineNow());
    reportUnreachable();
    return { kind: 'waiting', down: true, unreached };
  }
  if (isGatewayDown(res)) {
    reportUnreachable();
    // 502, or 503 without Retry-After: the gateway couldn't reach the api. 504: the api may have it.
    return { kind: 'waiting', down: true, unreached: res.status !== 504 };
  }
  reportAnswered();
  if (res.ok) {
    const parsed = sendTicketResponseSchema.safeParse(await res.json().catch(() => null));
    return { kind: 'sent', response: parsed.success ? parsed.data : null };
  }
  // Signed out, too many requests or a busy api: the order itself is fine.
  if ([401, 429, 503].includes(res.status)) return { kind: 'waiting', down: true };
  // The api broke: the order may be in, so it keeps its key.
  if (res.status >= 500) return { kind: 'waiting', down: false };
  const code = await errorCode(res);
  return (code as string) === 'idempotency.request_in_progress'
    ? { kind: 'waiting', down: false }
    : { kind: 'refused', code };
}

function arrivalOf(order: QueuedOrder, response: SendTicketResponse | null): Arrival {
  const tickets = response?.order.tickets.filter((x) => response.ticketIds.includes(x.id)) ?? [];
  const printed = response?.printQueuedIds ?? [];
  const charged = response ? sum(tickets.flatMap((x) => x.lines.map((l) => l.total))) : order.total;
  return {
    id: order.id,
    userId: order.userId,
    organizationId: order.organizationId,
    tableId: order.tableId,
    tableName: order.tableName,
    needsPrint: response === null || tickets.some((x) => !x.direct && !printed.includes(x.id)),
    shown: order.total,
    charged: charged === order.total ? null : charged,
  };
}

interface Locks {
  request: <T>(name: string, run: () => Promise<T>) => Promise<T>;
}

export interface QueueSnapshot {
  orders: readonly QueuedOrder[];
  arrivals: readonly Arrival[];
}

export type NewOrder = Omit<QueuedOrder, 'savedAt' | 'tried' | 'refused' | 'confirmed'>;

export interface QueueDeps {
  now?: () => number;
  /** navigator.locks: one sender across tabs. */
  locks?: Locks;
  /** Tells the other tabs. */
  announce?: () => void;
}

/** Function properties, so they can be passed to useSyncExternalStore. */
export class OrderQueue {
  private snapshotNow: QueueSnapshot = { orders: [], arrivals: [] };
  private readonly listeners = new Set<() => void>();
  private readonly deliveries = new Map<string, Delivery>();
  /** Orders the order page is sending right now: it tells the waiter itself. */
  private readonly direct = new Set<string>();
  private tail: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  constructor(
    private readonly db: QueueDb,
    private readonly deps: QueueDeps = {},
  ) {
    this.now = deps.now ?? Date.now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly snapshot = (): QueueSnapshot => this.snapshotNow;

  readonly load = async (): Promise<void> => {
    const orders = await this.db.all();
    this.emit({ orders: orders.filter((o) => !this.direct.has(o.id)) });
  };

  /** Saves an order; throws when the device can't keep it. */
  async add(order: NewOrder): Promise<void> {
    await this.db.put({
      ...order,
      savedAt: this.now(),
      tried: false,
      refused: null,
      confirmed: false,
    });
    await this.changed();
  }

  /** Deletes an order the api surely doesn't have (or a person checked); false when it may have it. */
  remove(id: string): Promise<boolean> {
    return this.exclusive(async () => {
      const order = (await this.db.all()).find((o) => o.id === id);
      if (!order) return true;
      if (!canDelete(order, this.now())) return false;
      await this.db.remove(id);
      await this.changed();
      return true;
    });
  }

  /**
   * Takes an order off the device to put it back into the cart; null when the api may have it or it is gone already (a
   * second tap, another tab), so its dishes come back only once.
   */
  take(id: string): Promise<QueuedOrder | null> {
    return this.exclusive(async () => {
      const order = (await this.db.all()).find((o) => o.id === id);
      const taken = order && canDelete(order, this.now()) ? order : null;
      if (taken) await this.db.remove(id);
      await this.changed();
      return taken;
    });
  }

  /** The waiter wants a refused or old order sent (again). A refusal is stored under its key, so it gets a new one. */
  async retry(id: string, newId: string): Promise<void> {
    await this.exclusive(async () => {
      const order = (await this.db.all()).find((o) => o.id === id);
      if (!order) return;
      const refused = order.refused !== null;
      if (refused) await this.db.remove(id);
      await this.db.put({
        ...order,
        id: refused ? newId : id,
        tried: refused ? false : order.tried,
        refused: null,
        confirmed: true,
      });
      await this.changed();
    });
  }

  /**
   * Changes what this device prints for an order (ADR 0104), one change at a time with sending, so a send never goes
   * out with a printer still printing. False when the order is gone (sent meanwhile).
   */
  updateDevicePrint(
    id: string,
    change: (print: DevicePrint | null) => DevicePrint | null,
  ): Promise<boolean> {
    return this.exclusive(async () => {
      const order = (await this.db.all()).find((o) => o.id === id);
      if (!order) return false;
      await this.db.put({ ...order, devicePrint: change(order.devicePrint ?? null) });
      await this.changed();
      return true;
    });
  }

  dismiss(id: string): void {
    this.emit({ arrivals: this.snapshotNow.arrivals.filter((a) => a.id !== id) });
  }

  /** Sends what waits for `owner`. `current` is asked before each order: the person may sign out meanwhile. */
  flush(
    owner: Owner,
    send: (order: QueuedOrder) => Promise<Delivery>,
    current: () => Owner | null,
  ): Promise<void> {
    return this.exclusive(async () => {
      const held = new Set<string>();
      for (const order of (await this.db.all()).filter((o) => isOwn(o, owner))) {
        if (held.has(order.tableId)) continue;
        // Refused or old, or this device is still printing its tickets (it goes once every printer answered).
        if (needsAttention(order, this.now()) || isPrinting(order.devicePrint)) {
          held.add(order.tableId);
          continue;
        }
        if (!isOwn(order, current())) break;
        if (!order.tried) await this.db.put({ ...order, tried: true });
        const delivery = await send(order);
        if (this.direct.has(order.id)) this.deliveries.set(order.id, delivery);
        if (delivery.kind === 'sent') {
          await this.db.remove(order.id);
          if (!this.direct.has(order.id)) {
            await this.load();
            const arrival = arrivalOf(order, delivery.response);
            this.emit({ arrivals: [...this.snapshotNow.arrivals, arrival] });
          }
        } else {
          held.add(order.tableId);
          if (delivery.kind === 'refused') {
            // Refused in front of the waiter: the cart still has it.
            if (this.direct.has(order.id)) await this.db.remove(order.id);
            else await this.db.put({ ...order, tried: true, refused: delivery.code });
          } else {
            if (!order.waited) await this.db.put({ ...order, tried: true, waited: true });
            if (delivery.down) break;
          }
        }
      }
      await this.changed();
    });
  }

  /**
   * Saves an order and sends it at once, in front of the waiter; null when the device can't keep it. Until that is
   * decided it doesn't show as waiting. A refused one isn't kept: the cart still has it.
   */
  async sendNow(
    order: NewOrder,
    send: (order: QueuedOrder) => Promise<Delivery>,
    current: () => Owner | null,
  ): Promise<Delivery | null> {
    const { id } = order;
    this.direct.add(id);
    try {
      await this.add(order);
    } catch {
      this.direct.delete(id);
      return null;
    }
    try {
      // A failure here (storage) changes nothing: the order is saved and goes out with the next try.
      await this.flush(order, send, current).catch(() => undefined);
      const delivery = this.deliveries.get(id);
      if (delivery) return delivery;
      // Another tab may have sent it; else an earlier order of the table holds it back.
      const kept = await this.db.all().then(
        (all) => all.some((o) => o.id === id),
        () => true,
      );
      return kept ? { kind: 'waiting', down: false } : { kind: 'sent', response: null };
    } finally {
      this.direct.delete(id);
      this.deliveries.delete(id);
      await this.load().catch(() => undefined);
    }
  }

  private emit(change: Partial<QueueSnapshot>): void {
    this.snapshotNow = { ...this.snapshotNow, ...change };
    for (const listener of this.listeners) listener();
  }

  private async changed(): Promise<void> {
    await this.load();
    this.deps.announce?.();
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    if (this.deps.locks) return this.deps.locks.request(LOCK, run);
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

let shared: OrderQueue | null = null;

/** This browser's queue, or null where nothing can be kept (no IndexedDB): the till then sends as it always did. */
export function orderQueue(): OrderQueue | null {
  if (shared) return shared;
  const db = browserQueueDb();
  if (!db) return null;
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(LOCK);
  const queue = new OrderQueue(db, {
    locks: typeof navigator === 'undefined' ? undefined : navigator.locks,
    announce: () => channel?.postMessage('changed'),
  });
  if (channel) channel.onmessage = () => void queue.load().catch(() => undefined);
  shared = queue;
  return queue;
}
