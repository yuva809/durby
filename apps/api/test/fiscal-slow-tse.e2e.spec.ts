import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billSchema,
  cashMovementSchema,
  diningTableSchema,
  productCategorySchema,
  productSchema,
  receiptSchema,
  sendTicketResponseSchema,
  type SystemRole,
} from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { FakeFiskaly } from '../src/modules/fiscal/fake-fiskaly';
import { FISCAL_SECRETS, FISKALY } from '../src/modules/fiscal/fiscal.tokens';
import { SecretBox } from '../src/modules/fiscal/secret-box';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { OutboxEventRunner } from '../src/platform/outbox';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/**
 * docs/modules/fiscal.md → Slow TSE (ADR 0113): whatever the TSE does, a booking is answered with its receipt, booked
 * once however often the request is repeated, and signed exactly once in the end.
 */
describe('fiscal: a slow TSE', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;
  const fiskaly = new FakeFiskaly();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FISKALY)
      .useValue(fiskaly)
      .overrideProvider(FISCAL_SECRETS)
      .useValue(new SecretBox('d'.repeat(64)))
      .compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    server = app.getHttpServer() as App;
    seed = new RbacSeed(app);
    entitlements = app.get(EntitlementsAdmin);
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    fiskaly.down = false;
    fiskaly.slowMs = 0;
  });

  async function memberToken(org: SeededOrg, role: SystemRole) {
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles[role]);
    return seed.token(userId, org.id);
  }
  const post = (token: string, path: string, body: unknown = {}) =>
    withIdempotencyKey(
      request(server).post(`/api/v1${path}`).auth(token, { type: 'bearer' }),
      uuidv7(),
    ).send(body as object);
  const get = (token: string, path: string) =>
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });

  /** Soup 6.90 at 7 %, cola 3.80 at 19 %, a table, and the location's TSE switched on. */
  async function restaurant() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await memberToken(org, 'owner');
    const here = org.locations[0];
    await seed.as(org.id, (db) =>
      db.location.update({ where: { id: here }, data: { address: 'Hauptstraße 1, 10115 Berlin' } }),
    );
    const category = productCategorySchema.parse(
      (await post(owner, '/catalog/categories', { name: 'Food' }).expect(201)).body,
    ).id;
    const product = async (name: string, price: string, taxRate: string) =>
      productSchema.parse(
        (
          await post(owner, '/catalog/products', {
            categoryId: category,
            name,
            price,
            taxRate,
          }).expect(201)
        ).body,
      ).id;
    const soup = await product('Soup', '6.90', '7');
    const cola = await product('Cola', '3.80', '19');
    const table = diningTableSchema.parse(
      (await post(owner, '/pos/tables', { locationId: here, name: 'T1', seats: 4 }).expect(201))
        .body,
    ).id;
    await request(server)
      .post('/api/v1/fiscal/units')
      .auth(owner, { type: 'bearer' })
      .send({ locationId: here })
      .expect(200);
    return { org, owner, here, soup, cola, table };
  }
  type R = Awaited<ReturnType<typeof restaurant>>;

  /** Two soups and a cola sent, then billed as one check: 6.90 × 2 + 3.80 = 17.60. */
  async function billedCheck(r: R) {
    const order = sendTicketResponseSchema.parse(
      (
        await post(r.owner, `/pos/tables/${r.table}/tickets`, {
          lines: [
            { productId: r.soup, quantity: 2 },
            { productId: r.cola, quantity: 1 },
          ],
        }).expect(201)
      ).body,
    ).order;
    const bill = billSchema.parse(
      (await post(r.owner, '/pos/bills', { orderIds: [order.id] }).expect(201)).body,
    );
    return bill.checks[0]!.id;
  }

  const payment = (guestCheckId: string) => ({
    guestCheckId,
    payments: [{ method: 'cash', amount: '17.60' }],
  });
  const send = (r: R, path: string, body: unknown, key: string) =>
    withIdempotencyKey(
      request(server).post(`/api/v1${path}`).auth(r.owner, { type: 'bearer' }),
      key,
    ).send(body as object);
  const sell = async (r: R) =>
    receiptSchema.parse(
      (await post(r.owner, '/fiscal/checkout', payment(await billedCheck(r))).expect(201)).body,
    );
  const voucher = (r: R) => ({
    locationId: r.here,
    amount: '50.00',
    payments: [{ method: 'cash', amount: '50.00' }],
  });
  const waitSeconds = (r: R, seconds: number, locationId = r.here) =>
    withIdempotencyKey(
      request(server)
        .put(`/api/v1/settings/pos.tseWaitSeconds?locationId=${locationId}`)
        .auth(r.owner, { type: 'bearer' }),
      uuidv7(),
    )
      .send({ value: seconds })
      .expect(200);
  /** The background: runs every retry queued for the restaurant, as the worker does once they are due. */
  const background = async (r: R) => {
    const events = await seed.as(r.org.id, (db) =>
      db.outboxEvent.findMany({ where: { type: 'fiscal.transaction.retry' } }),
    );
    for (const e of events)
      await app.get(OutboxEventRunner).run({
        eventId: e.id,
        tenantId: r.org.id,
        type: 'fiscal.transaction.retry',
        version: e.version,
        payload: e.payload as Record<string, unknown>,
        occurredAt: e.occurredAt.toISOString(),
        handler: 'fiscal.retry',
      });
  };
  const transactions = (r: R) =>
    seed.as(r.org.id, (db) => db.fiscalTransaction.findMany({ orderBy: { id: 'asc' } }));

  /** Every action the till signs: what it needs first, its request, and what it books. */
  const ACTIONS: {
    name: string;
    prepare: (r: R) => Promise<{ path: string; body: object }>;
    kind: string;
  }[] = [
    {
      name: 'checkout',
      prepare: async (r) => ({ path: '/fiscal/checkout', body: payment(await billedCheck(r)) }),
      kind: 'sale',
    },
    {
      name: 'storno',
      prepare: async (r) => ({
        path: `/fiscal/receipts/${(await sell(r)).id}/cancel`,
        body: { reason: 'Wrong table' },
      }),
      kind: 'cancellation',
    },
    {
      name: 'partial refund',
      prepare: async (r) => ({
        path: `/fiscal/receipts/${(await sell(r)).id}/refund`,
        body: { amounts: [{ taxRate: '7.00', gross: '2.00' }], method: 'cash', reason: 'Cold' },
      }),
      kind: 'refund',
    },
    {
      name: 'voucher sale',
      prepare: (r) => Promise.resolve({ path: '/fiscal/vouchers', body: voucher(r) }),
      kind: 'voucher_sale',
    },
    {
      name: 'storno of a voucher sale',
      prepare: async (r) => {
        const sold = receiptSchema.parse(
          (await post(r.owner, '/fiscal/vouchers', voucher(r)).expect(201)).body,
        );
        return { path: `/fiscal/receipts/${sold.id}/cancel`, body: { reason: 'Changed mind' } };
      },
      kind: 'cancellation',
    },
    {
      name: 'cash in',
      prepare: (r) =>
        Promise.resolve({
          path: '/fiscal/cash-movements',
          body: { locationId: r.here, direction: 'in', amount: '20.00', reason: 'Float' },
        }),
      kind: 'cash',
    },
  ];
  const booked = (r: R, kind: string) =>
    seed.as(r.org.id, (db) =>
      kind === 'cash'
        ? db.posCashMovement.count()
        : db.posReceipt.count({ where: { kind: kind as 'sale' } }),
    );

  /** Each action at its own restaurant, prepared with a quick TSE, then sent twice with one key, all at once. */
  async function everyAction(tse: () => void) {
    const prepared = [];
    for (const action of ACTIONS) {
      const r = await restaurant();
      prepared.push({ action, r, ...(await action.prepare(r)), key: uuidv7() });
    }
    tse();
    const results = await Promise.all(
      prepared.map(async (p) => ({
        ...p,
        first: await send(p.r, p.path, p.body, p.key),
        again: await send(p.r, p.path, p.body, p.key),
      })),
    );
    fiskaly.down = false;
    fiskaly.slowMs = 0;
    return results;
  }

  it.each([
    { tse: 'fast', set: () => undefined, tseFailed: false },
    // Longer than the 5 s a database transaction may take: that used to end in "busy" after the booking.
    { tse: 'slow', set: () => (fiskaly.slowMs = 5_500), tseFailed: true },
    { tse: 'switched-off', set: () => (fiskaly.down = true), tseFailed: true },
  ])(
    'answers every action once with a $tse TSE, and signs it once in the end',
    async ({ set, tseFailed }) => {
      for (const { action, r, first, again } of await everyAction(set)) {
        expect([action.name, first.status], JSON.stringify(first.body)).toEqual([action.name, 201]);
        expect(first.body).toMatchObject({ tseFailed });
        expect([action.name, again.status]).toEqual([action.name, 201]);
        expect(again.headers['idempotent-replayed']).toBe('true');
        expect(again.body).toEqual(first.body);
        expect([action.name, await booked(r, action.kind)]).toEqual([action.name, 1]);

        await background(r);
        const rows = await transactions(r);
        expect(rows.map((t) => t.state)).toEqual(rows.map(() => 'signed'));
        // One TSE transaction per booking: the numbers run without a gap or a second one.
        expect(rows.map((t) => t.number).sort()).toEqual(rows.map((_, i) => i + 1));
        await post(r.owner, '/fiscal/closings', { locationId: r.here }).expect(201);
      }
    },
    60_000,
  );

  it('waits as long as the location is set to, and only there', async () => {
    const r = await restaurant();
    const other = await restaurant();
    await waitSeconds(r, 2);
    const [mine, theirs] = [await billedCheck(r), await billedCheck(other)];
    fiskaly.slowMs = 1_200; // start and finish: 2.4 s together
    const [a, b] = await Promise.all([
      post(r.owner, '/fiscal/checkout', payment(mine)).expect(201),
      post(other.owner, '/fiscal/checkout', payment(theirs)).expect(201),
    ]);
    expect(a.body).toMatchObject({ tseFailed: true });
    expect(b.body).toMatchObject({ tseFailed: false });
    await withIdempotencyKey(
      request(server)
        .put(`/api/v1/settings/pos.tseWaitSeconds?locationId=${r.here}`)
        .auth(r.owner, { type: 'bearer' }),
      uuidv7(),
    )
      .send({ value: 16 })
      .expect(422);
  });

  it('signs in the background at a TSE that needs longer than a database transaction may take', async () => {
    const r = await restaurant();
    fiskaly.down = true;
    await sell(r);
    fiskaly.down = false;
    fiskaly.slowMs = 3_000; // start and finish: 6 s together
    await background(r);
    expect((await transactions(r)).map((t) => t.state)).toEqual(['signed']);
  });

  it('keeps the signature of a sale the TSE signed although its answer was lost, also by "Retry now"', async () => {
    // As the earlier release left it: signed at the TSE, but refused in Durby since the start was sent again.
    const s = await restaurant();
    await waitSeconds(s, 2);
    const check = await billedCheck(s);
    fiskaly.slowMs = 1_200;
    await post(s.owner, '/fiscal/checkout', payment(check)).expect(201);
    fiskaly.slowMs = 0;
    const [row] = await transactions(s);
    expect(row).toMatchObject({ state: 'pending', revision: 1 });
    await seed.as(s.org.id, (db) =>
      db.fiscalTransaction.update({
        where: { id: row!.id },
        data: { revision: 0, state: 'failed', lastError: 'fiskaly answered 409' },
      }),
    );
    const retried = await request(server)
      .post(`/api/v1/fiscal/transactions/${row!.id}/retry`)
      .auth(s.owner, { type: 'bearer' })
      .expect(200);
    expect(retried.body).toEqual({ state: 'signed' });
    expect((await transactions(s))[0]).toMatchObject({ state: 'signed', number: 1 });
  });

  it('stores one signature when the till and the background sign at the same moment', async () => {
    const r = await restaurant();
    const check = await billedCheck(r);
    fiskaly.slowMs = 800;
    const paying = post(r.owner, '/fiscal/checkout', payment(check)).then((res) => res);
    await expect
      .poll(async () => (await transactions(r)).length, { timeout: 5_000, interval: 50 })
      .toBe(1);
    await background(r);
    expect((await paying).body).toMatchObject({ tseFailed: false });
    const rows = await transactions(r);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'signed', number: 1 });
  });

  it("never signs or repeats another organization's booking", async () => {
    const r = await restaurant();
    const other = await restaurant();
    const check = await billedCheck(r);
    fiskaly.down = true;
    const key = uuidv7();
    await send(r, '/fiscal/checkout', payment(check), key).expect(201);
    await send(other, '/fiscal/checkout', payment(check), key).expect(404);
    const [row] = await transactions(r);
    await request(server)
      .post(`/api/v1/fiscal/transactions/${row!.id}/retry`)
      .auth(other.owner, { type: 'bearer' })
      .expect(404);
    expect(await booked(r, 'sale')).toBe(1);
    expect(await booked(other, 'sale')).toBe(0);
    // Each organization's own wait: one's setting says nothing about the other's location.
    await withIdempotencyKey(
      request(server)
        .put(`/api/v1/settings/pos.tseWaitSeconds?locationId=${r.here}`)
        .auth(other.owner, { type: 'bearer' }),
      uuidv7(),
    )
      .send({ value: 2 })
      .expect(404);
  });
});
