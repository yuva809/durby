import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billSchema,
  closingSchema,
  diningTableSchema,
  type EventType,
  fiscalUnitListResponseSchema,
  productCategorySchema,
  productSchema,
  emailReceiptResponseSchema,
  receiptLinkSchema,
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
import { hashToken } from '../src/platform/auth';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { InMemoryMailer, MAILER } from '../src/platform/mail';
import { OutboxEventRunner } from '../src/platform/outbox';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/**
 * docs/modules/fiscal.md (ADR 0093): partial refunds, tips, signed voids, digital receipt links and the ELSTER data,
 * against the fake fiskaly.
 */
describe('fiscal: refunds, tips, voids, receipt links', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;
  const fiskaly = new FakeFiskaly();
  const mailer = new InMemoryMailer();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FISKALY)
      .useValue(fiskaly)
      .overrideProvider(FISCAL_SECRETS)
      .useValue(new SecretBox('d'.repeat(64)))
      .overrideProvider(MAILER)
      .useValue(mailer)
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

  it('takes a tip on top: payments add up to total plus tip, signed as not taxable', async () => {
    const r = await restaurant();
    const checkId = await billedCheck(r);
    await post(r.owner, '/fiscal/checkout', {
      guestCheckId: checkId,
      payments: [{ method: 'cash', amount: '20.00' }],
    }).expect(422);
    const receipt = receiptSchema.parse(
      (
        await post(r.owner, '/fiscal/checkout', {
          guestCheckId: checkId,
          payments: [{ method: 'cash', amount: '20.00' }],
          tip: '2.40',
        }).expect(201)
      ).body,
    );
    expect(receipt).toMatchObject({ gross: '17.60', tip: '2.40', tseFailed: false });
    expect((await payloadOf(r.org.id, receipt.id)).payload).toEqual({
      receipt: {
        receipt_type: 'RECEIPT',
        amounts_per_vat_rate: [
          { vat_rate: 'REDUCED_1', amount: '13.80' },
          { vat_rate: 'NORMAL', amount: '3.80' },
          { vat_rate: 'NULL', amount: '2.40' },
        ],
        amounts_per_payment_type: [{ payment_type: 'CASH', amount: '20.00', currency_code: 'EUR' }],
      },
    });

    // The storno takes the tip back too.
    const storno = receiptSchema.parse(
      (
        await post(r.owner, `/fiscal/receipts/${receipt.id}/cancel`, { reason: 'Wrong' }).expect(
          201,
        )
      ).body,
    );
    expect(storno).toMatchObject({ gross: '-17.60', tip: '-2.40' });
    expect(storno.payments).toEqual([{ method: 'cash', amount: '-20.00' }]);
  });

  it('prints the change from the cash given, books only what is due (ADR 0106)', async () => {
    const r = await restaurant();
    const checkId = await billedCheck(r);
    const cash = (payments: object[], cashGiven: string) =>
      post(r.owner, '/fiscal/checkout', { guestCheckId: checkId, payments, cashGiven });
    // Less than the cash part, or no cash at all: refused, nothing booked.
    for (const [payments, given] of [
      [[{ method: 'cash', amount: '17.60' }], '17.59'],
      [[{ method: 'card', amount: '17.60' }], '20.00'],
    ] as const)
      expect((await cash([...payments], given).expect(422)).body).toMatchObject({
        code: 'fiscal.cash_given_too_low',
      });
    await post(r.owner, '/fiscal/checkout', {
      guestCheckId: checkId,
      payments: [{ method: 'cash', amount: '17.60' }],
      cashGiven: '0',
    }).expect(400);

    // Card and cash: the change comes from the cash part only.
    const receipt = receiptSchema.parse(
      (
        await cash(
          [
            { method: 'card', amount: '7.60' },
            { method: 'cash', amount: '10.00' },
          ],
          '50.00',
        ).expect(201)
      ).body,
    );
    expect(receipt).toMatchObject({ gross: '17.60', cashGiven: '50.00', change: '40.00' });
    // Signed with the cash due, not the cash given.
    const { payload } = await payloadOf(r.org.id, receipt.id);
    expect(JSON.stringify(payload)).toContain('"amount":"10.00","payment_type":"CASH"');
    expect(JSON.stringify(payload)).not.toContain('50.00');
    const again = receiptSchema.parse(
      (await get(r.owner, `/fiscal/receipts/${receipt.id}`).expect(200)).body,
    );
    expect(again).toMatchObject({ cashGiven: '50.00', change: '40.00' });

    // A storno shows no change.
    const storno = receiptSchema.parse(
      (
        await post(r.owner, `/fiscal/receipts/${receipt.id}/cancel`, { reason: 'Wrong' }).expect(
          201,
        )
      ).body,
    );
    expect(storno).toMatchObject({ cashGiven: null, change: null });
    // Without a cash given, as before.
    expect(await paid(r)).toMatchObject({ cashGiven: null, change: null });
  });

  it('refunds part of a sale, never more than is left; a storno then takes back only the rest', async () => {
    const r = await restaurant();
    const sale = await paid(r);
    const refund = receiptSchema.parse(
      (
        await post(r.owner, `/fiscal/receipts/${sale.id}/refund`, {
          amounts: [{ taxRate: '7', gross: '6.90' }],
          method: 'cash',
          reason: 'Soup was cold',
        }).expect(201)
      ).body,
    );
    expect(refund).toMatchObject({
      kind: 'refund',
      refunds: sale.number,
      reason: 'Soup was cold',
      gross: '-6.90',
      items: [],
      tseFailed: false,
    });
    expect(refund.payments).toEqual([{ method: 'cash', amount: '-6.90' }]);
    expect((await payloadOf(r.org.id, refund.id)).payload).toEqual({
      receipt: {
        receipt_type: 'CANCELLATION',
        amounts_per_vat_rate: [{ vat_rate: 'REDUCED_1', amount: '-6.90' }],
        amounts_per_payment_type: [{ payment_type: 'CASH', amount: '-6.90', currency_code: 'EUR' }],
      },
    });
    const tooMuch = await post(r.owner, `/fiscal/receipts/${sale.id}/refund`, {
      amounts: [{ taxRate: '7', gross: '7.00' }],
      method: 'cash',
      reason: 'Again',
    }).expect(422);
    expect(tooMuch.body).toMatchObject({ code: 'fiscal.refund_too_large' });
    await post(r.owner, `/fiscal/receipts/${sale.id}/refund`, {
      amounts: [{ taxRate: '0', gross: '1.00' }],
      method: 'cash',
      reason: 'No such rate',
    }).expect(422);
    await post(r.owner, `/fiscal/receipts/${refund.id}/refund`, {
      amounts: [{ taxRate: '7', gross: '1.00' }],
      method: 'cash',
      reason: 'A refund of a refund',
    }).expect(409);
    await post(r.owner, `/fiscal/receipts/${refund.id}/cancel`, { reason: 'No' }).expect(409);

    const listed = receiptListResponseSchema.parse(
      (await get(r.owner, `/fiscal/receipts?locationId=${r.here}`).expect(200)).body,
    ).data;
    expect(listed.find((x) => x.id === sale.id)).toMatchObject({ refunded: '6.90' });
    expect(
      receiptSchema.parse((await get(r.owner, `/fiscal/receipts/${sale.id}`).expect(200)).body)
        .refundedBy,
    ).toEqual([refund.number]);

    const storno = receiptSchema.parse(
      (await post(r.owner, `/fiscal/receipts/${sale.id}/cancel`, { reason: 'Left' }).expect(201))
        .body,
    );
    expect(storno.gross).toBe('-10.70');
    expect(storno.payments).toEqual([
      { method: 'cash', amount: '-3.10' },
      { method: 'card', amount: '-7.60' },
    ]);
    await post(r.owner, `/fiscal/receipts/${sale.id}/refund`, {
      amounts: [{ taxRate: '19', gross: '1.00' }],
      method: 'cash',
      reason: 'After storno',
    }).expect(409);

    const cashier = await memberToken(r.org, 'cashier');
    const other = await paid(r);
    await post(cashier, `/fiscal/receipts/${other.id}/refund`, {
      amounts: [{ taxRate: '19', gross: '1.00' }],
      method: 'cash',
      reason: 'Not allowed',
    }).expect(403);
    // Waiters may, with a reason (ADR 0110).
    const waiter = await memberToken(r.org, 'waiter');
    const body = { amounts: [{ taxRate: '19', gross: '1.00' }], method: 'cash' };
    await post(waiter, `/fiscal/receipts/${other.id}/refund`, { ...body, reason: ' ' }).expect(400);
    await post(waiter, `/fiscal/receipts/${other.id}/refund`, { ...body, reason: 'Cold' }).expect(
      201,
    );
    const training = await paid(r, undefined, { training: true });
    const refused = await post(r.owner, `/fiscal/receipts/${training.id}/refund`, {
      amounts: [{ taxRate: '19', gross: '1.00' }],
      method: 'cash',
      reason: 'Training',
    }).expect(409);
    expect(refused.body).toMatchObject({ code: 'fiscal.cannot_refund' });
  });

  it('sums refunds and tips apart on the Z-Bon and in DSFinV-K', async () => {
    const r = await restaurant();
    const sale = await paid(r, [{ method: 'cash', amount: '20.00' }], { tip: '2.40' });
    await post(r.owner, `/fiscal/receipts/${sale.id}/refund`, {
      amounts: [{ taxRate: '7', gross: '6.90' }],
      method: 'cash',
      reason: 'Cold',
    }).expect(201);
    const closing = closingSchema.parse(
      (await post(r.owner, '/fiscal/closings', { locationId: r.here }).expect(201)).body,
    );
    expect(closing.totals).toMatchObject({
      gross: '10.70',
      tips: '2.40',
      refundGross: '-6.90',
      refundCount: 1,
      receiptCount: 1,
      cash: '13.10',
    });
    const uploaded = fiskaly.closings.get(closing.id)!;
    const types = uploaded.cash_statement.business_cases.map((b) => b.type);
    expect(types).toContain('TrinkgeldAN');
    const saleTx = uploaded.transactions.find((t) => t.head.transaction_export_id === sale.number)!;
    expect(saleTx.data.full_amount_incl_vat).toBe(20);
    expect(saleTx.data.lines.map((l) => l.business_case.type)).toEqual([
      'Umsatz',
      'Umsatz',
      'TrinkgeldAN',
    ]);
    expect(uploaded.cash_statement.payment.full_amount).toBe(13.1);
  });

  it('signs a void ticket with negative quantities', async () => {
    const r = await restaurant();
    const order = sendTicketResponseSchema.parse(
      (
        await post(r.owner, `/pos/tables/${r.table}/tickets`, {
          lines: [{ productId: r.soup, quantity: 2 }],
        }).expect(201)
      ).body,
    ).order;
    const lineId = order.tickets[0]!.lines[0]!.id;
    await post(r.owner, `/pos/orders/${order.id}/voids`, {
      reason: 'Wrong item',
      lines: [{ lineId, quantity: 1 }],
    }).expect(201);
    const runner = app.get(OutboxEventRunner);
    const events = await seed.as(r.org.id, (db) =>
      db.outboxEvent.findMany({
        where: { type: 'pos.kitchen_ticket.created' },
        orderBy: { id: 'asc' },
      }),
    );
    expect(events).toHaveLength(2);
    for (const e of events)
      await runner.run({
        eventId: e.id,
        tenantId: r.org.id,
        type: e.type as EventType,
        version: e.version,
        payload: e.payload as Record<string, unknown>,
        occurredAt: e.occurredAt.toISOString(),
        handler: 'fiscal.signOrder',
      });
    const [sent, voided] = await Promise.all(
      events.map((e) => payloadOf(r.org.id, (e.payload as { ticketId: string }).ticketId)),
    );
    const qty = (p: Record<string, unknown>) =>
      (p as { order: { line_items: { quantity: string }[] } }).order.line_items.map(
        (l) => l.quantity,
      );
    expect(qty(sent!.payload)).toEqual(['2.000']);
    expect(qty(voided!.payload)).toEqual(['-1.000']);
    expect(voided!.state).toBe('signed');
  });

  it('opens a digital receipt by its link without logging in, until it expires', async () => {
    const r = await restaurant();
    const sale = await paid(r);
    const link = receiptLinkSchema.parse(
      (await post(r.owner, `/fiscal/receipts/${sale.id}/link`).expect(201)).body,
    );
    expect(link.token.startsWith(`${r.org.id}.`)).toBe(true);
    const viewed = receiptSchema.parse(
      (
        await request(server)
          .get('/api/v1/public/receipt')
          .auth(link.token, { type: 'bearer' })
          .expect(200)
      ).body,
    );
    expect(viewed).toMatchObject({ id: sale.id, number: sale.number, gross: '17.60' });
    const missing = await request(server)
      .get('/api/v1/public/receipt')
      .auth(`${r.org.id}.${'x'.repeat(43)}`, { type: 'bearer' })
      .expect(404);
    expect(missing.body).toMatchObject({ code: 'fiscal.receipt_link_not_found' });
    await request(server).get('/api/v1/public/receipt').expect(404);

    const secret = 'y'.repeat(43);
    await seed.as(r.org.id, (db) =>
      db.posReceiptLink.create({
        data: {
          tenantId: r.org.id,
          receiptId: sale.id,
          tokenHash: hashToken(secret),
          expiresAt: new Date(Date.now() - 1000),
          createdByUserId: uuidv7(),
        },
      }),
    );
    await request(server)
      .get('/api/v1/public/receipt')
      .auth(`${r.org.id}.${secret}`, { type: 'bearer' })
      .expect(404);
    // Another organization's id with this token finds nothing (RLS).
    const other = await seed.org();
    await request(server)
      .get('/api/v1/public/receipt')
      .auth(`${other.id}.${link.token.split('.')[1]}`, { type: 'bearer' })
      .expect(404);
  });

  it('emails the receipt link to the guest without keeping the address', async () => {
    const r = await restaurant();
    const sale = await paid(r);
    const address = `guest-${uuidv7()}@example.com`;
    const sent = emailReceiptResponseSchema.parse(
      (
        await post(r.owner, `/fiscal/receipts/${sale.id}/email`, {
          email: address,
          locale: 'de',
        }).expect(201)
      ).body,
    );
    expect(sent.outcome).toBe('sent');
    const [mail] = mailer.to(address);
    expect(mail!.subject).toContain(sale.number);
    expect(mail!.text).toContain('17,60');
    const token = /\/r#([^\s]+)/.exec(mail!.text)?.[1];
    expect(token).toBeTruthy();
    const viewed = await request(server)
      .get('/api/v1/public/receipt')
      .auth(decodeURIComponent(token!), { type: 'bearer' })
      .expect(200);
    expect(viewed.body).toMatchObject({ id: sale.id });

    // The address is nowhere in the audit trail.
    const audit = await seed.as(r.org.id, (db) =>
      db.auditLog.findMany({ where: { entityId: sale.id, action: 'pos.receipt.emailed' } }),
    );
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(address);

    await post(r.owner, `/fiscal/receipts/${sale.id}/email`, { email: 'not-an-address' }).expect(
      400,
    );
    const host = await memberToken(r.org, 'host');
    await post(host, `/fiscal/receipts/${sale.id}/email`, { email: address }).expect(403);
    const other = await restaurant();
    await post(other.owner, `/fiscal/receipts/${sale.id}/email`, { email: address }).expect(404);

    mailer.failWith = new Error('refused');
    const failed = await post(r.owner, `/fiscal/receipts/${sale.id}/email`, {
      email: address,
    }).expect(201);
    expect(failed.body).toMatchObject({ outcome: 'failed' });
    mailer.failWith = null;
  });

  it('lists the ELSTER data of each till: location, address, TSE and till serials', async () => {
    const r = await restaurant();
    const units = fiscalUnitListResponseSchema.parse(
      (await get(r.owner, '/fiscal/units').expect(200)).body,
    ).data;
    expect(units[0]).toMatchObject({
      locationId: r.here,
      state: 'ready',
      address: 'Hauptstraße 1, 10115 Berlin',
    });
    expect(units[0]!.locationName).toBeTruthy();
    expect(units[0]!.tssSerial).toBeTruthy();
  });
});
