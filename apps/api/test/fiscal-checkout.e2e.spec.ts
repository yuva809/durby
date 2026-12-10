import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billSchema,
  diningTableSchema,
  type EventType,
  productCategorySchema,
  productSchema,
  receiptSchema,
  sendTicketResponseSchema,
  type SystemRole,
} from '@durby/shared';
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
import { OutboxEventRunner } from '../src/platform/outbox';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/**
 * docs/modules/fiscal.md (ADR 0090): orders signed when sent, and checkout into a TSE-signed receipt with every
 * §6 KassenSichV field, against the fake fiskaly.
 */
describe('fiscal: orders and checkout', () => {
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

  /** Soup 6.90 at 7 %, cola 3.80 at 19 %, a table, and the location's TSE switched on. */
  async function restaurant({ tse = true } = {}) {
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
    if (tse) {
      await request(server)
        .post('/api/v1/fiscal/units')
        .auth(owner, { type: 'bearer' })
        .send({ locationId: here })
        .expect(200);
    }
    return { org, owner, here, soup, cola, table };
  }
  type R = Awaited<ReturnType<typeof restaurant>>;

  async function deliverTickets(orgId: string) {
    const runner = app.get(OutboxEventRunner);
    const events = await seed.as(orgId, (db) =>
      db.outboxEvent.findMany({
        where: { type: 'pos.kitchen_ticket.created' },
        orderBy: { id: 'asc' },
      }),
    );
    for (const e of events) {
      await runner.run({
        eventId: e.id,
        tenantId: orgId,
        type: e.type as EventType,
        version: e.version,
        payload: e.payload as Record<string, unknown>,
        occurredAt: e.occurredAt.toISOString(),
        handler: 'fiscal.signOrder',
      });
    }
  }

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

  it('signs each order when it is sent, once', async () => {
    const r = await restaurant();
    await billedCheck(r);
    await deliverTickets(r.org.id);
    await deliverTickets(r.org.id);
    const orders = await seed.as(r.org.id, (db) =>
      db.fiscalTransaction.findMany({ where: { kind: 'order' } }),
    );
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ state: 'signed', revision: 2 });
    expect(orders[0]!.payload).toEqual({
      order: {
        line_items: [
          { quantity: '2.000', text: 'Soup', price_per_unit: '6.90' },
          { quantity: '1.000', text: 'Cola', price_per_unit: '3.80' },
        ],
      },
    });
  });

  it('pays a check into a signed receipt with every §6 field, per VAT rate and payment type', async () => {
    const r = await restaurant();
    const checkId = await billedCheck(r);
    const receipt = receiptSchema.parse(
      (
        await post(r.owner, '/fiscal/checkout', {
          guestCheckId: checkId,
          payments: [
            { method: 'cash', amount: '10.00' },
            { method: 'card', amount: '7.60' },
          ],
        }).expect(201)
      ).body,
    );
    expect(receipt).toMatchObject({
      number: expect.stringMatching(/^RE-\d{4}-000001$/) as unknown,
      gross: '17.60',
      tseFailed: false,
    });
    expect(receipt.byTaxRate).toEqual([
      { taxRate: '7.00', gross: '13.80', net: '12.90', tax: '0.90' },
      { taxRate: '19.00', gross: '3.80', net: '3.19', tax: '0.61' },
    ]);
    expect(receipt.tse).toMatchObject({
      transactionNumber: expect.any(Number) as unknown,
      signatureCounter: expect.any(String) as unknown,
    });
    expect(receipt.tse!.tssSerial).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt.tse!.qrCodeData).toContain('Kassenbeleg-V1');
    const tx = await seed.as(r.org.id, (db) =>
      db.fiscalTransaction.findFirstOrThrow({ where: { kind: 'receipt' } }),
    );
    expect(tx.payload).toEqual({
      receipt: {
        receipt_type: 'RECEIPT',
        amounts_per_vat_rate: [
          { vat_rate: 'REDUCED_1', amount: '13.80' },
          { vat_rate: 'NORMAL', amount: '3.80' },
        ],
        amounts_per_payment_type: [
          { payment_type: 'CASH', amount: '10.00', currency_code: 'EUR' },
          { payment_type: 'NON_CASH', amount: '7.60', currency_code: 'EUR' },
        ],
      },
    });
    // Paid once; a signed transaction never changes.
    await post(r.owner, '/fiscal/checkout', {
      guestCheckId: checkId,
      payments: [{ method: 'cash', amount: '17.60' }],
    }).expect(409);
    await expect(
      seed.as(r.org.id, (db) =>
        db.fiscalTransaction.update({ where: { id: tx.id }, data: { attempts: 9 } }),
      ),
    ).rejects.toThrow();
    await expect(seed.as(r.org.id, (db) => db.posReceipt.deleteMany())).rejects.toThrow();
  });

  it('shows a paid check with its receipt in service and in recent checks, until a storno', async () => {
    const r = await restaurant();
    const checkId = await billedCheck(r);
    const get = (path: string) =>
      request(server).get(`/api/v1${path}`).auth(r.owner, { type: 'bearer' }).expect(200);
    const receiptIds = async () => {
      const order = (await get(`/pos/tables/${r.table}/order`)).body as {
        order: { bills: { checks: { id: string; receiptId: string | null }[] }[] };
      };
      const check = (await get(`/pos/checks/${checkId}`)).body as { receiptId: string | null };
      const list = (await get(`/pos/checks?locationId=${r.here}`)).body as {
        data: { id: string; receiptId: string | null }[];
      };
      return [
        order.order.bills[0]!.checks[0]!.receiptId,
        check.receiptId,
        list.data.find((c) => c.id === checkId)!.receiptId,
      ];
    };
    expect(await receiptIds()).toEqual([null, null, null]);
    const receipt = receiptSchema.parse(
      (
        await post(r.owner, '/fiscal/checkout', {
          guestCheckId: checkId,
          payments: [{ method: 'cash', amount: '17.60' }],
        }).expect(201)
      ).body,
    );
    expect(await receiptIds()).toEqual([receipt.id, receipt.id, receipt.id]);
    await post(r.owner, `/fiscal/receipts/${receipt.id}/cancel`, { reason: 'wrong table' }).expect(
      201,
    );
    expect(await receiptIds()).toEqual([null, null, null]);
  });

  it('prints "TSE ausgefallen" while fiskaly is down and signs it once fiskaly answers', async () => {
    const r = await restaurant();
    const checkId = await billedCheck(r);
    fiskaly.down = true;
    const receipt = receiptSchema.parse(
      (
        await post(r.owner, '/fiscal/checkout', {
          guestCheckId: checkId,
          payments: [{ method: 'cash', amount: '17.60' }],
        }).expect(201)
      ).body,
    );
    fiskaly.down = false;
    expect(receipt).toMatchObject({ tseFailed: true, tse: null });
    const retry = await seed.as(r.org.id, (db) =>
      db.outboxEvent.findFirstOrThrow({ where: { type: 'fiscal.transaction.retry' } }),
    );
    expect(retry.availableAt.getTime()).toBeGreaterThan(Date.now());
    await app.get(OutboxEventRunner).run({
      eventId: retry.id,
      tenantId: r.org.id,
      type: 'fiscal.transaction.retry',
      version: retry.version,
      payload: retry.payload as Record<string, unknown>,
      occurredAt: retry.occurredAt.toISOString(),
      handler: 'fiscal.retry',
    });
    const after = receiptSchema.parse(
      (
        await request(server)
          .get(`/api/v1/fiscal/receipts/${receipt.id}`)
          .auth(r.owner, { type: 'bearer' })
          .expect(200)
      ).body,
    );
    expect(after).toMatchObject({ tseFailed: false });
    expect(after.tse).not.toBeNull();
  });

  it('queues a safety retry with every receipt, which does nothing once it is signed', async () => {
    const r = await restaurant();
    const checkId = await billedCheck(r);
    await post(r.owner, '/fiscal/checkout', {
      guestCheckId: checkId,
      payments: [{ method: 'cash', amount: '17.60' }],
    }).expect(201);
    const retry = await seed.as(r.org.id, (db) =>
      db.outboxEvent.findFirstOrThrow({ where: { type: 'fiscal.transaction.retry' } }),
    );
    expect(retry.availableAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
    const before = fiskaly.calls.length;
    await app.get(OutboxEventRunner).run({
      eventId: retry.id,
      tenantId: r.org.id,
      type: 'fiscal.transaction.retry',
      version: retry.version,
      payload: retry.payload as Record<string, unknown>,
      occurredAt: retry.occurredAt.toISOString(),
      handler: 'fiscal.retry',
    });
    expect(fiskaly.calls.length).toBe(before);
  });

  it('bills without a TSE as a plain receipt, any VAT rate, and takes it back with a storno or refund', async () => {
    const r = await restaurant({ tse: false });
    await seed.as(r.org.id, (db) =>
      db.product.update({ where: { id: r.soup }, data: { taxRate: '1' } }),
    );
    const pay = async () =>
      receiptSchema.parse(
        (
          await post(r.owner, '/fiscal/checkout', {
            guestCheckId: checkId,
            payments: [{ method: 'cash', amount: '17.60' }],
          }).expect(201)
        ).body,
      );
    const checkId = await billedCheck(r);
    const before = fiskaly.calls.length;
    const receipt = await pay();
    expect(receipt).toMatchObject({ gross: '17.60', tse: null, tseFailed: false });
    expect(receipt.byTaxRate.map((x) => x.taxRate)).toEqual(['1.00', '19.00']);
    const storno = receiptSchema.parse(
      (
        await post(r.owner, `/fiscal/receipts/${receipt.id}/cancel`, { reason: 'Wrong' }).expect(
          201,
        )
      ).body,
    );
    expect(storno).toMatchObject({ gross: '-17.60', tse: null, tseFailed: false });
    const again = await pay();
    const refund = receiptSchema.parse(
      (
        await post(r.owner, `/fiscal/receipts/${again.id}/refund`, {
          amounts: [{ taxRate: '19', gross: '1.00' }],
          method: 'cash',
          reason: 'Warm',
        }).expect(201)
      ).body,
    );
    expect(refund).toMatchObject({ gross: '-1.00', tse: null, tseFailed: false });
    expect(fiskaly.calls.length).toBe(before);
    expect(await seed.as(r.org.id, (db) => db.fiscalTransaction.count())).toBe(0);
  });

  it('never skips signing once the TSE was on, and refuses a VAT rate it cannot sign', async () => {
    const r = await restaurant();
    const checkId = await billedCheck(r);
    const body = { guestCheckId: checkId, payments: [{ method: 'cash', amount: '17.60' }] };
    const setState = (state: 'retired' | 'ready') =>
      seed.as(r.org.id, (db) =>
        db.fiscalUnit.updateMany({ where: { locationId: r.here }, data: { state } }),
      );
    await setState('retired');
    expect((await post(r.owner, '/fiscal/checkout', body).expect(409)).body).toMatchObject({
      code: 'fiscal.not_ready',
    });
    await setState('ready');
    await post(r.owner, '/fiscal/checkout', body).expect(201);

    const s = await restaurant();
    await seed.as(s.org.id, (db) =>
      db.product.update({ where: { id: s.soup }, data: { taxRate: '1' } }),
    );
    const odd = await billedCheck(s);
    expect(
      (await post(s.owner, '/fiscal/checkout', { ...body, guestCheckId: odd }).expect(422)).body,
    ).toMatchObject({ code: 'fiscal.vat_rate_unsupported', details: { taxRate: '1.00' } });
  });

  it('refuses checkout with wrong amounts, and for waiters elsewhere', async () => {
    const s = await restaurant();
    const other = await billedCheck(s);
    const short = await post(s.owner, '/fiscal/checkout', {
      guestCheckId: other,
      payments: [{ method: 'cash', amount: '17.00' }],
    }).expect(422);
    expect(short.body).toMatchObject({
      code: 'fiscal.payment_mismatch',
      details: { expected: '17.60' },
    });
    const kitchen = await memberToken(s.org, 'kitchen');
    await post(kitchen, '/fiscal/checkout', {
      guestCheckId: other,
      payments: [{ method: 'cash', amount: '17.60' }],
    }).expect(403);
  });
});
