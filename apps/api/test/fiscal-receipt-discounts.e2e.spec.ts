import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billSchema,
  diningTableSchema,
  productCategorySchema,
  productSchema,
  receiptLinkSchema,
  receiptSchema,
  sendTicketResponseSchema,
  type Receipt,
  type SystemRole,
} from '@durby/shared';
import Decimal from 'decimal.js';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { FakeFiskaly } from '../src/modules/fiscal/fake-fiskaly';
import { FISCAL_SECRETS, FISKALY } from '../src/modules/fiscal/fiscal.tokens';
import { SecretBox } from '../src/modules/fiscal/secret-box';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/**
 * docs/modules/fiscal.md → Receipt: a discounted item carries its discount, so the lines of a receipt add up to its
 * total: on the sale, its storno and the digital receipt. Against the fake fiskaly.
 */
describe('fiscal: discounts on receipts', () => {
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
  type Discount = { on?: 'Soup' | 'Cola'; kind: 'percent' | 'amount'; value: string };

  /** Two soups and a cola (17.60) with these discounts, billed and paid in cash. */
  async function paid(r: R, discounts: Discount[], total: string) {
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
    for (const { on, ...discount } of discounts) {
      const line = order.tickets[0]!.lines.find((l) => l.productName === on);
      await post(r.owner, `/pos/orders/${order.id}/discounts`, {
        ...discount,
        ...(line && { orderLineId: line.id }),
        reason: 'Regular guest',
      }).expect(201);
    }
    const bill = billSchema.parse(
      (await post(r.owner, '/pos/bills', { orderIds: [order.id] }).expect(201)).body,
    );
    return receiptSchema.parse(
      (
        await post(r.owner, '/fiscal/checkout', {
          guestCheckId: bill.checks[0]!.id,
          payments: [{ method: 'cash', amount: total }],
        }).expect(201)
      ).body,
    );
  }

  const shown = (receipt: Receipt) =>
    receipt.items.map((i) => [i.name, i.quantity, i.total, i.discount]);
  /** What a guest gets adding up the printed lines. */
  const sumOf = (receipt: Receipt) =>
    receipt.items.reduce((s, i) => s.plus(i.total).plus(i.discount), new Decimal(0)).toFixed(2);

  it('shows the discount of one item next to its full price', async () => {
    const r = await restaurant();
    const receipt = await paid(r, [{ on: 'Soup', kind: 'percent', value: '50' }], '10.70');
    expect(shown(receipt)).toEqual([
      ['Soup', 2, '13.80', '-6.90'],
      ['Cola', 1, '3.80', '0.00'],
    ]);
    expect(receipt.gross).toBe('10.70');
    expect(sumOf(receipt)).toBe(receipt.gross);
  });

  it('shows a discount on the whole order on the items it was spread over', async () => {
    const r = await restaurant();
    const receipt = await paid(r, [{ kind: 'amount', value: '5.00' }], '12.60');
    expect(shown(receipt)).toEqual([
      ['Soup', 2, '13.80', '-3.92'],
      ['Cola', 1, '3.80', '-1.08'],
    ]);
    expect(sumOf(receipt)).toBe('12.60');
  });

  it('shows an item on the house with its price and the same amount off', async () => {
    const r = await restaurant();
    const receipt = await paid(r, [{ on: 'Cola', kind: 'percent', value: '100' }], '13.80');
    expect(shown(receipt)).toEqual([
      ['Soup', 2, '13.80', '0.00'],
      ['Cola', 1, '3.80', '-3.80'],
    ]);
    expect(sumOf(receipt)).toBe('13.80');
  });

  it('leaves a receipt without a discount as it was', async () => {
    const r = await restaurant();
    const receipt = await paid(r, [], '17.60');
    expect(shown(receipt)).toEqual([
      ['Soup', 2, '13.80', '0.00'],
      ['Cola', 1, '3.80', '0.00'],
    ]);
  });

  it('takes the discount back on the storno, and shows it on the digital receipt', async () => {
    const r = await restaurant();
    const sale = await paid(r, [{ on: 'Soup', kind: 'percent', value: '50' }], '10.70');
    const { token } = receiptLinkSchema.parse(
      (await post(r.owner, `/fiscal/receipts/${sale.id}/link`).expect(201)).body,
    );
    const digital = receiptSchema.parse(
      (
        await request(server)
          .get('/api/v1/public/receipt')
          .auth(token, { type: 'bearer' })
          .expect(200)
      ).body,
    );
    expect(digital.items).toEqual(sale.items);

    const storno = receiptSchema.parse(
      (
        await post(r.owner, `/fiscal/receipts/${sale.id}/cancel`, { reason: 'Wrong table' }).expect(
          201,
        )
      ).body,
    );
    expect(shown(storno)).toEqual([
      ['Soup', -2, '-13.80', '6.90'],
      ['Cola', -1, '-3.80', '0.00'],
    ]);
    expect(storno.gross).toBe('-10.70');
    expect(sumOf(storno)).toBe(storno.gross);
    // The sale itself still reads the same.
    const again = receiptSchema.parse(
      (await get(r.owner, `/fiscal/receipts/${sale.id}`).expect(200)).body,
    );
    expect(again.items).toEqual(sale.items);
  });
});
