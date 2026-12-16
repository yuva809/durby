import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  stockItemSchema,
  stockLevelListResponseSchema,
  stockLotListResponseSchema,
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
 * docs/modules/inventory.md → Lots (ADR 0089): items that track lots keep stock per lot with a best-before date and
 * hand it out earliest date first.
 */
describe('inventory: lots', () => {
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

  async function memberToken(org: SeededOrg, role: SystemRole) {
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles[role]);
    return seed.token(userId, org.id);
  }
  const get = (token: string, path: string) =>
    request(server).get(`/api/v1/inventory${path}`).auth(token, { type: 'bearer' });
  const send = (token: string, method: 'post' | 'patch', path: string, body: unknown) =>
    withIdempotencyKey(
      request(server)[method](`/api/v1/inventory${path}`).auth(token, { type: 'bearer' }),
      uuidv7(),
    ).send(body as object);

  async function setup() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await memberToken(org, 'owner');
    const warehouse = async (name: string) =>
      warehouseSchema.parse(
        (
          await send(owner, 'post', '/warehouses', { locationId: org.locations[0], name }).expect(
            201,
          )
        ).body,
      ).id;
    const main = await warehouse('Main');
    const bar = await warehouse('Bar');
    const item = async (body: object) =>
      stockItemSchema.parse((await send(owner, 'post', '/items', body).expect(201)).body);
    const milk = await item({ name: 'Milk', unit: 'l', tracksLots: true });
    const salt = await item({ name: 'Salt', unit: 'kg' });
    return { org, owner, main, bar, milk, salt };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const lots = async (s: Setup, query = '') =>
    stockLotListResponseSchema
      .parse((await get(s.owner, `/lots${query}`).expect(200)).body)
      .data.map((l) => [l.warehouseName, l.lotNumber, l.expiresOn, l.quantity]);
  const level = async (s: Setup, warehouseId: string, name: string) =>
    stockLevelListResponseSchema
      .parse((await get(s.owner, `/stock?warehouseId=${warehouseId}`).expect(200)).body)
      .data.find((l) => l.itemName === name);

  async function twoDeliveries(s: Setup) {
    await send(s.owner, 'post', '/receipts', {
      warehouseId: s.main,
      lines: [
        {
          itemId: s.milk.id,
          quantity: '10',
          unitCost: '1',
          expiresOn: '2099-03-01',
          lotNumber: 'B2',
        },
      ],
    }).expect(201);
    await send(s.owner, 'post', '/receipts', {
      warehouseId: s.main,
      lines: [
        {
          itemId: s.milk.id,
          quantity: '6',
          unitCost: '1',
          expiresOn: '2099-02-01',
          lotNumber: 'A1',
        },
      ],
    }).expect(201);
  }

  it('keeps a lot per delivery and needs a best-before date for it', async () => {
    const s = await setup();
    expect(s.milk.tracksLots).toBe(true);
    await send(s.owner, 'post', '/receipts', {
      warehouseId: s.main,
      lines: [{ itemId: s.milk.id, quantity: '1', unitCost: '1' }],
    }).expect(400);
    await twoDeliveries(s);
    // The same lot again adds up.
    await send(s.owner, 'post', '/receipts', {
      warehouseId: s.main,
      lines: [
        {
          itemId: s.milk.id,
          quantity: '2',
          unitCost: '1',
          expiresOn: '2099-03-01',
          lotNumber: 'B2',
        },
      ],
    }).expect(201);
    expect(await lots(s)).toEqual([
      ['Main', 'A1', '2099-02-01', '6.000'],
      ['Main', 'B2', '2099-03-01', '12.000'],
    ]);
    expect(await level(s, s.main, 'Milk')).toMatchObject({
      quantity: '18.000',
      expiresOn: '2099-02-01',
    });
    // Items without lots are unchanged.
    await send(s.owner, 'post', '/receipts', {
      warehouseId: s.main,
      lines: [{ itemId: s.salt.id, quantity: '5', unitCost: '1' }],
    }).expect(201);
    expect((await lots(s)).length).toBe(2);
  });

  it('takes the earliest best-before first, and books past the lots without one', async () => {
    const s = await setup();
    await twoDeliveries(s);
    await send(s.owner, 'post', '/adjustments', {
      warehouseId: s.main,
      reason: 'waste',
      lines: [{ itemId: s.milk.id, quantity: '-8' }],
    }).expect(201);
    expect(await lots(s)).toEqual([['Main', 'B2', '2099-03-01', '8.000']]);
    expect(await level(s, s.main, 'Milk')).toMatchObject({
      quantity: '8.000',
      expiresOn: '2099-03-01',
    });
  });

  it('moves lots with a transfer', async () => {
    const s = await setup();
    await twoDeliveries(s);
    await send(s.owner, 'post', '/transfers', {
      fromWarehouseId: s.main,
      toWarehouseId: s.bar,
      lines: [{ itemId: s.milk.id, quantity: '7' }],
    }).expect(201);
    expect(await lots(s)).toEqual([
      ['Bar', 'A1', '2099-02-01', '6.000'],
      // Same date: the older lot first.
      ['Main', 'B2', '2099-03-01', '9.000'],
      ['Bar', 'B2', '2099-03-01', '1.000'],
    ]);
    expect(await level(s, s.bar, 'Milk')).toMatchObject({ expiresOn: '2099-02-01' });
  });

  it('lists what expires soon', async () => {
    const s = await setup();
    const soon = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    await send(s.owner, 'post', '/receipts', {
      warehouseId: s.main,
      lines: [{ itemId: s.milk.id, quantity: '2', unitCost: '1', expiresOn: soon }],
    }).expect(201);
    await twoDeliveries(s);
    expect(await lots(s, '?expiringWithinDays=7')).toEqual([['Main', null, soon, '2.000']]);
    expect((await lots(s, `?warehouseId=${s.bar}`)).length).toBe(0);
  });

  it('turns lots on with the stock there and off only when nothing is in lots', async () => {
    const s = await setup();
    await send(s.owner, 'post', '/receipts', {
      warehouseId: s.main,
      lines: [{ itemId: s.salt.id, quantity: '5', unitCost: '1', expiresOn: '2099-05-01' }],
    }).expect(201);
    await send(s.owner, 'patch', `/items/${s.salt.id}`, { tracksLots: true }).expect(200);
    expect(await lots(s)).toEqual([['Main', null, '2099-05-01', '5.000']]);
    await send(s.owner, 'patch', `/items/${s.salt.id}`, { tracksLots: false }).expect(409);
    await send(s.owner, 'post', '/adjustments', {
      warehouseId: s.main,
      reason: 'waste',
      lines: [{ itemId: s.salt.id, quantity: '-5' }],
    }).expect(201);
    await send(s.owner, 'patch', `/items/${s.salt.id}`, { tracksLots: false }).expect(200);
  });

  it('shows lots to those who read stock only', async () => {
    const s = await setup();
    const waiter = await memberToken(s.org, 'waiter');
    await get(waiter, '/lots').expect(403);
  });
});
