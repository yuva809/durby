import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { indexedDbQueue, type QueueDb, type QueuedOrder } from './queue-db';
import { deliver, type Delivery, OrderQueue, type Owner, STALE_AFTER_MS } from './queue';

/** docs/modules/pos.md → Offline orders (ADR 0098). */

const ANNA: Owner = { userId: 'anna', organizationId: 'org' };
const BEN: Owner = { userId: 'ben', organizationId: 'org' };
const DOWN: Delivery = { kind: 'waiting', down: true };
const SENT: Delivery = { kind: 'sent', response: null };

const order = (id: string, tableId = 't1', owner = ANNA) => ({
  id,
  ...owner,
  tableId,
  tableName: tableId.toUpperCase(),
  body: { lines: [] } as unknown as QueuedOrder['body'],
  lines: [],
  total: '6.90',
});

describe('OrderQueue', () => {
  let factory: IDBFactory;
  let now: number;
  let queue: OrderQueue;
  const open = () => new OrderQueue(indexedDbQueue(factory), { now: () => now });

  beforeEach(() => {
    factory = new IDBFactory();
    now = 1_000_000_000;
    queue = open();
  });

  const add = async (id: string, tableId?: string, owner?: Owner) => {
    now += 1;
    await queue.add(order(id, tableId, owner));
  };
  const flush = (send: (o: QueuedOrder) => Promise<Delivery>, owner = ANNA) =>
    queue.flush(owner, send, () => owner);
  const ids = () => queue.snapshot().orders.map((o) => o.id);

  it('keeps an order and its key across a reload until it is sent, once', async () => {
    await add('k1');
    const keys: string[] = [];
    await flush((o) => {
      keys.push(o.id);
      return Promise.resolve(DOWN);
    });
    queue = open();
    await queue.load();
    expect(queue.snapshot().orders[0]).toMatchObject({ id: 'k1', tried: true });
    const send = (o: QueuedOrder) => {
      keys.push(o.id);
      return Promise.resolve(SENT);
    };
    await flush(send);
    await flush(send);
    expect(keys).toEqual(['k1', 'k1']);
    expect(ids()).toEqual([]);
    expect(queue.snapshot().arrivals.map((a) => a.tableName)).toEqual(['T1']);
  });

  it('marks an order as tried before it is sent, so a crash in between keeps it safe', async () => {
    await add('k1');
    await flush(async () => {
      const other = open();
      await other.load();
      expect(other.snapshot().orders[0]?.tried).toBe(true);
      return DOWN;
    });
    expect(await queue.remove('k1')).toBe(false);
    expect(ids()).toEqual(['k1']);
  });

  it('sends a table in order; a refused order holds back only its own table', async () => {
    await add('a1', 't1');
    await add('a2', 't1');
    await add('b1', 't2');
    const seen: string[] = [];
    const send = (o: QueuedOrder): Promise<Delivery> => {
      seen.push(o.id);
      return Promise.resolve(
        o.id === 'a1' ? { kind: 'refused', code: 'pos.product_sold_out' } : SENT,
      );
    };
    await flush(send);
    expect(seen).toEqual(['a1', 'b1']);
    expect(ids()).toEqual(['a1', 'a2']);
    // It is not tried again on its own; deleted, the next one goes.
    await flush(send);
    expect(seen).toEqual(['a1', 'b1']);
    expect(await queue.remove('a1')).toBe(true);
    await flush(send);
    expect(seen).toEqual(['a1', 'b1', 'a2']);
  });

  it('sends a refused order again under a new key', async () => {
    await add('k1');
    await flush(() => Promise.resolve({ kind: 'refused', code: 'pos.product_sold_out' }));
    await queue.retry('k1', 'k2');
    const seen: string[] = [];
    await flush((o) => {
      seen.push(o.id);
      return Promise.resolve(SENT);
    });
    expect(seen).toEqual(['k2']);
  });

  it('never sends an order older than 12 hours on its own', async () => {
    await add('k1');
    now += STALE_AFTER_MS + 1;
    const send = vi.fn(() => Promise.resolve(SENT));
    await flush(send);
    expect(send).not.toHaveBeenCalled();
    await queue.retry('k1', 'unused');
    await flush(send);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("leaves someone else's orders alone, and stops when the person signs out", async () => {
    await add('ben', 't1', BEN);
    await add('a1', 't1');
    await add('a2', 't2');
    const seen: string[] = [];
    let current: Owner | null = ANNA;
    await queue.flush(
      ANNA,
      (o) => {
        seen.push(o.id);
        current = BEN;
        return Promise.resolve(SENT);
      },
      () => current,
    );
    expect(seen).toEqual(['a1']);
    expect(ids().sort()).toEqual(['a2', 'ben']);
  });

  it('runs one sender at a time', async () => {
    await add('k1');
    const send = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return SENT;
    });
    await Promise.all([flush(send), flush(send)]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('says what happened to an order sent now, without announcing it a second time', async () => {
    const now = (id: string, answer: Delivery) =>
      queue.sendNow(
        order(id),
        () => Promise.resolve(answer),
        () => ANNA,
      );
    expect(await now('k1', SENT)).toEqual(SENT);
    expect(queue.snapshot().arrivals).toEqual([]);
    const refused: Delivery = { kind: 'refused', code: 'pos.product_sold_out' };
    expect(await now('k2', refused)).toEqual(refused);
    expect(ids()).toEqual([]);
    expect(await now('k3', DOWN)).toEqual(DOWN);
    expect(ids()).toEqual(['k3']);
    // k3 is still first at the table.
    expect((await now('k4', DOWN))?.kind).toBe('waiting');
  });

  it('fails loudly when the device cannot save', async () => {
    const full: QueueDb = {
      all: () => Promise.resolve([]),
      put: () => Promise.reject(new Error('full')),
      remove: () => Promise.resolve(),
    };
    await expect(new OrderQueue(full).add(order('k1'))).rejects.toThrow('full');
    expect(
      await new OrderQueue(full).sendNow(
        order('k1'),
        () => Promise.resolve(SENT),
        () => ANNA,
      ),
    ).toBeNull();
  });
});

describe('deliver', () => {
  const queued = { ...order('key-1'), savedAt: 0, tried: true, refused: null, confirmed: false };
  const answer = (status: number, body: unknown = {}) => {
    const apiFetch = vi.fn((...args: [path: string, init?: RequestInit]) =>
      Promise.resolve(Response.json(body, { status, statusText: args[0] })),
    );
    return { store: { apiFetch }, apiFetch };
  };

  it('sends the saved key', async () => {
    const { store, apiFetch } = answer(201);
    await deliver(store, queued);
    expect(apiFetch.mock.calls[0]![0]).toBe('/api/v1/pos/tables/t1/tickets');
    expect(new Headers(apiFetch.mock.calls[0]![1]?.headers).get('Idempotency-Key')).toBe('key-1');
  });

  it.each([401, 429, 500, 502, 503, 504])('keeps waiting after a %s', async (status) => {
    expect((await deliver(answer(status).store, queued)).kind).toBe('waiting');
  });

  it('keeps waiting without a connection and while the first try still runs', async () => {
    const broken = { apiFetch: () => Promise.reject(new TypeError('failed')) };
    expect(await deliver(broken, queued)).toEqual(DOWN);
    const running = answer(409, { code: 'idempotency.request_in_progress', message: 'x' });
    expect(await deliver(running.store, queued)).toEqual({ kind: 'waiting', down: false });
  });

  it('takes any other answer as a refusal', async () => {
    const refused = answer(409, { code: 'pos.product_sold_out', message: 'x' });
    expect(await deliver(refused.store, queued)).toEqual({
      kind: 'refused',
      code: 'pos.product_sold_out',
    });
    expect((await deliver(answer(422).store, queued)).kind).toBe('refused');
  });
});
