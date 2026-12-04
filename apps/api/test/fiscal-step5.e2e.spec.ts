import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billSchema,
  closingSchema,
  diningTableSchema,
  productCategorySchema,
  productSchema,
  voucherSchema,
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
 * docs/modules/fiscal.md (ADR 0095): multi-purpose vouchers. Selling one is signed without VAT; spending one is a
 * negative not-taxable line on the sale, and the guest pays the rest.
 */
describe('fiscal: multi-purpose vouchers', () => {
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

  async function paid(
    r: R,
    payments = [
      { method: 'cash', amount: '10.00' },
      { method: 'card', amount: '7.60' },
    ],
    extra: Record<string, unknown> = {},
  ) {
    const checkId = await billedCheck(r);
    return receiptSchema.parse(
      (
        await post(r.owner, '/fiscal/checkout', {
          guestCheckId: checkId,
          payments,
          ...extra,
        }).expect(201)
      ).body,
    );
  }

  const payloadOf = (orgId: string, sourceId: string) =>
    seed
      .as(orgId, (db) => db.fiscalTransaction.findFirstOrThrow({ where: { sourceId } }))
      .then((t) => ({ state: t.state, payload: t.payload as Record<string, unknown> }));

  async function sell(r: R, amount = '50.00', extra: Record<string, unknown> = {}) {
    return receiptSchema.parse(
      (
        await post(r.owner, '/fiscal/vouchers', {
          locationId: r.here,
          amount,
          payments: [{ method: 'cash', amount }],
          ...extra,
        }).expect(201)
      ).body,
    );
  }
  const lookUp = async (r: R, code: string) =>
    voucherSchema.parse((await get(r.owner, `/fiscal/vouchers/${code}`).expect(200)).body);

  it('sells a voucher: signed as not taxable, with a code and three years to spend it', async () => {
    const r = await restaurant();
    const receipt = await sell(r);
    expect(receipt).toMatchObject({
      kind: 'voucher_sale',
      gross: '50.00',
      guestCheckNumber: null,
      byTaxRate: [],
      items: [],
      payments: [{ method: 'cash', amount: '50.00' }],
      tseFailed: false,
    });
    const code = receipt.voucherSale!.code;
    expect(code).toMatch(/^GS-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(
      receipt.voucherSale!.expiresAt.startsWith(`${new Date().getUTCFullYear() + 4}-01-01`),
    ).toBe(true);
    expect((await payloadOf(r.org.id, receipt.id)).payload).toEqual({
      receipt: {
        receipt_type: 'RECEIPT',
        amounts_per_vat_rate: [{ vat_rate: 'NULL', amount: '50.00' }],
        amounts_per_payment_type: [{ payment_type: 'CASH', amount: '50.00', currency_code: 'EUR' }],
      },
    });
    expect(await lookUp(r, code)).toMatchObject({
      code,
      amount: '50.00',
      balance: '50.00',
      usable: true,
    });
    // Codes are typed in by hand: lower case and no dashes find it too.
    expect(await lookUp(r, code.toLowerCase().replace(/-/g, ''))).toMatchObject({ code });
    const missing = await get(r.owner, '/fiscal/vouchers/GS-AAAA-AAAA').expect(404);
    expect(missing.body).toMatchObject({ code: 'fiscal.voucher_not_found' });
    // Another restaurant cannot see it.
    const other = await restaurant();
    await get(other.owner, `/fiscal/vouchers/${code}`).expect(404);
    await post(r.owner, '/fiscal/vouchers', {
      locationId: r.here,
      amount: '0',
      payments: [{ method: 'cash', amount: '0' }],
    }).expect(400);
  });

  it('pays part of a check with a voucher: a negative not-taxable line, the rest in cash', async () => {
    const r = await restaurant();
    const code = (await sell(r)).voucherSale!.code;
    const sale = await paid(r, [{ method: 'cash', amount: '7.60' }], {
      vouchers: [{ code, amount: '10.00' }],
    });
    expect(sale).toMatchObject({ gross: '17.60', payments: [{ method: 'cash', amount: '7.60' }] });
    expect(sale.vouchers).toEqual([{ code, amount: '10.00', balanceAfter: '40.00' }]);
    expect((await payloadOf(r.org.id, sale.id)).payload).toEqual({
      receipt: {
        receipt_type: 'RECEIPT',
        amounts_per_vat_rate: [
          { vat_rate: 'REDUCED_1', amount: '13.80' },
          { vat_rate: 'NORMAL', amount: '3.80' },
          { vat_rate: 'NULL', amount: '-10.00' },
        ],
        amounts_per_payment_type: [{ payment_type: 'CASH', amount: '7.60', currency_code: 'EUR' }],
      },
    });
    expect((await lookUp(r, code)).balance).toBe('40.00');

    const check2 = await billedCheck(r);
    const small = (await sell(r, '10.00')).voucherSale!.code;
    const insufficient = await post(r.owner, '/fiscal/checkout', {
      guestCheckId: check2,
      payments: [],
      vouchers: [{ code: small, amount: '17.60' }],
    }).expect(422);
    expect(insufficient.body).toMatchObject({ code: 'fiscal.voucher_insufficient' });
    const unknown = await post(r.owner, '/fiscal/checkout', {
      guestCheckId: check2,
      payments: [{ method: 'cash', amount: '7.60' }],
      vouchers: [{ code: 'GS-AAAA-AAAA', amount: '10.00' }],
    }).expect(404);
    expect(unknown.body).toMatchObject({ code: 'fiscal.voucher_not_found' });
    await post(r.owner, '/fiscal/checkout', {
      guestCheckId: check2,
      payments: [{ method: 'cash', amount: '10.00' }],
      vouchers: [{ code, amount: '4.80' }],
    }).expect(422); // 10.00 + 4.80 is not 17.60
  });

  it('never spends more than the balance, even at the same moment', async () => {
    const r = await restaurant();
    const code = (await sell(r, '20.00')).voucherSale!.code;
    const [a, b] = [await billedCheck(r), await billedCheck(r)];
    const pay = (check: string) =>
      post(r.owner, '/fiscal/checkout', {
        guestCheckId: check,
        payments: [{ method: 'cash', amount: '2.60' }],
        vouchers: [{ code, amount: '15.00' }],
      });
    const results = await Promise.all([pay(a), pay(b)]);
    expect(results.map((x) => x.status).sort()).toEqual([201, 422]);
    expect((await lookUp(r, code)).balance).toBe('5.00');
  });

  it('refuses an expired voucher', async () => {
    const r = await restaurant();
    const sold = await sell(r, '20.00');
    const code = sold.voucherSale!.code;
    // Past its end the only way the append-only tables allow: an expired voucher written directly, on a receipt of
    // its own.
    const expired = 'GS-EXPD-2222';
    const other = await paid(r);
    await seed.as(r.org.id, async (db) => {
      const v = await db.posVoucher.create({
        data: {
          tenantId: r.org.id,
          code: expired,
          amount: '20.00',
          soldReceiptId: other.id,
          locationId: r.here,
          expiresAt: new Date(Date.now() - 1000),
          createdByUserId: uuidv7(),
        },
      });
      await db.posVoucherEntry.create({
        data: { tenantId: r.org.id, voucherId: v.id, receiptId: other.id, amount: '20.00' },
      });
    });
    expect(await lookUp(r, expired)).toMatchObject({ usable: false, balance: '20.00' });
    const res = await post(r.owner, '/fiscal/checkout', {
      guestCheckId: await billedCheck(r),
      payments: [{ method: 'cash', amount: '7.60' }],
      vouchers: [{ code: expired, amount: '10.00' }],
    }).expect(422);
    expect(res.body).toMatchObject({ code: 'fiscal.voucher_expired' });
    expect((await lookUp(r, code)).usable).toBe(true);
  });

  it('gives the voucher back on a storno; a sold voucher can be cancelled only while unspent', async () => {
    const r = await restaurant();
    const voucherSale = await sell(r);
    const code = voucherSale.voucherSale!.code;
    const sale = await paid(r, [{ method: 'card', amount: '7.60' }], {
      vouchers: [{ code, amount: '10.00' }],
    });
    const used = await post(r.owner, `/fiscal/receipts/${voucherSale.id}/cancel`, {
      reason: 'Wrong amount',
    }).expect(409);
    expect(used.body).toMatchObject({ code: 'fiscal.voucher_used' });

    const storno = receiptSchema.parse(
      (await post(r.owner, `/fiscal/receipts/${sale.id}/cancel`, { reason: 'Left' }).expect(201))
        .body,
    );
    expect(storno.payments).toEqual([{ method: 'card', amount: '-7.60' }]);
    expect(storno.vouchers).toEqual([{ code, amount: '-10.00', balanceAfter: '50.00' }]);
    expect((await payloadOf(r.org.id, storno.id)).payload).toMatchObject({
      receipt: {
        receipt_type: 'CANCELLATION',
        amounts_per_vat_rate: [
          { vat_rate: 'REDUCED_1', amount: '-13.80' },
          { vat_rate: 'NORMAL', amount: '-3.80' },
          { vat_rate: 'NULL', amount: '10.00' },
        ],
      },
    });
    expect((await lookUp(r, code)).balance).toBe('50.00');

    const stornoOfSale = receiptSchema.parse(
      (
        await post(r.owner, `/fiscal/receipts/${voucherSale.id}/cancel`, {
          reason: 'Wrong amount',
        }).expect(201)
      ).body,
    );
    expect(stornoOfSale).toMatchObject({
      kind: 'cancellation',
      gross: '-50.00',
      guestCheckNumber: null,
      payments: [{ method: 'cash', amount: '-50.00' }],
    });
    expect((await payloadOf(r.org.id, stornoOfSale.id)).payload).toMatchObject({
      receipt: {
        receipt_type: 'CANCELLATION',
        amounts_per_vat_rate: [{ vat_rate: 'NULL', amount: '-50.00' }],
      },
    });
    expect(await lookUp(r, code)).toMatchObject({ balance: '0.00', usable: false });
    // A voucher sale is no sale to refund.
    const v2 = await sell(r, '10.00');
    await post(r.owner, `/fiscal/receipts/${v2.id}/refund`, {
      amounts: [{ taxRate: '19', gross: '1.00' }],
      method: 'cash',
      reason: 'No',
    }).expect(409);
  });

  it('refunds no more money than the guest paid in money', async () => {
    const r = await restaurant();
    const code = (await sell(r)).voucherSale!.code;
    const sale = await paid(r, [{ method: 'cash', amount: '2.60' }], {
      vouchers: [{ code, amount: '15.00' }],
    });
    const res = await post(r.owner, `/fiscal/receipts/${sale.id}/refund`, {
      amounts: [{ taxRate: '7', gross: '6.90' }],
      method: 'cash',
      reason: 'Cold',
    }).expect(422);
    expect(res.body).toMatchObject({ code: 'fiscal.refund_too_large' });
  });

  it('keeps vouchers out of revenue on the Z-Bon and in DSFinV-K', async () => {
    const r = await restaurant();
    const voucher = await sell(r);
    const code = voucher.voucherSale!.code;
    const sale = await paid(r, [{ method: 'cash', amount: '7.60' }], {
      vouchers: [{ code, amount: '10.00' }],
    });
    const closing = closingSchema.parse(
      (await post(r.owner, '/fiscal/closings', { locationId: r.here }).expect(201)).body,
    );
    expect(closing.totals).toMatchObject({
      gross: '17.60',
      vouchersSold: '50.00',
      vouchersRedeemed: '10.00',
      voucherSaleCount: 1,
      receiptCount: 1,
      cash: '57.60',
    });
    const uploaded = fiskaly.closings.get(closing.id)!;
    const cases = uploaded.cash_statement.business_cases.map((b) => b.type);
    expect(cases).toEqual(
      expect.arrayContaining(['Umsatz', 'MehrzweckgutscheinKauf', 'MehrzweckgutscheinEinloesung']),
    );
    const soldTx = uploaded.transactions.find(
      (t) => t.head.transaction_export_id === voucher.number,
    )!;
    expect(soldTx.head.type).toBe('Beleg');
    expect(soldTx.data.lines.map((l) => l.business_case.type)).toEqual(['MehrzweckgutscheinKauf']);
    expect(soldTx.data.full_amount_incl_vat).toBe(50);
    const saleTx = uploaded.transactions.find((t) => t.head.transaction_export_id === sale.number)!;
    expect(saleTx.data.lines.map((l) => l.business_case.type)).toEqual([
      'Umsatz',
      'Umsatz',
      'MehrzweckgutscheinEinloesung',
    ]);
    expect(saleTx.data.full_amount_incl_vat).toBe(7.6);
    expect(uploaded.cash_statement.payment.full_amount).toBe(57.6);
  });

  it('keeps vouchers and their entries append-only and per organization', async () => {
    const r = await restaurant();
    const code = (await sell(r)).voucherSale!.code;
    await expect(
      seed.as(r.org.id, (db) => db.posVoucher.updateMany({ data: { amount: '999.00' } })),
    ).rejects.toThrow();
    await expect(seed.as(r.org.id, (db) => db.posVoucherEntry.deleteMany({}))).rejects.toThrow();
    const other = await seed.org();
    expect(await seed.as(other.id, (db) => db.posVoucher.count({ where: { code } }))).toBe(0);
  });
});
