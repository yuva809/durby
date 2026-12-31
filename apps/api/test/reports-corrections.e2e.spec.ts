import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  addDays,
  billSchema,
  type CorrectionsReportResponse,
  correctionsReportResponseSchema,
  diningTableSchema,
  discountSchema,
  type Order,
  productCategorySchema,
  productSchema,
  receiptSchema,
  reportPlacesResponseSchema,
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

/** docs/modules/reports.md → Corrections (ADR 0111): what the till wrote, read back through the report. */
describe('/api/v1/reports/corrections', () => {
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

  const get = (token: string, path: string) =>
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });
  const post = (token: string, path: string, body: object = {}) =>
    withIdempotencyKey(
      request(server).post(`/api/v1${path}`).auth(token, { type: 'bearer' }),
      uuidv7(),
    ).send(body);

  async function member(org: SeededOrg, role: SystemRole, name?: string, locations?: string[]) {
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles[role], {
      ...(name ? { displayName: name } : {}),
      ...(locations ? { locations } : {}),
    });
    return { userId, token: await seed.token(userId, org.id) };
  }

  async function restaurant() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = (await member(org, 'owner')).token;
    const waiter = await member(org, 'waiter', 'Ana');
    const [here, there] = org.locations;
    const categoryId = productCategorySchema.parse(
      (await post(owner, '/catalog/categories', { name: 'Food' }).expect(201)).body,
    ).id;
    const product = async (name: string, price: string) =>
      productSchema.parse(
        (
          await post(owner, '/catalog/products', {
            categoryId,
            name,
            price,
            taxRate: '7',
          }).expect(201)
        ).body,
      ).id;
    const table = async (name: string, locationId = here) =>
      diningTableSchema.parse(
        (await post(owner, '/pos/tables', { locationId, name, seats: 4 }).expect(201)).body,
      ).id;
    const send = async (tableId: string, productId: string, quantity = 1): Promise<Order> =>
      sendTicketResponseSchema.parse(
        (
          await post(waiter.token, `/pos/tables/${tableId}/tickets`, {
            lines: [{ productId, quantity }],
          }).expect(201)
        ).body,
      ).order;
    const bill = async (...orderIds: string[]) =>
      billSchema.parse((await post(waiter.token, '/pos/bills', { orderIds }).expect(201)).body);
    const pay = async (guestCheckId: string, amount: string) =>
      receiptSchema.parse(
        (
          await post(waiter.token, '/fiscal/checkout', {
            guestCheckId,
            payments: [{ method: 'cash', amount }],
          }).expect(201)
        ).body,
      );
    const close = (orderId: string, reason?: string) =>
      post(waiter.token, `/pos/orders/${orderId}/close`, reason ? { reason } : {}).expect(201);
    return { org, owner, waiter, here, there, product, table, send, bill, pay, close };
  }

  /** Yesterday to tomorrow, so the business day of the run is in it whatever the hour. */
  const today = new Date().toISOString().slice(0, 10);
  const period = `?from=${addDays(today, -1)}&to=${addDays(today, 1)}`;
  const report = async (token: string, query = period): Promise<CorrectionsReportResponse> =>
    correctionsReportResponseSchema.parse(
      (await get(token, `/reports/corrections${query}`).expect(200)).body,
    );
  const lineOf = (order: Order) => order.tickets.at(-1)!.lines[0]!.id;
  const NONE = { count: 0, amount: '0.00' };

  it('lists each correction with its amount, reason and person', async () => {
    const r = await restaurant();
    const soup = await r.product('Soup', '6.90');
    const [t1, t2] = [await r.table('T1'), await r.table('T2')];

    // Two of three soups cancelled, 10 % off the rest, billed, the bill taken back, billed again and paid.
    const order = await r.send(t1, soup, 3);
    const w = r.waiter.token;
    await post(w, `/pos/orders/${order.id}/voids`, {
      lines: [{ lineId: lineOf(order), quantity: 2 }],
      reason: 'Wrong item',
    }).expect(201);
    const dropped = discountSchema.parse(
      (
        await post(w, `/pos/orders/${order.id}/discounts`, {
          kind: 'percent',
          value: '50',
          reason: 'Typo',
        }).expect(201)
      ).body,
    );
    await post(w, `/pos/orders/${order.id}/discounts/${dropped.id}/void`).expect(201);
    await post(w, `/pos/orders/${order.id}/discounts`, {
      orderLineId: lineOf(order),
      kind: 'amount',
      value: '0.90',
      reason: 'Regular guest',
    }).expect(201);
    const first = await r.bill(order.id);
    await post(w, `/pos/bills/${first.id}/cancel`, { reason: 'Forgot the tea' }).expect(201);
    const second = await r.bill(order.id);
    const receipt = await r.pay(second.checks[0]!.id, '6.00');
    await post(w, `/fiscal/receipts/${receipt.id}/refund`, {
      amounts: [{ taxRate: '7', gross: '1.50' }],
      method: 'cash',
      reason: 'Cold',
    }).expect(201);
    await r.close(order.id);

    const left = await r.send(t2, soup, 2);
    await r.close(left.id, 'Guests left');

    const result = await report(r.owner);
    const totals = {
      unpaid: { count: 1, amount: '13.80' },
      item: { count: 1, amount: '13.80' },
      bill: { count: 1, amount: '6.00' },
      discount: { count: 1, amount: '0.90' },
      refund: { count: 1, amount: '1.50' },
    };
    expect(result.totals).toEqual(totals);
    expect(result.people).toEqual([{ userId: r.waiter.userId, name: 'Ana', ...totals }]);
    expect(
      result.entries.map((e) => [e.kind, e.table, e.subject, e.quantity, e.amount, e.reason]),
    ).toEqual([
      ['unpaid', 'T2', left.number, null, '13.80', 'Guests left'],
      ['refund', 'T1', receipt.number, null, '1.50', 'Cold'],
      ['bill', 'T1', first.checks[0]!.number, null, '6.00', 'Forgot the tea'],
      ['discount', 'T1', 'Soup', null, '0.90', 'Regular guest'],
      ['item', 'T1', 'Soup', 2, '13.80', 'Wrong item'],
    ]);
  });

  it('explains an evening where sales and payments differ: orders entered twice, a late drink, an unpaid bill', async () => {
    const r = await restaurant();
    const evening = async (name: string, amount: string) => ({
      table: await r.table(name),
      meal: await r.product(`Meal ${name}`, amount),
    });
    const paid = async (tableId: string, meal: string, amount: string) => {
      const order = await r.send(tableId, meal);
      await r.pay((await r.bill(order.id)).checks[0]!.id, amount);
      return order;
    };
    // Three tables closed without a bill and entered again; the guests paid the second order.
    for (const [name, wrong, right] of [
      ['T5', '75.10', '78.10'],
      ['T9', '90.00', '89.70'],
      ['T6', '121.60', '112.70'],
    ] as const) {
      const { table, meal } = await evening(name, wrong);
      await r.close((await r.send(table, meal)).id, 'Entered twice');
      const again = await paid(table, await r.product(`Again ${name}`, right), right);
      await r.close(again.id);
    }
    // One drink after the bill was paid.
    const late = await evening('T4', '49.00');
    const order = await paid(late.table, late.meal, '49.00');
    await r.send(late.table, await r.product('Drink', '5.20'));
    await r.close(order.id, 'Forgot the drink');
    // One dish on the house, the rest billed and never paid.
    const open = await evening('T11', '29.30');
    const dish = await r.product('Dish', '16.90');
    const given = await r.send(open.table, dish);
    await post(r.waiter.token, `/pos/orders/${given.id}/discounts`, {
      orderLineId: lineOf(given),
      kind: 'percent',
      value: '100',
      reason: 'On the house',
    }).expect(201);
    await r.send(open.table, open.meal);
    const check = (await r.bill(given.id)).checks[0]!;
    expect(check.gross).toBe('29.30');
    await r.close(given.id, 'Guests left');

    const before = await report(r.owner);
    expect(before.totals.unpaid).toEqual({ count: 5, amount: '321.20' });
    expect(before.totals.discount).toEqual({ count: 1, amount: '16.90' });
    expect(before.totals.item).toEqual(NONE);
    expect(
      before.entries.filter((e) => e.kind === 'unpaid').map((e) => [e.table, e.amount]),
    ).toEqual([
      ['T11', '29.30'],
      ['T4', '5.20'],
      ['T6', '121.60'],
      ['T9', '90.00'],
      ['T5', '75.10'],
    ]);

    // Found in the drawer the next day: the table is no longer unpaid.
    await r.pay(check.id, '29.30');
    expect((await report(r.owner)).totals.unpaid).toEqual({ count: 4, amount: '291.90' });
  });

  it('leaves out moved items and merged orders, and counts a bill over two tables once', async () => {
    const r = await restaurant();
    const soup = await r.product('Soup', '5.00');
    const [a, b, c] = [await r.table('A'), await r.table('B'), await r.table('C')];
    const w = r.waiter.token;

    const source = await r.send(a, soup, 2);
    await post(w, `/pos/orders/${source.id}/transfer`, {
      tableId: b,
      lines: [{ lineId: lineOf(source), quantity: 1 }],
    }).expect(201);
    expect((await report(r.owner)).totals).toEqual({
      unpaid: NONE,
      item: NONE,
      bill: NONE,
      discount: NONE,
      refund: NONE,
    });

    // C merged into A: C closes with nothing of its own.
    const merged = await r.send(c, soup);
    await post(w, `/pos/orders/${merged.id}/merge`, { orderId: source.id }).expect(201);
    expect((await report(r.owner)).totals.unpaid).toEqual(NONE);

    // A and B on one bill nobody pays: 3 × 5.00 once, for the table closed first.
    const floor = (await get(w, `/pos/tables/${b}/order`).expect(200)).body as { order: Order };
    await r.bill(source.id, floor.order.id);
    await r.close(source.id, 'Guests left');
    await r.close(floor.order.id, 'Guests left');
    const result = await report(r.owner);
    expect(result.totals.unpaid).toEqual({ count: 1, amount: '15.00' });
    expect(result.entries.map((e) => e.table)).toEqual(['A']);
  });

  it("shows only the caller's locations, and nothing of another organization", async () => {
    const r = await restaurant();
    const soup = await r.product('Soup', '5.00');
    await r.close((await r.send(await r.table('T1'), soup)).id, 'Test');
    await r.close((await r.send(await r.table('F1', r.there), soup, 2)).id, 'Test');
    expect((await report(r.owner)).totals.unpaid.amount).toBe('15.00');
    expect((await report(r.owner, `${period}&locationId=${r.there}`)).totals.unpaid.amount).toBe(
      '10.00',
    );

    const manager = (await member(r.org, 'manager', 'Mia', [r.here])).token;
    expect((await report(manager)).entries.map((e) => e.locationId)).toEqual([r.here]);
    await get(manager, `/reports/corrections${period}&locationId=${r.there}`).expect(404);
    const places = reportPlacesResponseSchema.parse(
      (await get(manager, '/reports/corrections/places').expect(200)).body,
    );
    expect(places.places.map((p) => p.locationId)).toEqual([r.here]);

    const other = await restaurant();
    expect(await report(other.owner)).toMatchObject({ people: [], entries: [] });
    await get(other.owner, `/reports/corrections${period}&locationId=${r.here}`).expect(404);
  });

  it('is not for the people it is about, and needs the till', async () => {
    const r = await restaurant();
    for (const role of ['waiter', 'cashier', 'staff'] as const) {
      const { token } = await member(r.org, role);
      await get(token, `/reports/corrections${period}`).expect(403);
      await get(token, '/reports/corrections/places').expect(403);
    }
    await get(r.owner, '/reports/corrections').expect(400);
    await entitlements.setOverride(r.org.id, 'pos', false, undefined, 'cli.entitlements');
    await get(r.owner, `/reports/corrections${period}`).expect(403);
  });
});
