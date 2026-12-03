import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billSchema,
  diningTableSchema,
  productCategorySchema,
  productSchema,
  closingListResponseSchema,
  closingSchema,
  fiscalExportListResponseSchema,
  fiscalExportSchema,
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
 * docs/modules/fiscal.md (ADR 0092): daily closings uploaded to DSFinV-K and DSFinV-K exports, against the fake
 * fiskaly.
 */
describe('fiscal: daily closing and DSFinV-K export', () => {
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

  it('closes the day: Z-Bon totals, DSFinV-K upload, and the next closing starts after it', async () => {
    const r = await restaurant();
    const { receipt } = await paid(r);
    await post(r.owner, `/fiscal/receipts/${receipt.id}/cancel`, { reason: 'Wrong' }).expect(201);
    await paid(r);
    await paid(r, { training: true });
    await post(r.owner, '/fiscal/cash-movements', {
      locationId: r.here,
      direction: 'out',
      amount: '20.00',
      reason: 'Bank',
    }).expect(201);

    const closing = closingSchema.parse(
      (await post(r.owner, '/fiscal/closings', { locationId: r.here }).expect(201)).body,
    );
    expect(closing).toMatchObject({ number: 1, state: 'uploaded' });
    // Two sales and one storno of 17.60 each, training not summed.
    expect(closing.totals).toMatchObject({
      gross: '17.60',
      cash: '10.00',
      card: '7.60',
      cashOut: '20.00',
      stornoGross: '-17.60',
      receiptCount: 2,
      stornoCount: 1,
      trainingCount: 1,
    });
    expect(closing.totals.byTaxRate).toEqual([
      { taxRate: '7.00', gross: '13.80' },
      { taxRate: '19.00', gross: '3.80' },
    ]);

    const unit = await seed.as(r.org.id, (db) => db.fiscalUnit.findFirstOrThrow());
    expect(fiskaly.cashRegisters.get(unit.clientId)?.cash_register_type).toEqual({
      type: 'MASTER',
      tss_id: unit.tssId,
    });
    const uploaded = fiskaly.closings.get(closing.id)!;
    expect(uploaded.cash_point_closing_export_id).toBe(1);
    // (Orders are signed by the outbox, not run here.)
    expect(uploaded.transactions.map((t) => [t.head.type, t.head.storno])).toEqual([
      ['Beleg', false],
      ['AVBelegstorno', true],
      ['Beleg', false],
      ['AVTraining', false],
      ['AVTransfer', false],
    ]);
    expect(uploaded.transactions.every((t) => 'tss_tx_id' in t.security)).toBe(true);
    expect(uploaded.cash_statement.payment).toMatchObject({
      full_amount: -2.4,
      cash_amount: -10,
    });

    // Nothing new: nothing to close; one more sale: closing 2 holds only it.
    await post(r.owner, '/fiscal/closings', { locationId: r.here }).expect(409);
    await paid(r);
    const next = closingSchema.parse(
      (await post(r.owner, '/fiscal/closings', { locationId: r.here }).expect(201)).body,
    );
    expect(next).toMatchObject({ number: 2 });
    expect(next.totals).toMatchObject({ gross: '17.60', receiptCount: 1 });
    const list = closingListResponseSchema.parse(
      (await get(r.owner, `/fiscal/closings?locationId=${r.here}`).expect(200)).body,
    ).data;
    expect(list.map((c) => c.number)).toEqual([2, 1]);
    await expect(
      seed.as(r.org.id, (db) =>
        db.fiscalClosing.update({ where: { id: closing.id }, data: { attempts: 5 } }),
      ),
    ).rejects.toThrow();
  });

  it('refuses to close while a receipt is unsigned, and uploads later while fiskaly is down', async () => {
    const r = await restaurant();
    fiskaly.down = true;
    await paid(r);
    fiskaly.down = false;
    const refused = await post(r.owner, '/fiscal/closings', { locationId: r.here }).expect(409);
    expect((refused.body as { code: string }).code).toBe('fiscal.closing_unsigned');

    const s = await restaurant();
    await paid(s);
    fiskaly.down = true;
    const closing = closingSchema.parse(
      (await post(s.owner, '/fiscal/closings', { locationId: s.here }).expect(201)).body,
    );
    fiskaly.down = false;
    expect(closing.state).toBe('pending');
    const events = await seed.as(s.org.id, (db) =>
      db.outboxEvent.findMany({ where: { type: 'fiscal.closing.upload' }, orderBy: { id: 'asc' } }),
    );
    const retry = events[events.length - 1]!;
    expect(retry.availableAt.getTime()).toBeGreaterThan(Date.now());
    await app.get(OutboxEventRunner).run({
      eventId: retry.id,
      tenantId: s.org.id,
      type: 'fiscal.closing.upload',
      version: retry.version,
      payload: retry.payload as Record<string, unknown>,
      occurredAt: retry.occurredAt.toISOString(),
      handler: 'fiscal.uploadClosing',
    });
    expect(
      closingSchema.parse((await get(s.owner, `/fiscal/closings/${closing.id}`).expect(200)).body)
        .state,
    ).toBe('uploaded');
  });

  it('requests a DSFinV-K export and downloads it once fiskaly has made it; owners only', async () => {
    const r = await restaurant();
    await paid(r);
    await post(r.owner, '/fiscal/closings', { locationId: r.here }).expect(201);
    const requested = fiscalExportSchema.parse(
      (
        await post(r.owner, '/fiscal/exports', {
          locationId: r.here,
          from: '2026-01-01',
          to: '2026-12-31',
        }).expect(201)
      ).body,
    );
    expect(requested.state).toBe('ready');
    const list = fiscalExportListResponseSchema.parse(
      (await get(r.owner, `/fiscal/exports?locationId=${r.here}`).expect(200)).body,
    ).data;
    expect(list).toHaveLength(1);
    const file = await get(r.owner, `/fiscal/exports/${requested.id}/file`)
      .buffer(true)
      .parse((res, done) => {
        let text = '';
        res.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
        res.on('end', () => done(null, text));
      })
      .expect(200);
    expect(file.headers['content-disposition']).toContain('dsfinvk-2026-01-01-2026-12-31.tar');
    expect(String(file.body)).toContain(requested.id);

    await post(r.owner, '/fiscal/exports', {
      locationId: r.here,
      from: '2026-02-01',
      to: '2026-01-01',
    }).expect(400);
    const waiter = await memberToken(r.org, 'kitchen');
    await get(waiter, `/fiscal/exports?locationId=${r.here}`).expect(403);
    await post(waiter, '/fiscal/closings', { locationId: r.here }).expect(403);
  });
});
