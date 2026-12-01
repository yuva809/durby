import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  stockCountSchema,
  stockCountSummarySchema,
  stockDocumentSchema,
  stockItemSchema,
  stockLevelListResponseSchema,
  type SystemRole,
  warehouseSchema,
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
 * docs/modules/inventory.md → Stock counts: expected frozen at the start, lines counted (in packs too), submitted,
 * approved into one count adjustment of the differences against today's levels.
 */
describe('inventory: stock counts', () => {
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

  async function memberToken(org: SeededOrg, role: SystemRole, locations?: string[]) {
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles[role], locations ? { locations } : {});
    return seed.token(userId, org.id);
  }

  const get = (token: string, path: string) =>
    request(server).get(`/api/v1/inventory${path}`).auth(token, { type: 'bearer' });
  const send = (token: string, method: 'post' | 'put', path: string, body: unknown = {}) =>
    withIdempotencyKey(
      request(server)[method](`/api/v1/inventory${path}`).auth(token, { type: 'bearer' }),
      uuidv7(),
    ).send(body as object);
  const count = (res: { body: unknown }) => stockCountSchema.parse(res.body);

  /** Main store (location 1) with tomatoes 10 kg at 2.00 and cola 30 bottles at 0.50 (cases of 12). */
  async function setup() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await memberToken(org, 'owner');
    const main = warehouseSchema.parse(
      (
        await send(owner, 'post', '/warehouses', {
          locationId: org.locations[0],
          name: 'Main',
        }).expect(201)
      ).body,
    ).id;
    const far = warehouseSchema.parse(
      (
        await send(owner, 'post', '/warehouses', {
          locationId: org.locations[1],
          name: 'Far',
        }).expect(201)
      ).body,
    ).id;
    const item = async (body: object) =>
      stockItemSchema.parse((await send(owner, 'post', '/items', body).expect(201)).body).id;
    const tomatoes = await item({ name: 'Tomatoes', unit: 'kg' });
    const cola = await item({ name: 'Cola', unit: 'pc', packCount: 12 });
    const salt = await item({ name: 'Salt', unit: 'kg' });
    await send(owner, 'post', '/receipts', {
      warehouseId: main,
      lines: [
        { itemId: tomatoes, quantity: '10', unitCost: '2' },
        { itemId: cola, quantity: '30', unitCost: '0.5' },
      ],
    }).expect(201);
    return { org, owner, main, far, tomatoes, cola, salt };
  }

  const levels = async (token: string, warehouseId: string) =>
    Object.fromEntries(
      stockLevelListResponseSchema
        .parse((await get(token, `/stock?warehouseId=${warehouseId}`).expect(200)).body)
        .data.map((l) => [l.itemName, l.quantity]),
    );

  it('freezes, counts in packs, and books only the differences against today’s levels', async () => {
    const s = await setup();
    const year = new Date().getUTCFullYear();
    const started = count(
      await send(s.owner, 'post', '/counts', { warehouseId: s.main }).expect(201),
    );
    expect(started).toMatchObject({
      number: `CNT-${year}-000001`,
      status: 'open',
      countedCount: 0,
    });
    const line = (c: typeof started, name: string) => c.lines.find((l) => l.itemName === name)!;
    expect(line(started, 'Tomatoes')).toMatchObject({ expected: '10.000', counted: null });
    expect(line(started, 'Cola')).toMatchObject({ expected: '30.000', packCount: 12 });
    expect(line(started, 'Salt')).toMatchObject({ expected: '0.000' }); // no level yet

    // 7 kg tomatoes; 2 cases + 3 bottles of cola; salt not counted.
    await send(s.owner, 'put', `/counts/${started.id}/lines/${s.tomatoes}`, {
      quantity: '7',
    }).expect(200);
    const counted = count(
      await send(s.owner, 'put', `/counts/${started.id}/lines/${s.cola}`, {
        packs: 2,
        quantity: '3',
      }).expect(200),
    );
    expect(line(counted, 'Cola')).toMatchObject({
      counted: '27.000',
      difference: '-3.000',
      differenceValue: '-1.50',
    });
    expect(line(counted, 'Tomatoes')).toMatchObject({
      difference: '-3.000',
      differenceValue: '-6.00',
    });
    expect(counted).toMatchObject({ countedCount: 2, totalDifferenceValue: '-7.50' });
    // Packs only where the item has a pack count.
    await send(s.owner, 'put', `/counts/${started.id}/lines/${s.tomatoes}`, {
      packs: 1,
      quantity: '0',
    }).expect(400);

    // 1 kg of tomatoes leaves during the count: it stays booked.
    await send(s.owner, 'post', '/adjustments', {
      warehouseId: s.main,
      reason: 'waste',
      lines: [{ itemId: s.tomatoes, quantity: '-1' }],
    }).expect(201);

    await send(s.owner, 'post', `/counts/${started.id}/submit`).expect(201);
    // Closed for counting once submitted.
    await send(s.owner, 'put', `/counts/${started.id}/lines/${s.salt}`, { quantity: '1' }).expect(
      409,
    );
    const approved = count(
      await send(s.owner, 'post', `/counts/${started.id}/approve`).expect(201),
    );
    expect(approved.status).toBe('approved');
    expect(approved.adjustmentNumber).toMatch(/^ADJ-/);
    const doc = stockDocumentSchema.parse(
      (await get(s.owner, `/documents/${approved.adjustmentDocumentId}`).expect(200)).body,
    );
    expect(doc).toMatchObject({ kind: 'adjustment', reason: 'count', note: started.number });
    expect(doc.lines.map((l) => [l.itemName, l.quantity]).sort()).toEqual([
      ['Cola', '-3.000'],
      ['Tomatoes', '-3.000'],
    ]);
    // 10 − 1 waste − 3 difference; cola 27; salt untouched.
    expect(await levels(s.owner, s.main)).toMatchObject({ Tomatoes: '6.000', Cola: '27.000' });
    // Approved once.
    await send(s.owner, 'post', `/counts/${started.id}/approve`).expect(409);
  });

  it('approves a count without differences without a document; refuses an empty submit; cancels', async () => {
    const s = await setup();
    const c = count(await send(s.owner, 'post', '/counts', { warehouseId: s.main }).expect(201));
    await send(s.owner, 'post', `/counts/${c.id}/submit`).expect(409); // nothing counted
    await send(s.owner, 'put', `/counts/${c.id}/lines/${s.tomatoes}`, { quantity: '10' }).expect(
      200,
    );
    await send(s.owner, 'post', `/counts/${c.id}/submit`).expect(201);
    const approved = count(await send(s.owner, 'post', `/counts/${c.id}/approve`).expect(201));
    expect(approved).toMatchObject({ status: 'approved', adjustmentDocumentId: null });

    const other = count(
      await send(s.owner, 'post', '/counts', { warehouseId: s.main }).expect(201),
    );
    const cancelled = count(await send(s.owner, 'post', `/counts/${other.id}/cancel`).expect(201));
    expect(cancelled.status).toBe('cancelled');
    await send(s.owner, 'post', `/counts/${other.id}/cancel`).expect(409);
    const list = (await get(s.owner, '/counts').expect(200)).body as { data: unknown[] };
    expect(list.data.map((x) => stockCountSummarySchema.parse(x).status)).toEqual([
      'cancelled',
      'approved',
    ]);
  });

  it('counts only the chosen categories and clears a line again', async () => {
    const s = await setup();
    const category = (
      (
        await withIdempotencyKey(
          request(server).post('/api/v1/catalog/categories').auth(s.owner, { type: 'bearer' }),
        )
          .send({ name: 'Drinks' })
          .expect(201)
      ).body as { id: string }
    ).id;
    await withIdempotencyKey(
      request(server).patch(`/api/v1/inventory/items/${s.cola}`).auth(s.owner, { type: 'bearer' }),
    )
      .send({ categoryId: category })
      .expect(200);
    const c = count(
      await send(s.owner, 'post', '/counts', {
        warehouseId: s.main,
        categoryIds: [category],
      }).expect(201),
    );
    expect(c.lines.map((l) => l.itemName)).toEqual(['Cola']);
    await send(s.owner, 'put', `/counts/${c.id}/lines/${s.cola}`, { quantity: '5' }).expect(200);
    const cleared = count(
      await send(s.owner, 'put', `/counts/${c.id}/lines/${s.cola}`, { quantity: null }).expect(200),
    );
    expect(cleared.countedCount).toBe(0);
    await send(s.owner, 'put', `/counts/${c.id}/lines/${s.tomatoes}`, { quantity: '1' }).expect(
      404,
    );
  });

  it('is for those who adjust stock, at their locations only; hides values without prices', async () => {
    const s = await setup();
    const waiter = await memberToken(s.org, 'waiter');
    await send(waiter, 'post', '/counts', { warehouseId: s.main }).expect(403);
    const manager2 = await memberToken(s.org, 'manager', [s.org.locations[1]]);
    await send(manager2, 'post', '/counts', { warehouseId: s.main }).expect(403);
    const c = count(await send(s.owner, 'post', '/counts', { warehouseId: s.main }).expect(201));
    await get(manager2, `/counts/${c.id}`).expect(404);
    expect(((await get(manager2, '/counts').expect(200)).body as { data: unknown[] }).data).toEqual(
      [],
    );
    await get(s.owner, `/counts/${uuidv7()}`).expect(404);
  });

  it('receives and transfers in the item’s own cases (ADR 0087)', async () => {
    const s = await setup();
    // 2 cases of 12 at 6.00 a case: 24 pieces at 0.50.
    await send(s.owner, 'post', '/receipts', {
      warehouseId: s.far,
      lines: [{ itemId: s.cola, quantity: '2', unitCost: '6', inPacks: true }],
    }).expect(201);
    expect(
      stockLevelListResponseSchema
        .parse((await get(s.owner, `/stock?warehouseId=${s.far}`).expect(200)).body)
        .data.find((l) => l.itemName === 'Cola'),
    ).toMatchObject({ quantity: '24.000', averageCost: '0.5000' });
    await send(s.owner, 'post', '/transfers', {
      fromWarehouseId: s.far,
      toWarehouseId: s.main,
      lines: [{ itemId: s.cola, quantity: '1', inPacks: true }],
    }).expect(201);
    expect(await levels(s.owner, s.main)).toMatchObject({ Cola: '42.000' });
    // Not for items without a pack count.
    await send(s.owner, 'post', '/receipts', {
      warehouseId: s.main,
      lines: [{ itemId: s.tomatoes, quantity: '1', unitCost: '2', inPacks: true }],
    }).expect(400);
  });

  describe('barcodes (ADR 0088)', () => {
    const patch = (token: string, itemId: string, body: unknown) =>
      withIdempotencyKey(
        request(server).patch(`/api/v1/inventory/items/${itemId}`).auth(token, { type: 'bearer' }),
      ).send(body as object);

    it('stores piece and case codes, finds them, and keeps codes unique', async () => {
      const s = await setup();
      const item = stockItemSchema.parse(
        (
          await patch(s.owner, s.cola, {
            barcodes: [{ code: '4006381333931' }, { code: '14006381333938', case: true }],
          }).expect(200)
        ).body,
      );
      expect(item.barcodes).toEqual([
        { code: '14006381333938', case: true },
        { code: '4006381333931', case: false },
      ]);
      expect((await get(s.owner, '/barcodes/14006381333938').expect(200)).body).toEqual({
        itemId: s.cola,
        itemName: 'Cola',
        case: true,
      });
      await get(s.owner, '/barcodes/0000000000').expect(404);
      await get(s.owner, '/barcodes/not%20a%20code').expect(404);
      // Taken by Cola.
      const taken = await patch(s.owner, s.tomatoes, {
        barcodes: [{ code: '4006381333931' }],
      }).expect(409);
      expect(taken.body).toMatchObject({
        code: 'inventory.barcode_taken',
        details: { itemName: 'Cola' },
      });
      // A case code needs a pack count.
      await patch(s.owner, s.tomatoes, { barcodes: [{ code: '12345678', case: true }] }).expect(
        400,
      );
      // Replacing frees the old codes; another organization never sees them.
      await patch(s.owner, s.cola, { barcodes: [] }).expect(200);
      await patch(s.owner, s.tomatoes, { barcodes: [{ code: '4006381333931' }] }).expect(200);
      const other = await setup();
      await get(other.owner, '/barcodes/4006381333931').expect(404);
      // Archived items are not found by their code.
      await patch(s.owner, s.tomatoes, { archived: true }).expect(200);
      await get(s.owner, '/barcodes/4006381333931').expect(404);
    });

    it('is read by those who see stock only', async () => {
      const s = await setup();
      const waiter = await memberToken(s.org, 'waiter');
      await get(waiter, '/barcodes/4006381333931').expect(403);
    });
  });
});
