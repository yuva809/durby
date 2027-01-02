import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billSchema,
  diningTableSchema,
  productCategorySchema,
  productSchema,
  cashMovementSchema,
  fiscalTransactionIssueListResponseSchema,
  receiptListResponseSchema,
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
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/**
 * docs/modules/fiscal.md (ADR 0091): storno, cash in/out, training receipts and the outage view, against the fake
 * fiskaly.
 */
describe('fiscal: storno, cash in/out, training, outages', () => {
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

  const get = (token: string, path: string) =>
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });

  async function paid(r: R, extra: Record<string, unknown> = {}) {
    const checkId = await billedCheck(r);
    const receipt = receiptSchema.parse(
      (
        await post(r.owner, '/fiscal/checkout', {
          guestCheckId: checkId,
          payments: [
            { method: 'cash', amount: '10.00' },
            { method: 'card', amount: '7.60' },
          ],
          ...extra,
        }).expect(201)
      ).body,
    );
    return { checkId, receipt };
  }

  it('cancels a receipt with a signed storno of negated amounts, once; the check can be paid again', async () => {
    const r = await restaurant();
    const { checkId, receipt } = await paid(r);
    const storno = receiptSchema.parse(
      (
        await post(r.owner, `/fiscal/receipts/${receipt.id}/cancel`, {
          reason: 'Wrong table',
        }).expect(201)
      ).body,
    );
    expect(storno).toMatchObject({
      kind: 'cancellation',
      cancels: receipt.number,
      reason: 'Wrong table',
      gross: '-17.60',
      tseFailed: false,
    });
    expect(storno.payments).toEqual([
      { method: 'cash', amount: '-10.00' },
      { method: 'card', amount: '-7.60' },
    ]);
    expect(storno.byTaxRate[0]).toMatchObject({ taxRate: '7.00', gross: '-13.80', tax: '-0.90' });
    const tx = await seed.as(r.org.id, (db) =>
      db.fiscalTransaction.findFirstOrThrow({ where: { sourceId: storno.id } }),
    );
    expect(tx).toMatchObject({ kind: 'receipt', state: 'signed' });
    expect(tx.payload).toEqual({
      receipt: {
        receipt_type: 'CANCELLATION',
        amounts_per_vat_rate: [
          { vat_rate: 'REDUCED_1', amount: '-13.80' },
          { vat_rate: 'NORMAL', amount: '-3.80' },
        ],
        amounts_per_payment_type: [
          { payment_type: 'CASH', amount: '-10.00', currency_code: 'EUR' },
          { payment_type: 'NON_CASH', amount: '-7.60', currency_code: 'EUR' },
        ],
      },
    });
    const original = receiptSchema.parse(
      (await get(r.owner, `/fiscal/receipts/${receipt.id}`).expect(200)).body,
    );
    expect(original.cancelledBy).toBe(storno.number);

    // Once only; a storno itself is not cancelled.
    expect(
      (
        (await post(r.owner, `/fiscal/receipts/${receipt.id}/cancel`, { reason: 'x' }).expect(409))
          .body as { code: string }
      ).code,
    ).toBe('fiscal.receipt_cancelled');
    expect(
      (
        (await post(r.owner, `/fiscal/receipts/${storno.id}/cancel`, { reason: 'x' }).expect(409))
          .body as { code: string }
      ).code,
    ).toBe('fiscal.cannot_cancel');

    // The check is open again.
    await post(r.owner, '/fiscal/checkout', {
      guestCheckId: checkId,
      payments: [{ method: 'cash', amount: '17.60' }],
    }).expect(201);

    const list = receiptListResponseSchema.parse(
      (await get(r.owner, `/fiscal/receipts?locationId=${r.here}`).expect(200)).body,
    ).data;
    expect(list.map((x) => x.kind)).toEqual(['sale', 'cancellation', 'sale']);
    expect(list[2]!.cancelledBy).toBe(storno.number);
  });

  it('lets only who may refund paid receipts make a storno (ADR 0110)', async () => {
    const r = await restaurant();
    const { receipt } = await paid(r);
    const kitchen = await memberToken(r.org, 'kitchen');
    await post(kitchen, `/fiscal/receipts/${receipt.id}/cancel`, { reason: 'x' }).expect(403);
    await post(r.owner, `/fiscal/receipts/${receipt.id}/cancel`, { reason: ' ' }).expect(400);
  });

  it('signs cash in and out as a TRANSFER', async () => {
    const r = await restaurant();
    const moved = cashMovementSchema.parse(
      (
        await post(r.owner, '/fiscal/cash-movements', {
          locationId: r.here,
          direction: 'out',
          amount: '50.00',
          reason: 'Bank deposit',
        }).expect(201)
      ).body,
    );
    expect(moved).toMatchObject({ direction: 'out', amount: '50.00', tseFailed: false });
    expect(moved.transactionNumber).toEqual(expect.any(Number));
    const tx = await seed.as(r.org.id, (db) =>
      db.fiscalTransaction.findFirstOrThrow({ where: { kind: 'cash_movement' } }),
    );
    expect(tx.payload).toEqual({
      receipt: {
        receipt_type: 'TRANSFER',
        amounts_per_vat_rate: [{ vat_rate: 'NULL', amount: '-50.00' }],
        amounts_per_payment_type: [
          { payment_type: 'CASH', amount: '-50.00', currency_code: 'EUR' },
        ],
      },
    });
    await expect(seed.as(r.org.id, (db) => db.posCashMovement.deleteMany())).rejects.toThrow();
  });

  it('signs a training checkout as TRAINING and marks the receipt', async () => {
    const r = await restaurant();
    const { receipt } = await paid(r, { training: true });
    expect(receipt.training).toBe(true);
    const tx = await seed.as(r.org.id, (db) =>
      db.fiscalTransaction.findFirstOrThrow({ where: { sourceId: receipt.id } }),
    );
    expect((tx.payload as { receipt: { receipt_type: string } }).receipt.receipt_type).toBe(
      'TRAINING',
    );
  });

  it('lists transactions fiskaly has not signed and signs one on "retry now"', async () => {
    const r = await restaurant();
    fiskaly.down = true;
    await paid(r);
    fiskaly.down = false;
    const issues = fiscalTransactionIssueListResponseSchema.parse(
      (await get(r.owner, '/fiscal/transactions').expect(200)).body,
    ).data;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'receipt', state: 'pending', locationId: r.here });
    await request(server)
      .post(`/api/v1/fiscal/transactions/${issues[0]!.id}/retry`)
      .auth(r.owner, { type: 'bearer' })
      .expect(200);
    expect(
      fiscalTransactionIssueListResponseSchema.parse(
        (await get(r.owner, '/fiscal/transactions').expect(200)).body,
      ).data,
    ).toEqual([]);
    const waiter = await memberToken(r.org, 'kitchen');
    await get(waiter, '/fiscal/transactions').expect(403);
  });
});
