import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  locationListResponseSchema,
  locationSchema,
  productCategoryListResponseSchema,
  productCategorySchema,
  requestDriverListResponseSchema,
  requestsHintsResponseSchema,
  requestsOverviewResponseSchema,
  STOCK_REQUEST_MAX_LINES,
  stockItemSchema,
  stockLevelListResponseSchema,
  stockRequestListResponseSchema,
  stockRequestSchema,
  type SystemRole,
  warehouseListResponseSchema,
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
 * docs/modules/orders.md → Branch requests (ADR 0045): a branch requests, an admin approves, the warehouse packs (Main →
 * In transit), the driver delivers, the branch confirms (In transit → branch, the rest short).
 */
describe('branch stock requests (ADR 0045)', () => {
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

  /** A member with `role`, limited to `locations` when given. */
  async function member(org: SeededOrg, role: SystemRole, locations?: string[]) {
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles[role], { locations });
    return { userId, token: await seed.token(userId, org.id) };
  }

  const auth = (req: request.Test, token: string) => req.auth(token, { type: 'bearer' });
  const get = (token: string, path: string) => auth(request(server).get(`/api/v1${path}`), token);
  const post = (token: string, path: string, body: object = {}) =>
    withIdempotencyKey(auth(request(server).post(`/api/v1${path}`), token), uuidv7()).send(body);
  const patch = (token: string, path: string, body: object) =>
    withIdempotencyKey(auth(request(server).patch(`/api/v1${path}`), token), uuidv7()).send(body);

  async function setup() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'inventory', 'cli.entitlements');
    const [mainLocation, branchLocation] = org.locations;
    const owner = await member(org, 'owner');
    const warehouse = async (locationId: string, name: string) =>
      warehouseSchema.parse(
        (await post(owner.token, '/inventory/warehouses', { locationId, name }).expect(201)).body,
      ).id;
    const main = await warehouse(mainLocation, 'Main Warehouse');
    const branch = await warehouse(branchLocation, 'Kurfürstenstraße');
    const item = async (name: string) =>
      stockItemSchema.parse(
        (await post(owner.token, '/inventory/items', { name, unit: 'pc' }).expect(201)).body,
      ).id;
    const rice = await item('Rice');
    const oil = await item('Oil');
    await post(owner.token, '/inventory/receipts', {
      warehouseId: main,
      lines: [
        { itemId: rice, quantity: '10', unitCost: '2.00' },
        { itemId: oil, quantity: '4', unitCost: '5.00' },
      ],
    }).expect(201);
    return {
      org,
      owner,
      main,
      branch,
      rice,
      oil,
      branchUser: await member(org, 'branch', [branchLocation]),
      lager: await member(org, 'warehouse', [mainLocation]),
      driver: await member(org, 'driver'),
    };
  }

  const levels = async (token: string, warehouseId: string) =>
    Object.fromEntries(
      stockLevelListResponseSchema
        .parse((await get(token, `/inventory/stock?warehouseId=${warehouseId}`).expect(200)).body)
        .data.map((l) => [l.itemName, l.quantity]),
    );

  it('carries a request of the most items through every step, with stock following', async () => {
    const s = await setup();
    const items = await seed.as(s.org.id, (db) =>
      db.stockItem.createManyAndReturn({
        data: Array.from({ length: STOCK_REQUEST_MAX_LINES }, (_, n) => ({
          tenantId: s.org.id,
          name: `Item ${String(n).padStart(3, '0')}`,
          unit: 'pc' as const,
        })),
        select: { id: true },
      }),
    );
    // Stocked in documents of at most 200 lines.
    for (let at = 0; at < items.length; at += 200) {
      await post(s.owner.token, '/inventory/receipts', {
        warehouseId: s.main,
        lines: items
          .slice(at, at + 200)
          .map((i) => ({ itemId: i.id, quantity: '5', unitCost: '1.00' })),
      }).expect(201);
    }
    const body = {
      fromWarehouseId: s.main,
      toWarehouseId: s.branch,
      lines: items.map((i) => ({ itemId: i.id, quantity: '2' })),
    };
    // One more than the most is refused.
    await post(s.branchUser.token, '/stock-requests', {
      ...body,
      lines: [...body.lines, { itemId: s.rice, quantity: '1' }],
    }).expect(400);
    const created = stockRequestSchema.parse(
      (await post(s.branchUser.token, '/stock-requests', body).expect(201)).body,
    );
    expect(created.lines).toHaveLength(STOCK_REQUEST_MAX_LINES);
    const lines = (quantity: string) => created.lines.map((l) => ({ lineId: l.id, quantity }));
    const step = async (token: string, name: string, stepBody: object = {}) => {
      const response = await post(token, `/stock-requests/${created.id}/${name}`, stepBody);
      expect(response.status).toBeLessThan(300);
    };
    await step(s.owner.token, 'approve', { lines: lines('2') });
    await step(s.lager.token, 'start-picking');
    await step(s.lager.token, 'pack', { lines: lines('2') });
    await step(s.owner.token, 'driver', { driverUserId: s.driver.userId });
    await step(s.driver.token, 'pick-up');
    await step(s.driver.token, 'deliver');
    // One of the two of each is missing.
    await step(s.branchUser.token, 'receive', { lines: lines('1') });
    const main = await levels(s.owner.token, s.main);
    const branch = await levels(s.owner.token, s.branch);
    for (const n of ['000', '250', '499']) {
      expect([main[`Item ${n}`], branch[`Item ${n}`]]).toEqual(['3.000', '1.000']);
    }
  }, 60_000);

  it('runs a request from the branch to the shelf and back to the branch, with stock following', async () => {
    const s = await setup();
    // The branch sees the main warehouse's quantities without inventory access there.
    const availability = (
      await get(s.branchUser.token, `/stock-requests/availability/${s.main}`).expect(200)
    ).body as { data: { itemName: string; available: string }[] };
    expect(availability.data.map((a) => [a.itemName, a.available])).toEqual([
      ['Oil', '4.000'],
      ['Rice', '10.000'],
    ]);
    // ...while its own stock view stays its own branch.
    expect(await levels(s.branchUser.token, s.main)).toEqual({});

    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          fromWarehouseId: s.main,
          toWarehouseId: s.branch,
          lines: [
            { itemId: s.rice, quantity: '6' },
            { itemId: s.oil, quantity: '2' },
          ],
          note: 'For the weekend',
        }).expect(201)
      ).body,
    );
    expect(created).toMatchObject({ status: 'submitted', transferNumber: null });
    expect(created.number).toMatch(/^SRQ-\d{4}-\d{6}$/);
    const riceLine = created.lines[0]!;
    const oilLine = created.lines[1]!;

    // Only owner and admin approve.
    await post(s.lager.token, `/stock-requests/${created.id}/approve`, {
      lines: [{ lineId: riceLine.id, quantity: '5' }],
    }).expect(403);
    const approved = stockRequestSchema.parse(
      (
        await post(s.owner.token, `/stock-requests/${created.id}/approve`, {
          lines: [
            { lineId: riceLine.id, quantity: '5' },
            { lineId: oilLine.id, quantity: '0' },
          ],
        }).expect(201)
      ).body,
    );
    expect(approved.status).toBe('approved');
    expect(approved.transferNumber).toMatch(/^TRF-\d{4}-\d{6}$/);

    // The warehouse picks 4 of 5 and assigns the driver.
    const drivers = requestDriverListResponseSchema.parse(
      (await get(s.lager.token, `/stock-requests/drivers/${s.main}`).expect(200)).body,
    );
    expect(drivers.data.map((d) => d.userId)).toContain(s.driver.userId);
    // Drivers only: the owner and the warehouse hold the key too but assign rather than drive (item 17).
    expect(drivers.data.map((d) => d.userId)).not.toContain(s.owner.userId);
    expect(drivers.data.map((d) => d.userId)).not.toContain(s.lager.userId);
    const packed = stockRequestSchema.parse(
      (
        await post(s.lager.token, `/stock-requests/${created.id}/pack`, {
          lines: [{ lineId: riceLine.id, quantity: '4' }],
          driverUserId: s.driver.userId,
        }).expect(201)
      ).body,
    );
    expect(packed).toMatchObject({ status: 'packed', driverUserId: s.driver.userId });
    expect(await levels(s.owner.token, s.main)).toEqual({ Oil: '4.000', Rice: '6.000' });
    const transit = warehouseListResponseSchema
      .parse((await get(s.owner.token, '/inventory/warehouses').expect(200)).body)
      .data.find((w) => w.isTransit);
    expect(transit).toBeDefined();
    expect(await levels(s.owner.token, transit!.id)).toEqual({ Rice: '4.000' });

    // The driver sees only their deliveries and moves them; to another driver the request doesn't
    // exist (StockRequestsService.readable hides what you may not see).
    const mine = stockRequestListResponseSchema.parse(
      (await get(s.driver.token, '/stock-requests?mine=true').expect(200)).body,
    );
    expect(mine.data.map((r) => r.id)).toEqual([created.id]);
    const other = await member(s.org, 'driver');
    const hidden = await post(other.token, `/stock-requests/${created.id}/pick-up`).expect(404);
    expect(hidden.body).toMatchObject({ code: 'orders.request_not_found' });
    await post(s.driver.token, `/stock-requests/${created.id}/pick-up`).expect(201);
    await post(s.driver.token, `/stock-requests/${created.id}/deliver`, {
      note: 'Ms Weber',
    }).expect(201);

    // The branch confirms 3 of 4: 3 into the branch, 1 booked short out of transit.
    const received = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, `/stock-requests/${created.id}/receive`, {
          lines: [{ lineId: riceLine.id, quantity: '3' }],
        }).expect(201)
      ).body,
    );
    expect(received.status).toBe('received');
    expect(
      received.lines.map((l) => [l.approvedQuantity, l.pickedQuantity, l.receivedQuantity]),
    ).toEqual([
      ['5.000', '4.000', '3.000'],
      ['0.000', '0.000', '0.000'],
    ]);
    expect(received.events.map((e) => e.status)).toEqual([
      'submitted',
      'approved',
      'packed',
      'in_transit',
      'delivered',
      'received',
    ]);
    expect(await levels(s.owner.token, s.branch)).toEqual({ Rice: '3.000' });
    expect(await levels(s.owner.token, transit!.id)).toEqual({ Rice: '0.000' });
  });

  it('shows a branch only its own requests, and lets it cancel before approval', async () => {
    const s = await setup();
    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          fromWarehouseId: s.main,
          toWarehouseId: s.branch,
          lines: [{ itemId: s.rice, quantity: '1' }],
        }).expect(201)
      ).body,
    );
    // A branch can't request into a warehouse of another location.
    await post(s.branchUser.token, '/stock-requests', {
      fromWarehouseId: s.branch,
      toWarehouseId: s.main,
      lines: [{ itemId: s.rice, quantity: '1' }],
    }).expect(403);
    await get(s.driver.token, `/stock-requests/${created.id}`).expect(404);
    await post(s.branchUser.token, `/stock-requests/${created.id}/cancel`).expect(201);
    await post(s.owner.token, `/stock-requests/${created.id}/approve`, {
      lines: [{ lineId: created.lines[0]!.id, quantity: '1' }],
    }).expect(409);
  });

  it('takes a request for more than the warehouse has; packing is limited to what is there (ADR 0065)', async () => {
    const s = await setup();
    // 4 oil there: 9 is asked for and approved as asked...
    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          fromWarehouseId: s.main,
          toWarehouseId: s.branch,
          lines: [{ itemId: s.oil, quantity: '9' }],
        }).expect(201)
      ).body,
    );
    const line = created.lines[0]!.id;
    await post(s.owner.token, `/stock-requests/${created.id}/approve`, {
      lines: [{ lineId: line, quantity: '9' }],
    }).expect(201);
    // ...but only the 4 can be packed.
    const res = await post(s.lager.token, `/stock-requests/${created.id}/pack`, {
      lines: [{ lineId: line, quantity: '9' }],
    }).expect(409);
    expect((res.body as { code: string }).code).toBe('inventory.insufficient_stock');
    expect(await levels(s.owner.token, s.main)).toEqual({ Oil: '4.000', Rice: '10.000' });
    await post(s.lager.token, `/stock-requests/${created.id}/pack`, {
      lines: [{ lineId: line, quantity: '4' }],
    }).expect(201);
    expect(await levels(s.owner.token, s.main)).toEqual({ Oil: '0.000', Rice: '10.000' });
  });

  it('refuses to pack more than is on the shelf', async () => {
    const s = await setup();
    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          fromWarehouseId: s.main,
          toWarehouseId: s.branch,
          lines: [{ itemId: s.oil, quantity: '4' }],
        }).expect(201)
      ).body,
    );
    const line = created.lines[0]!.id;
    await post(s.owner.token, `/stock-requests/${created.id}/approve`, {
      lines: [{ lineId: line, quantity: '4' }],
    }).expect(201);
    // Two bottles broke after approval: 2 left.
    await post(s.owner.token, '/inventory/adjustments', {
      warehouseId: s.main,
      reason: 'breakage',
      lines: [{ itemId: s.oil, quantity: '-2' }],
    }).expect(201);
    const res = await post(s.lager.token, `/stock-requests/${created.id}/pack`, {
      lines: [{ lineId: line, quantity: '4' }],
    }).expect(409);
    expect((res.body as { code: string }).code).toBe('inventory.insufficient_stock');
  });

  /** ADR 0053: one main warehouse supplies every branch; a branch without a store gets one with its first request. */
  /** ADR 0056: with orders.requestsNeedApproval off, a request is approved as it is sent. */
  it('approves a request as it is sent when stock transfers need no approval', async () => {
    const s = await setup();
    await withIdempotencyKey(
      auth(request(server).put('/api/v1/settings/orders.requestsNeedApproval'), s.owner.token),
      uuidv7(),
    )
      .send({ value: false })
      .expect(200);
    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          fromWarehouseId: s.main,
          toWarehouseId: s.branch,
          lines: [{ itemId: s.rice, quantity: '6' }],
        }).expect(201)
      ).body,
    );
    expect(created.status).toBe('approved');
    expect(created.transferNumber).toMatch(/^TRF-\d{4}-\d{6}$/);
    expect(created.lines[0]).toMatchObject({ quantity: '6.000', approvedQuantity: '6.000' });
    // Approved by the setting, not by a person.
    expect(created.events.map((e) => [e.status, e.userId])).toEqual([
      ['submitted', s.branchUser.userId],
      ['approved', null],
    ]);
    // The warehouse can pick it straight away.
    await post(s.lager.token, `/stock-requests/${created.id}/start-picking`).expect(201);
  });

  it('supplies every branch from the main warehouse and creates a branch store with the first request', async () => {
    const s = await setup();
    const [, branchLocation] = s.org.locations;
    // Only someone who edits warehouses everywhere chooses the main one.
    await patch(s.branchUser.token, `/inventory/warehouses/${s.main}`, { isMain: true }).expect(
      403,
    );
    const main = warehouseSchema.parse(
      (await patch(s.owner.token, `/inventory/warehouses/${s.main}`, { isMain: true }).expect(200))
        .body,
    );
    expect(main.isMain).toBe(true);
    // The branch has no store of its own any more.
    await patch(s.owner.token, `/inventory/warehouses/${s.branch}`, { archived: true }).expect(200);

    const destinations = (await get(s.branchUser.token, '/stock-requests/destinations').expect(200))
      .body as { data: { locationId: string; warehouseId: string | null }[] };
    expect(destinations.data).toEqual([
      expect.objectContaining({ locationId: branchLocation, warehouseId: null }),
    ]);
    const warehouses = (await get(s.branchUser.token, '/stock-requests/warehouses').expect(200))
      .body as { data: { id: string; isMain: boolean }[] };
    expect(warehouses.data.find((w) => w.id === s.main)?.isMain).toBe(true);

    // Another source than the main warehouse is refused.
    const other = (
      await post(s.branchUser.token, '/stock-requests', {
        fromWarehouseId: s.branch,
        toLocationId: branchLocation,
        lines: [{ itemId: s.rice, quantity: '1' }],
      }).expect(400)
    ).body as { code: string };
    expect(other.code).toBe('orders.request_main_only');

    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          toLocationId: branchLocation,
          lines: [{ itemId: s.rice, quantity: '2' }],
        }).expect(201)
      ).body,
    );
    expect(created.fromWarehouseId).toBe(s.main);
    expect(created.toWarehouseId).not.toBe(s.branch);
    expect(created.locationId).toBe(branchLocation);

    // The store exists now: the next request goes into it.
    const again = (await get(s.branchUser.token, '/stock-requests/destinations').expect(200))
      .body as { data: { warehouseId: string | null }[] };
    expect(again.data[0]?.warehouseId).toBe(created.toWarehouseId);
  });

  /** ADR 0080: with orders.branchStores off, branches keep no stock: goods leave the main warehouse and are delivered. */
  it('delivers to a branch without making or filling a branch store when branches keep no stock', async () => {
    const s = await setup();
    const [, branchLocation] = s.org.locations;
    await withIdempotencyKey(
      auth(request(server).put('/api/v1/settings/orders.branchStores'), s.owner.token),
      uuidv7(),
    )
      .send({ value: false })
      .expect(200);
    await patch(s.owner.token, `/inventory/warehouses/${s.main}`, { isMain: true }).expect(200);
    await patch(s.owner.token, `/inventory/warehouses/${s.branch}`, { archived: true }).expect(200);
    const before = warehouseListResponseSchema
      .parse((await get(s.owner.token, '/inventory/warehouses').expect(200)).body)
      .data.map((w) => w.id);

    const destinations = (await get(s.branchUser.token, '/stock-requests/destinations').expect(200))
      .body as { data: { warehouseId: string | null; keepsStock: boolean }[] };
    expect(destinations.data).toEqual([
      expect.objectContaining({ warehouseId: null, keepsStock: false }),
    ]);
    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          toLocationId: branchLocation,
          lines: [{ itemId: s.rice, quantity: '3' }],
        }).expect(201)
      ).body,
    );
    // No store: none was made for the branch.
    expect(created).toMatchObject({ toWarehouseId: null, toWarehouseName: null });
    const after = warehouseListResponseSchema
      .parse((await get(s.owner.token, '/inventory/warehouses').expect(200)).body)
      .data.filter((w) => !w.isTransit)
      .map((w) => w.id);
    expect(after.filter((id) => !before.includes(id))).toEqual([]);

    const line = created.lines[0]!.id;
    await post(s.owner.token, `/stock-requests/${created.id}/approve`, {
      lines: [{ lineId: line, quantity: '3' }],
    }).expect(201);
    await post(s.lager.token, `/stock-requests/${created.id}/pack`, {
      lines: [{ lineId: line, quantity: '3' }],
    }).expect(201);
    // The main warehouse goes down when packed.
    expect(await levels(s.owner.token, s.main)).toEqual({ Oil: '4.000', Rice: '7.000' });
    const received = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, `/stock-requests/${created.id}/receive`, {
          lines: [{ lineId: line, quantity: '3' }],
        }).expect(201)
      ).body,
    );
    expect(received.status).toBe('received');
    const transit = warehouseListResponseSchema
      .parse((await get(s.owner.token, '/inventory/warehouses').expect(200)).body)
      .data.find((w) => w.isTransit)!;
    // Delivered out of In transit; nothing in a branch store.
    expect(await levels(s.owner.token, transit.id)).toEqual({ Rice: '0.000' });
    const docs = (await get(s.owner.token, '/inventory/documents').expect(200)).body as {
      data: { kind: string; number: string }[];
    };
    expect(docs.data.map((d) => d.kind)).toContain('delivery');
    expect(docs.data.find((d) => d.kind === 'delivery')!.number).toMatch(/^TRF-/);
    expect(await levels(s.owner.token, s.main)).toEqual({ Oil: '4.000', Rice: '7.000' });
  });

  /** ADR 0080 §3: the store a request names was archived before its receipt; short receipts are booked as before. */
  it('delivers a request whose store was archived since, booking what did not arrive short', async () => {
    const s = await setup();
    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          fromWarehouseId: s.main,
          toWarehouseId: s.branch,
          lines: [{ itemId: s.rice, quantity: '3' }],
        }).expect(201)
      ).body,
    );
    const line = created.lines[0]!.id;
    await post(s.owner.token, `/stock-requests/${created.id}/approve`, {
      lines: [{ lineId: line, quantity: '3' }],
    }).expect(201);
    await post(s.lager.token, `/stock-requests/${created.id}/pack`, {
      lines: [{ lineId: line, quantity: '3' }],
    }).expect(201);
    await patch(s.owner.token, `/inventory/warehouses/${s.branch}`, { archived: true }).expect(200);
    await post(s.branchUser.token, `/stock-requests/${created.id}/receive`, {
      lines: [{ lineId: line, quantity: '2' }],
    }).expect(201);
    const transit = warehouseListResponseSchema
      .parse((await get(s.owner.token, '/inventory/warehouses').expect(200)).body)
      .data.find((w) => w.isTransit)!;
    expect(await levels(s.owner.token, transit.id)).toEqual({ Rice: '0.000' });
    const docs = (await get(s.owner.token, '/inventory/documents').expect(200)).body as {
      data: { kind: string; reason: string | null }[];
    };
    // 2 delivered, 1 short; nothing booked into the archived store.
    expect(docs.data.map((d) => d.kind)).toContain('delivery');
    expect(docs.data.find((d) => d.kind === 'adjustment')?.reason).toBe('other');
    expect(await levels(s.owner.token, s.branch)).toEqual({});
  });

  it('names who asked, and shows a branch the categories without the catalog (ADR 0059)', async () => {
    const s = await setup();
    const userId = await seed.user();
    await seed.member(s.org.id, userId, s.org.roles.branch, {
      locations: [s.org.locations[1]],
      displayName: 'Sam Example',
    });
    const named = await seed.token(userId, s.org.id);
    const created = stockRequestSchema.parse(
      (
        await post(named, '/stock-requests', {
          fromWarehouseId: s.main,
          toWarehouseId: s.branch,
          lines: [{ itemId: s.rice, quantity: '1' }],
        }).expect(201)
      ).body,
    );
    expect(created.requestedByName).toBe('Sam Example');
    const listed = stockRequestListResponseSchema.parse(
      (await get(s.owner.token, '/stock-requests').expect(200)).body,
    );
    expect(listed.data.find((r) => r.id === created.id)?.requestedByName).toBe('Sam Example');

    // The categories through inventory; the catalog and its prices stay closed to a branch.
    const category = productCategorySchema.parse(
      (await post(s.owner.token, '/catalog/categories', { name: 'Dry goods' }).expect(201)).body,
    );
    const categories = productCategoryListResponseSchema.parse(
      (await get(s.branchUser.token, '/inventory/categories').expect(200)).body,
    );
    expect(categories.data.map((c) => c.name)).toContain(category.name);
    await get(s.branchUser.token, '/catalog/categories').expect(403);
    // Not for those who don't read stock.
    await get(s.driver.token, '/inventory/categories').expect(403);
  });

  it('shows a branch quantities, not prices and values (ADR 0060)', async () => {
    const s = await setup();
    await post(s.owner.token, '/inventory/receipts', {
      warehouseId: s.branch,
      lines: [{ itemId: s.rice, quantity: '2', unitCost: '3.00' }],
    }).expect(201);
    await patch(s.owner.token, `/inventory/items/${s.rice}`, { salePrice: '4.50' }).expect(200);

    const stock = async (token: string) =>
      stockLevelListResponseSchema.parse(
        (await get(token, `/inventory/stock?warehouseId=${s.branch}`).expect(200)).body,
      ).data;
    expect(await stock(s.owner.token)).toMatchObject([
      { quantity: '2.000', averageCost: '3.0000', value: '6.00' },
    ]);
    expect(await stock(s.branchUser.token)).toMatchObject([
      { quantity: '2.000', averageCost: null, value: null },
    ]);

    const documents = (
      await get(s.branchUser.token, `/inventory/documents?warehouseId=${s.branch}`).expect(200)
    ).body as { data: { id: string; value: string | null }[] };
    expect(documents.data[0]?.value).toBeNull();
    const document = (
      await get(s.branchUser.token, `/inventory/documents/${documents.data[0]!.id}`).expect(200)
    ).body as { lines: { quantity: string; unitCost: string | null; value: string | null }[] };
    expect(document.lines[0]).toMatchObject({ quantity: '2.000', unitCost: null, value: null });

    const items = (await get(s.branchUser.token, '/inventory/items').expect(200)).body as {
      data: { id: string; salePrice: string | null }[];
    };
    expect(items.data.find((i) => i.id === s.rice)?.salePrice).toBeNull();
    const owned = (await get(s.owner.token, '/inventory/items').expect(200)).body as {
      data: { id: string; salePrice: string | null }[];
    };
    expect(owned.data.find((i) => i.id === s.rice)?.salePrice).toBe('4.50');
  });

  it('keeps the earliest best-before per warehouse and carries it to the branch (ADR 0062)', async () => {
    const s = await setup();
    const receive = (expiresOn: string) =>
      post(s.owner.token, '/inventory/receipts', {
        warehouseId: s.main,
        lines: [{ itemId: s.rice, quantity: '5', unitCost: '2.00', expiresOn }],
      }).expect(201);
    await receive('2027-05-01');
    await receive('2027-03-31');
    const level = async (warehouseId: string) =>
      stockLevelListResponseSchema
        .parse(
          (await get(s.owner.token, `/inventory/stock?warehouseId=${warehouseId}`).expect(200))
            .body,
        )
        .data.find((l) => l.itemId === s.rice);
    expect((await level(s.main))?.expiresOn).toBe('2027-03-31');

    // Transferred to the branch, the date goes along; the request cart shows the main warehouse's.
    await post(s.owner.token, '/inventory/transfers', {
      fromWarehouseId: s.main,
      toWarehouseId: s.branch,
      lines: [{ itemId: s.rice, quantity: '2' }],
    }).expect(201);
    expect((await level(s.branch))?.expiresOn).toBe('2027-03-31');
    const offered = (
      await get(s.branchUser.token, `/stock-requests/availability/${s.main}`).expect(200)
    ).body as { data: { itemId: string; expiresOn: string | null }[] };
    expect(offered.data.find((a) => a.itemId === s.rice)?.expiresOn).toBe('2027-03-31');

    // Nothing left at the branch: no date.
    await post(s.owner.token, '/inventory/adjustments', {
      warehouseId: s.branch,
      reason: 'waste',
      lines: [{ itemId: s.rice, quantity: '-2' }],
    }).expect(201);
    expect((await level(s.branch))?.expiresOn ?? null).toBeNull();
  });

  it('takes requests from the branches only: who approves them cannot send one', async () => {
    const s = await setup();
    const res = await post(s.owner.token, '/stock-requests', {
      fromWarehouseId: s.main,
      toWarehouseId: s.branch,
      lines: [{ itemId: s.rice, quantity: '1' }],
    }).expect(403);
    expect((res.body as { code: string }).code).toBe('orders.request_branch_only');
  });

  it('gives a request the addresses its documents print (ADR 0064)', async () => {
    const s = await setup();
    await patch(s.owner.token, `/locations/${s.org.locations[1]}`, {
      address: 'Carl-Schurz-Str. 1, Berlin',
    }).expect(200);
    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          fromWarehouseId: s.main,
          toWarehouseId: s.branch,
          lines: [{ itemId: s.rice, quantity: '1' }],
        }).expect(201)
      ).body,
    );
    expect(created).toMatchObject({
      locationAddress: 'Carl-Schurz-Str. 1, Berlin',
      fromLocationAddress: null,
    });
  });

  it('lets the warehouse send more than approved and add products at packing (item 9)', async () => {
    const s = await setup();
    const created = stockRequestSchema.parse(
      (
        await post(s.branchUser.token, '/stock-requests', {
          fromWarehouseId: s.main,
          toWarehouseId: s.branch,
          lines: [{ itemId: s.rice, quantity: '5' }],
        }).expect(201)
      ).body,
    );
    const riceLine = created.lines[0]!.id;
    await post(s.owner.token, `/stock-requests/${created.id}/approve`, {
      lines: [{ lineId: riceLine, quantity: '5' }],
    }).expect(201);
    // An item on a line still to send is raised on that line, not added again.
    await post(s.lager.token, `/stock-requests/${created.id}/pack`, {
      lines: [{ lineId: riceLine, quantity: '5' }],
      extra: [{ itemId: s.rice, quantity: '1' }],
    }).expect(400);
    // 6 rice for 5 approved, and 2 oil nobody asked for.
    const packed = stockRequestSchema.parse(
      (
        await post(s.lager.token, `/stock-requests/${created.id}/pack`, {
          lines: [{ lineId: riceLine, quantity: '6' }],
          extra: [{ itemId: s.oil, quantity: '2' }],
        }).expect(201)
      ).body,
    );
    expect(
      packed.lines.map((l) => [
        l.itemName,
        l.quantity,
        l.approvedQuantity,
        l.pickedQuantity,
        l.addedAtPacking,
      ]),
    ).toEqual([
      ['Rice', '5.000', '5.000', '6.000', false],
      ['Oil', '2.000', '0.000', '2.000', true],
    ]);
    expect(packed.lineCount).toBe(2);
    expect(await levels(s.owner.token, s.main)).toEqual({ Oil: '2.000', Rice: '4.000' });

    // The branch confirms both; the extra arrives like any line. (The owner picks up: the Warehouse role has no orders.delivery.use.)
    await post(s.owner.token, `/stock-requests/${created.id}/pick-up`).expect(201);
    const oilLine = packed.lines[1]!.id;
    await post(s.branchUser.token, `/stock-requests/${created.id}/receive`, {
      lines: [
        { lineId: riceLine, quantity: '6' },
        { lineId: oilLine, quantity: '2' },
      ],
    }).expect(201);
    expect(await levels(s.owner.token, s.branch)).toEqual({ Oil: '2.000', Rice: '6.000' });
  });

  it("keeps each branch to its own requests, also one at the main warehouse's location (item 10)", async () => {
    const s = await setup();
    const [mainLocation] = s.org.locations;
    const third = locationSchema.parse(
      (await post(s.owner.token, '/locations', { name: 'Third street' }).expect(201)).body,
    ).id;
    const other = await member(s.org, 'branch', [third]);
    // A shop at the main warehouse's own location.
    const atMain = await member(s.org, 'branch', [mainLocation]);
    const send = async (token: string, to: { toWarehouseId: string } | { toLocationId: string }) =>
      stockRequestSchema.parse(
        (
          await post(token, '/stock-requests', {
            fromWarehouseId: s.main,
            ...to,
            lines: [{ itemId: s.rice, quantity: '1' }],
          }).expect(201)
        ).body,
      ).id;
    const mine = await send(s.branchUser.token, { toWarehouseId: s.branch });
    // The third branch has no store yet: it gets one with this request.
    const theirs = await send(other.token, { toLocationId: third });
    const ids = async (token: string) =>
      stockRequestListResponseSchema
        .parse((await get(token, '/stock-requests').expect(200)).body)
        .data.map((r) => r.id);

    expect(await ids(s.branchUser.token)).toEqual([mine]);
    expect(await ids(other.token)).toEqual([theirs]);
    // The requests go out of its location, but it doesn't work the warehouse: none of them.
    expect(await ids(atMain.token)).toEqual([]);
    await get(s.branchUser.token, `/stock-requests/${theirs}`).expect(404);
    await get(atMain.token, `/stock-requests/${mine}`).expect(404);
    // The warehouse there sees both.
    expect((await ids(s.lager.token)).sort()).toEqual([mine, theirs].sort());
  });
  it('sends a branch to the warehouse that supplies it, else to the main one (ADR 0067)', async () => {
    const s = await setup();
    const [mainLocation, branchLocation] = s.org.locations;
    await patch(s.owner.token, `/inventory/warehouses/${s.main}`, { isMain: true }).expect(200);
    const third = locationSchema.parse(
      (await post(s.owner.token, '/locations', { name: 'Third street' }).expect(201)).body,
    ).id;
    const thirdUser = await member(s.org, 'branch', [third]);

    // A warehouse supplies other branches, never its own location.
    const own = await post(s.owner.token, '/inventory/warehouses', {
      locationId: branchLocation,
      name: 'Depot',
      suppliesLocationIds: [branchLocation],
    }).expect(400);
    expect((own.body as { code: string }).code).toBe('inventory.supplies_invalid');
    // Only someone who edits warehouses everywhere chooses whom it supplies.
    await patch(s.branchUser.token, `/inventory/warehouses/${s.branch}`, {
      suppliesLocationIds: [third],
    }).expect(403);
    const depot = warehouseSchema.parse(
      (
        await post(s.owner.token, '/inventory/warehouses', {
          locationId: branchLocation,
          name: 'Depot',
          suppliesLocationIds: [third],
        }).expect(201)
      ).body,
    );
    expect(depot.suppliesLocationIds).toEqual([third]);
    await post(s.owner.token, '/inventory/receipts', {
      warehouseId: depot.id,
      lines: [{ itemId: s.rice, quantity: '5', unitCost: '2.00' }],
    }).expect(201);

    type Destination = {
      locationId: string;
      warehouseId: string | null;
      supplierWarehouseId: string | null;
    };
    const destinations = async (token: string) =>
      (
        (await get(token, '/stock-requests/destinations').expect(200)).body as {
          data: Destination[];
        }
      ).data;
    // The depot supplies the third branch; the depot is no branch's store.
    expect(await destinations(thirdUser.token)).toEqual([
      expect.objectContaining({
        locationId: third,
        warehouseId: null,
        supplierWarehouseId: depot.id,
      }),
    ]);
    // The branch at the depot's own location keeps its store and the main warehouse.
    expect(await destinations(s.branchUser.token)).toEqual([
      expect.objectContaining({
        locationId: branchLocation,
        warehouseId: s.branch,
        supplierWarehouseId: s.main,
      }),
    ]);

    const fromDepot = stockRequestSchema.parse(
      (
        await post(thirdUser.token, '/stock-requests', {
          toLocationId: third,
          lines: [{ itemId: s.rice, quantity: '2' }],
        }).expect(201)
      ).body,
    );
    expect(fromDepot.fromWarehouseId).toBe(depot.id);
    // The main warehouse is not its source any more.
    const refused = await post(thirdUser.token, '/stock-requests', {
      fromWarehouseId: s.main,
      toLocationId: third,
      lines: [{ itemId: s.rice, quantity: '1' }],
    }).expect(400);
    expect((refused.body as { code: string }).code).toBe('orders.request_main_only');

    // Ticked on another warehouse, the branch moves there; archived, a supplier gives its branches back to main.
    const second = warehouseSchema.parse(
      (
        await post(s.owner.token, '/inventory/warehouses', {
          locationId: mainLocation,
          name: 'Second depot',
          suppliesLocationIds: [third],
        }).expect(201)
      ).body,
    );
    const list = warehouseListResponseSchema.parse(
      (await get(s.owner.token, '/inventory/warehouses').expect(200)).body,
    ).data;
    expect(list.find((w) => w.id === depot.id)?.suppliesLocationIds).toEqual([]);
    await patch(s.owner.token, `/inventory/warehouses/${second.id}`, { archived: true }).expect(
      200,
    );
    expect((await destinations(thirdUser.token))[0]?.supplierWarehouseId).toBe(s.main);
  });
  it('gives a warehouse added without a location a place of its own, which is no branch (ADR 0068)', async () => {
    const s = await setup();
    const [, branchLocation] = s.org.locations;
    // Only who creates warehouses everywhere: a place of its own is in nobody's list yet.
    await post(s.lager.token, '/inventory/warehouses', { name: 'North Depot' }).expect(403);
    const depot = warehouseSchema.parse(
      (
        await post(s.owner.token, '/inventory/warehouses', {
          name: 'North Depot',
          suppliesLocationIds: [branchLocation],
        }).expect(201)
      ).body,
    );
    const placeOf = async () =>
      locationListResponseSchema
        .parse((await get(s.owner.token, '/locations').expect(200)).body)
        .data.find((l) => l.id === depot.locationId);
    expect(await placeOf()).toMatchObject({ name: 'North Depot', isWarehouseSite: true });
    // Renamed with its warehouse.
    await patch(s.owner.token, `/inventory/warehouses/${depot.id}`, { name: 'Depot Nord' }).expect(
      200,
    );
    expect((await placeOf())?.name).toBe('Depot Nord');
    // Not a branch to request for; the branch it supplies orders from it.
    const destinations = (await get(s.owner.token, '/stock-requests/destinations').expect(200))
      .body as { data: { locationId: string; supplierWarehouseId: string | null }[] };
    expect(destinations.data.map((d) => d.locationId)).not.toContain(depot.locationId);
    expect(
      destinations.data.find((d) => d.locationId === branchLocation)?.supplierWarehouseId,
    ).toBe(depot.id);
  });

  describe('overview (ADR 0112)', () => {
    const day = (daysAgo: number) =>
      new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
    const overview = async (token: string, query = '') =>
      requestsOverviewResponseSchema.parse(
        (
          await get(token, `/stock-requests/overview?from=${day(29)}&to=${day(-1)}${query}`).expect(
            200,
          )
        ).body,
      );

    async function ordered() {
      const s = await setup();
      const ask = async (lines: { itemId: string; quantity: string }[]) =>
        stockRequestSchema.parse(
          (
            await post(s.branchUser.token, '/stock-requests', {
              fromWarehouseId: s.main,
              toWarehouseId: s.branch,
              lines,
            }).expect(201)
          ).body,
        );
      const ok = async (token: string, path: string, body: object = {}) => {
        const response = await post(token, path, body);
        expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
      };
      // Received: all of the rice, half of the oil.
      const done = await ask([
        { itemId: s.rice, quantity: '3' },
        { itemId: s.oil, quantity: '2' },
      ]);
      const lines = done.lines.map((l) => ({ lineId: l.id, quantity: String(Number(l.quantity)) }));
      await ok(s.owner.token, `/stock-requests/${done.id}/approve`, { lines });
      await ok(s.lager.token, `/stock-requests/${done.id}/pack`, { lines });
      await ok(s.branchUser.token, `/stock-requests/${done.id}/receive`, {
        lines: done.lines.map((l) => ({
          lineId: l.id,
          quantity: l.itemId === s.oil ? '1' : '3',
        })),
      });
      // Waiting, and one that doesn't count.
      await ask([{ itemId: s.rice, quantity: '4' }]);
      const refused = await ask([{ itemId: s.oil, quantity: '1' }]);
      await ok(s.owner.token, `/stock-requests/${refused.id}/reject`);
      return { ...s, done };
    }

    it('counts orders, goods at cost, arrival, completeness, branches and products', async () => {
      const s = await ordered();
      const o = await overview(s.owner.token);
      expect(o).toMatchObject({
        waiting: 1,
        orders: 2,
        previousOrders: null,
        lines: 2,
        linesInFull: 1,
        // 3 × 2.00 + 2 × 5.00: what left, not what arrived.
        goods: { value: '16.00', withoutCost: 0 },
        bucket: 'week',
      });
      expect(o.arrivalHours).toBe(0);
      expect(o.trend.reduce((sum, c) => sum + c.orders, 0)).toBe(2);
      expect(o.branches[0]).toMatchObject({
        locationId: s.org.locations[1],
        orders: 2,
        value: '16.00',
        quantity: null,
      });
      expect(o.items.map((i) => [i.name, i.orders, i.quantity])).toEqual([
        ['Rice', 2, '7.000'],
        ['Oil', 1, '2.000'],
      ]);
    });

    it('narrows to a product and a branch', async () => {
      const s = await ordered();
      const oil = await overview(s.owner.token, `&itemId=${s.oil}`);
      expect(oil).toMatchObject({ orders: 1, lines: 1, linesInFull: 0, goods: { value: '10.00' } });
      expect(oil.branches[0]).toMatchObject({ orders: 1, quantity: '2.000' });
      // The list stays, to go on to the next product.
      expect(oil.items).toHaveLength(2);
      const elsewhere = await overview(s.owner.token, `&locationId=${s.org.locations[0]}`);
      expect(elsewhere).toMatchObject({
        orders: 0,
        waiting: 0,
        goods: { value: '0.00' },
        items: [],
      });
      expect(elsewhere.branches[0]!.orders).toBe(2);
    });

    it('compares with the days before once there are orders that old', async () => {
      const s = await ordered();
      await seed.as(s.org.id, (db) =>
        db.stockRequest.update({
          where: { id: s.done.id },
          data: { createdAt: new Date(Date.now() - 40 * 86_400_000) },
        }),
      );
      expect((await overview(s.owner.token)).previousOrders).toBeNull();
      const week = requestsOverviewResponseSchema.parse(
        (
          await get(s.owner.token, `/stock-requests/overview?from=${day(6)}&to=${day(-1)}`).expect(
            200,
          )
        ).body,
      );
      expect(week).toMatchObject({ orders: 1, previousOrders: 0 });
    });

    it('is for who approves requests, of their own organization only', async () => {
      const s = await ordered();
      const path = `/stock-requests/overview?from=${day(6)}&to=${day(0)}`;
      for (const who of [s.branchUser, s.lager, s.driver]) await get(who.token, path).expect(403);
      await get(s.owner.token, '/stock-requests/overview?from=2026-01-01&to=2027-12-31').expect(
        400,
      );
      const other = await setup();
      const o = await overview(other.owner.token, `&itemId=${s.rice}`);
      expect(o).toMatchObject({ firstOrderOn: null, orders: 0, waiting: 0, items: [] });
      expect(o.branches.every((b) => b.orders === 0)).toBe(true);
      expect(o.branches.map((b) => b.locationId)).not.toContain(s.org.locations[1]);
    });

    it('hints at a quiet branch, products running out and stock nobody orders (ADR 0113)', async () => {
      const s = await ordered();
      const hints = async (token: string) =>
        requestsHintsResponseSchema.parse(
          (await get(token, '/stock-requests/hints').expect(200)).body,
        );
      // Too young to tell anything.
      expect(await hints(s.owner.token)).toEqual({
        quietBranches: [],
        runningOut: { count: 0, items: [] },
        outOfStock: { count: 0, items: [] },
        notOrdered: null,
      });
      const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
      await seed.as(s.org.id, async (db) => {
        const all = await db.stockRequest.findMany({ select: { id: true } });
        for (const { id } of all) {
          await db.stockRequest.update({ where: { id }, data: { createdAt: ago(40) } });
        }
        const from = {
          tenantId: s.org.id,
          locationId: s.org.locations[1],
          fromWarehouseId: s.main,
        };
        await db.stockRequest.createMany({
          data: [36, 32, 28, 24].map((days) => ({
            ...from,
            number: `OLD-${days}`,
            fromLocationId: s.org.locations[0],
            requestedByUserId: s.owner.userId,
            createdAt: ago(days),
          })),
        });
        const again = await db.stockRequest.findFirstOrThrow({ where: { number: 'OLD-24' } });
        await db.stockRequestLine.create({
          data: { tenantId: s.org.id, requestId: again.id, itemId: s.rice, quantity: '4' },
        });
        await db.stockItem.updateMany({ data: { createdAt: ago(60) } });
      });
      // A second time out, so there is a speed: 3 + 4 of 10 in 28 days, 3 left.
      await post(s.owner.token, '/inventory/transfers', {
        fromWarehouseId: s.main,
        toWarehouseId: s.branch,
        lines: [{ itemId: s.oil, quantity: '1' }],
      }).expect(201);
      const before = await hints(s.owner.token);
      expect(before.quietBranches).toEqual([
        {
          locationId: s.org.locations[1],
          name: expect.any(String) as string,
          daysSince: 24,
          usualDays: 4,
        },
      ]);
      // Once to a branch is no speed, and a move between warehouses is no demand.
      expect(before.runningOut.count).toBe(0);
      // 4 − 2 − 1 oil at 5.00; the rice was asked for 24 days ago.
      expect(before.notOrdered).toMatchObject({ days: 30, count: 1, value: '5.00' });
      expect(before.notOrdered!.items.map((i) => i.name)).toEqual(['Oil']);

      const more = stockRequestSchema.parse(
        (
          await post(s.branchUser.token, '/stock-requests', {
            fromWarehouseId: s.main,
            toWarehouseId: s.branch,
            lines: [{ itemId: s.rice, quantity: '6' }],
          }).expect(201)
        ).body,
      );
      const lines = more.lines.map((l) => ({ lineId: l.id, quantity: '6' }));
      await post(s.owner.token, `/stock-requests/${more.id}/approve`, { lines });
      await post(s.lager.token, `/stock-requests/${more.id}/pack`, { lines });
      const after = await hints(s.owner.token);
      expect(after.quietBranches).toEqual([]);
      // 1 left, 9 gone in 28 days: 3 days.
      expect(after.runningOut).toEqual({
        count: 1,
        items: [{ itemId: s.rice, name: 'Rice', unit: 'pc', quantity: '1.000', daysLeft: 3 }],
      });
      expect(after.outOfStock.count).toBe(0);
      // The last one leaves too: gone, no longer running out.
      await post(s.owner.token, '/inventory/adjustments', {
        warehouseId: s.main,
        reason: 'breakage',
        lines: [{ itemId: s.rice, quantity: '-1' }],
      }).expect(201);
      const empty = await hints(s.owner.token);
      expect(empty.runningOut.count).toBe(0);
      expect(empty.outOfStock).toEqual({
        count: 1,
        items: [{ itemId: s.rice, name: 'Rice', unit: 'pc', quantity: '0.000', times: 2 }],
      });
      for (const who of [s.branchUser, s.lager, s.driver]) {
        await get(who.token, '/stock-requests/hints').expect(403);
      }
      const other = await setup();
      expect((await hints(other.owner.token)).runningOut.count).toBe(0);
    });
  });
});
