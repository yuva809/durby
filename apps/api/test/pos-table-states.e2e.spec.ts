import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  diningTableSchema,
  floorResponseSchema,
  productCategorySchema,
  productSchema,
  reservationsFloorResponseSchema,
  sendTicketResponseSchema,
  type SystemRole,
} from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/**
 * docs/modules/pos.md → Table states: "bill requested" (all billed, a check unpaid) and "needs cleaning" (a closed
 * table waits for Cleaned while pos.tableCleaning is on), on the Service floor and as a badge on Host.
 */
describe('pos table states', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    server = app.getHttpServer() as App;
    seed = new RbacSeed(app);
    entitlements = app.get(EntitlementsAdmin);
  });

  afterAll(async () => {
    await app.close();
  });

  async function memberToken(org: SeededOrg, role: SystemRole) {
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles[role], {});
    return seed.token(userId, org.id);
  }
  const get = (token: string, path: string) =>
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });
  const post = (token: string, path: string, body?: unknown) =>
    withIdempotencyKey(request(server).post(`/api/v1${path}`).auth(token, { type: 'bearer' })).send(
      body ?? {},
    );
  const put = (token: string, path: string, body: unknown) =>
    withIdempotencyKey(request(server).put(`/api/v1${path}`).auth(token, { type: 'bearer' })).send(
      body as object,
    );

  async function restaurant() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await memberToken(org, 'owner');
    const food = productCategorySchema.parse(
      (await post(owner, '/catalog/categories', { name: 'Food' }).expect(201)).body,
    );
    const soup = productSchema.parse(
      (
        await post(owner, '/catalog/products', {
          categoryId: food.id,
          name: 'Soup',
          price: '6.90',
          taxRate: '7',
        }).expect(201)
      ).body,
    ).id;
    const here = org.locations[0];
    const table = diningTableSchema.parse(
      (await post(owner, '/pos/tables', { locationId: here, name: 'T1', seats: 4 }).expect(201))
        .body,
    ).id;
    return { org, owner, soup, here, table };
  }
  type R = Awaited<ReturnType<typeof restaurant>>;

  const openOrder = async (r: R, token = r.owner) =>
    sendTicketResponseSchema.parse(
      (
        await post(token, `/pos/tables/${r.table}/tickets`, {
          lines: [{ productId: r.soup, quantity: 1 }],
        }).expect(201)
      ).body,
    ).order.id;
  const tile = async (r: R) =>
    floorResponseSchema
      .parse((await get(r.owner, `/pos/floor?locationId=${r.here}`).expect(200)).body)
      .data.find((t) => t.id === r.table)!;
  const hostTile = async (r: R) =>
    reservationsFloorResponseSchema
      .parse((await get(r.owner, `/reservations/floor?locationId=${r.here}`).expect(200)).body)
      .data.find((t) => t.id === r.table)!;

  it('shows the bill as asked for once everything is billed and a check is unpaid', async () => {
    const r = await restaurant();
    const order = await openOrder(r);
    expect((await tile(r)).order).toMatchObject({ unpaidChecks: 0 });
    await post(r.owner, '/pos/bills', { orderIds: [order] }).expect(201);
    expect((await tile(r)).order).toMatchObject({ unbilled: '0.00', unpaidChecks: 1 });
    expect((await get(r.owner, `/pos/orders/${order}`).expect(200)).body).toMatchObject({
      unpaidChecks: 1,
    });
  });

  it('a closed table needs cleaning until Cleaned; Host shows the badge; a new order clears it', async () => {
    const r = await restaurant();
    const order = await openOrder(r);
    expect((await tile(r)).needsCleaningSince).toBeNull();
    await post(r.owner, `/pos/orders/${order}/close`, { reason: 'Test' }).expect(201);

    const after = await tile(r);
    expect(after.order).toBeNull();
    expect(after.needsCleaningSince).toEqual(expect.any(String));
    expect(await hostTile(r)).toMatchObject({ state: 'free', needsCleaning: true });

    const waiter = await memberToken(r.org, 'waiter');
    await post(waiter, `/pos/tables/${r.table}/cleaned`).expect(204);
    expect((await tile(r)).needsCleaningSince).toBeNull();
    expect((await hostTile(r)).needsCleaning).toBe(false);
    // Again: nothing changes, one audit row and one event.
    await post(waiter, `/pos/tables/${r.table}/cleaned`).expect(204);
    const [audits, events] = await seed.as(r.org.id, (db) =>
      Promise.all([
        db.auditLog.count({ where: { action: 'pos.dining_table.cleaned' } }),
        db.outboxEvent.count({ where: { type: 'pos.dining_table.cleaned' } }),
      ]),
    );
    expect([audits, events]).toEqual([1, 1]);

    // Closed again, then the next guests order without anyone tapping Cleaned.
    const next = await openOrder(r);
    await post(r.owner, `/pos/orders/${next}/close`, { reason: 'Test' }).expect(201);
    expect((await tile(r)).needsCleaningSince).not.toBeNull();
    await openOrder(r);
    await post(r.owner, `/pos/orders/${(await tile(r)).order!.id}/close`, {
      reason: 'Test',
    }).expect(201);
    await openOrder(r);
    const busy = await tile(r);
    expect(busy.needsCleaningSince).toBeNull();
    const stored = await seed.as(r.org.id, (db) =>
      db.diningTable.findUniqueOrThrow({ where: { id: r.table } }),
    );
    expect(stored.needsCleaningSince).toBeNull();
  });

  it('frees a closed table at once where the location switched cleaning off', async () => {
    const r = await restaurant();
    await put(r.owner, `/settings/pos.tableCleaning?locationId=${r.here}`, {
      value: false,
    }).expect(200);
    const order = await openOrder(r);
    await post(r.owner, `/pos/orders/${order}/close`, { reason: 'Test' }).expect(201);
    expect((await tile(r)).needsCleaningSince).toBeNull();
  });

  it('needs pos.orders.take at the table, and never reaches another organization', async () => {
    const r = await restaurant();
    // A cashier sees the floor but doesn't take orders.
    const cashier = await memberToken(r.org, 'cashier');
    await post(cashier, `/pos/tables/${r.table}/cleaned`).expect(403);
    const other = await restaurant();
    await post(other.owner, `/pos/tables/${r.table}/cleaned`).expect(404);
    await post(r.owner, `/pos/tables/${uuidv7()}/cleaned`).expect(404);
  });
});
