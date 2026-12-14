import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billingCustomerSchema,
  type Invoice,
  invoiceListResponseSchema,
  invoiceSchema,
  type SystemRole,
} from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { Clock } from '../src/platform/auth/clock';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { FakeClock } from './support/fake-clock';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/** docs/modules/billing.md → Payments (ADR 0105). */

const INVOICES = '/billing/invoices';
const DAY = 24 * 60 * 60 * 1000;
const PROFILE = {
  legalName: 'Bistro Möhre GmbH',
  street: 'Ring 2',
  postalCode: '50667',
  city: 'Köln',
  taxNumber: '214/5678/0001',
  iban: 'DE89370400440532013000',
};
const CUSTOMER = {
  name: 'Acme GmbH',
  street: 'Hauptstr. 1',
  postalCode: '80331',
  city: 'München',
  email: 'rechnung@acme.test',
};
/** 100.00 net at 19 %: 119.00 gross. */
const LINES = [
  { description: 'Getränke', quantity: '1', unit: 'flat', unitPrice: '100', taxRate: '19.00' },
];

describe('invoice payments (ADR 0105)', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;
  let org: SeededOrg;
  let owner: string;
  let customerId: string;
  const clock = new FakeClock(new Date());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(Clock)
      .useValue(clock)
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

  beforeEach(async () => {
    clock.set(new Date());
    org = await newOrg('full');
    owner = await as(org, 'owner');
    await send('patch', owner, '/organization/business-profile', PROFILE).expect(200);
    const res = await send('post', owner, '/billing/customers', CUSTOMER).expect(201);
    customerId = billingCustomerSchema.parse(res.body).id;
  });

  async function newOrg(plan: 'inventory' | 'full') {
    const o = await seed.org();
    await entitlements.setPlan(o.id, plan, 'cli.entitlements');
    return o;
  }

  async function as(o: SeededOrg, role: SystemRole) {
    const userId = await seed.user();
    await seed.member(o.id, userId, o.roles[role]);
    return seed.token(userId, o.id);
  }

  const get = (token: string, path: string) =>
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });
  const send = (
    method: 'post' | 'patch',
    token: string,
    path: string,
    body: object = {},
    key = uuidv7(),
  ) =>
    withIdempotencyKey(
      request(server)[method](`/api/v1${path}`).auth(token, { type: 'bearer' }),
      key,
    ).send(body);

  const draft = async (): Promise<Invoice> =>
    invoiceSchema.parse(
      (
        await send('post', owner, INVOICES, {
          customerId,
          language: 'de',
          serviceFrom: '2026-12-01',
          serviceTo: null,
          note: null,
          lines: LINES,
        }).expect(201)
      ).body,
    );
  const issued = async (): Promise<Invoice> =>
    invoiceSchema.parse(
      (await send('post', owner, `${INVOICES}/${(await draft()).id}/issue`).expect(200)).body,
    );
  const pay = (id: string, amount: string, token = owner, key?: string) =>
    send(
      'post',
      token,
      `${INVOICES}/${id}/payments`,
      { amount, paidOn: '2026-12-10', note: null },
      key,
    );
  const paid = async (id: string, amount: string) =>
    invoiceSchema.parse((await pay(id, amount).expect(200)).body);
  const reverse = (id: string, paymentId: string, token = owner) =>
    send('post', token, `${INVOICES}/${id}/payments/${paymentId}/reverse`, { reason: 'Falsch' });
  const list = async (query: string) =>
    invoiceListResponseSchema
      .parse((await get(owner, `${INVOICES}${query}`).expect(200)).body)
      .data.map((i) => i.id);

  it('is open, partly paid, then paid; a replay pays once', async () => {
    const invoice = await issued();
    expect(invoice).toMatchObject({ paymentState: 'open', owed: '119.00', paidGross: '0.00' });

    const key = uuidv7();
    await pay(invoice.id, '50', owner, key).expect(200);
    const part = invoiceSchema.parse((await pay(invoice.id, '50', owner, key).expect(200)).body);
    expect(part).toMatchObject({ paymentState: 'partial', owed: '69.00', paidGross: '50.00' });
    expect(part.payments).toMatchObject([
      { amount: '50.00', paidOn: '2026-12-10', reversedAt: null },
    ]);

    expect(await paid(invoice.id, '69.00')).toMatchObject({ paymentState: 'paid', owed: '0.00' });
  });

  it('refuses more than is owed, also when a credit note lowered it', async () => {
    const { id } = await issued();
    const res = await pay(id, '119.01').expect(409);
    expect(res.body).toMatchObject({ code: 'billing.payment_too_large' });
    await send('post', owner, `${INVOICES}/${id}/credit-notes`, {
      reason: 'Rabatt',
      lines: [{ lineId: await draftLine(id), quantity: '0.5' }],
    }).expect(201);
    await pay(id, '59.51').expect(409);
    expect(await paid(id, '59.50')).toMatchObject({ paymentState: 'paid', owed: '0.00' });
  });

  async function draftLine(id: string) {
    return invoiceSchema.parse((await get(owner, `${INVOICES}/${id}`).expect(200)).body).lines[0]!
      .id;
  }

  it('two payments at once never add up to more than is owed', async () => {
    const { id } = await issued();
    const codes = (await Promise.all([pay(id, '100'), pay(id, '100'), pay(id, '100')])).map(
      (r) => r.status,
    );
    expect(codes.filter((c) => c === 200)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(2);
    expect(invoiceSchema.parse((await get(owner, `${INVOICES}/${id}`)).body).paidGross).toBe(
      '100.00',
    );
  });

  it('a reversed payment stays listed and no longer counts, and is reversed only once', async () => {
    const { id } = await issued();
    const [payment] = (await paid(id, '119')).payments as [Invoice['payments'][number]];
    const after = invoiceSchema.parse((await reverse(id, payment.id).expect(200)).body);
    expect(after).toMatchObject({ paymentState: 'open', owed: '119.00', paidGross: '0.00' });
    expect(after.payments).toMatchObject([{ id: payment.id, reversalReason: 'Falsch' }]);
    expect(after.payments[0]!.reversedAt).not.toBeNull();
    expect((await reverse(id, payment.id).expect(409)).body).toMatchObject({
      code: 'billing.payment_reversed',
    });
    await reverse(id, uuidv7()).expect(404);
    await reverse(id, 'nonsense').expect(404);
  });

  it('drafts and credit notes take no payments', async () => {
    const { id: draftId } = await draft();
    expect((await pay(draftId, '1').expect(409)).body).toMatchObject({
      code: 'billing.invoice_not_payable',
    });
    const { id } = await issued();
    const note = invoiceSchema.parse(
      (
        await send('post', owner, `${INVOICES}/${id}/credit-notes`, {
          reason: 'x',
          lines: null,
        }).expect(201)
      ).body,
    );
    expect(note.paymentState).toBeNull();
    await pay(note.id, '1').expect(409);
    // Credited in full: cancelled, nothing to pay.
    const cancelled = invoiceSchema.parse((await get(owner, `${INVOICES}/${id}`)).body);
    expect(cancelled).toMatchObject({ state: 'cancelled', paymentState: null, owed: '0.00' });
    await pay(id, '1').expect(409);
    await pay(id, '0').expect(400);
    await pay(id, '-1').expect(400);
  });

  it('is overdue from the day after the due date; the list filters by payment state', async () => {
    // Issued 15 days ago with 14 days to pay. (Test tokens are signed in real time, so the clock goes back, not on.)
    const now = clock.now();
    clock.set(new Date(now.getTime() - 15 * DAY));
    const open = await issued();
    const partial = await issued();
    const done = await issued();
    await paid(partial.id, '10');
    await paid(done.id, '119');
    expect(await list('?payment=open')).toEqual([open.id]);
    expect(await list('?payment=partial')).toEqual([partial.id]);
    expect(await list('?payment=paid')).toEqual([done.id]);
    expect(await list('?payment=overdue')).toEqual([]);

    clock.advance(14 * DAY);
    expect(await list('?payment=overdue')).toEqual([]);
    clock.set(now);
    expect(await list('?payment=overdue')).toEqual([partial.id, open.id]);
    expect(await list('?payment=open')).toEqual([]);
    expect(await list('?payment=paid')).toEqual([done.id]);
    const late = invoiceSchema.parse((await get(owner, `${INVOICES}/${open.id}`)).body);
    expect(late.paymentState).toBe('overdue');
  });

  it('the database keeps payments: no change, no delete, one reversal each', async () => {
    const { id } = await issued();
    const [payment] = (await paid(id, '10')).payments as [Invoice['payments'][number]];
    const where = { id: payment.id };
    const reversal = {
      tenantId: org.id,
      invoiceId: id,
      amount: -10,
      paidOn: new Date('2026-12-10'),
      note: 'x',
      reversesId: payment.id,
      createdByUserId: uuidv7(),
    };
    for (const attempt of [
      () =>
        seed.as(org.id, (db) => db.billingInvoicePayment.update({ where, data: { amount: 1 } })),
      () => seed.as(org.id, (db) => db.billingInvoicePayment.delete({ where })),
      () =>
        seed.as(org.id, (db) =>
          db.billingInvoice.update({ where: { id }, data: { paidGross: 200 } }),
        ),
      // A reversal needs a reason and a negative amount.
      () =>
        seed.as(org.id, (db) =>
          db.billingInvoicePayment.create({ data: { ...reversal, note: null } }),
        ),
      () =>
        seed.as(org.id, (db) =>
          db.billingInvoicePayment.create({ data: { ...reversal, amount: 10 } }),
        ),
    ])
      await expect(attempt()).rejects.toThrow();
    await reverse(id, payment.id).expect(200);
    await expect(
      seed.as(org.id, (db) => db.billingInvoicePayment.create({ data: reversal })),
    ).rejects.toThrow();
    const rows = await seed.as(org.id, (db) =>
      db.billingInvoicePayment.findMany({ where: { invoiceId: id }, orderBy: { id: 'asc' } }),
    );
    expect(rows.map((row) => [row.amount.toFixed(2), row.reversesId])).toEqual([
      ['10.00', null],
      ['-10.00', payment.id],
    ]);
  });

  it('managers record payments; waiters and staff may not', async () => {
    const { id } = await issued();
    const manager = await as(org, 'manager');
    await pay(id, '10', manager).expect(200);
    for (const role of ['waiter', 'staff'] as const)
      await pay(id, '10', await as(org, role)).expect(403);
    const rows = await seed.as(org.id, (db) =>
      db.auditLog.findMany({
        where: { action: { startsWith: 'billing.invoice.payment' } },
        orderBy: { id: 'asc' },
      }),
    );
    expect(rows.map((r) => r.action)).toEqual(['billing.invoice.payment_recorded']);
    expect(rows[0]!.after).toMatchObject({ paidGross: '10.00' });
  });

  it('belong to one organization, and need the feature', async () => {
    const { id } = await issued();
    const [payment] = (await paid(id, '10')).payments as [Invoice['payments'][number]];
    const other = await as(await newOrg('full'), 'owner');
    await pay(id, '1', other).expect(404);
    await reverse(id, payment.id, other).expect(404);
    const res = await pay(id, '1', await as(await newOrg('inventory'), 'owner')).expect(403);
    expect(res.body).toMatchObject({ code: 'entitlements.feature_disabled' });
  });
});
