import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  availabilityResponseSchema,
  diningTableSchema,
  pricesResponseSchema,
  productCategorySchema,
  productSchema,
  publicMenuSchema,
  type SystemRole,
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

/** docs/modules/catalog.md → Sold out; Allergens and additives (ADR 0049 §4, ADR 0097). */
describe('catalog availability and allergens', () => {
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
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });
  const post = (token: string, path: string, body: object = {}, key = uuidv7()) =>
    withIdempotencyKey(
      request(server).post(`/api/v1${path}`).auth(token, { type: 'bearer' }),
      key,
    ).send(body);
  const patch = (token: string, path: string, body: object) =>
    withIdempotencyKey(
      request(server).patch(`/api/v1${path}`).auth(token, { type: 'bearer' }),
    ).send(body);

  async function restaurant() {
    const org = await seed.org('Bistro');
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await memberToken(org, 'owner');
    const food = productCategorySchema.parse(
      (await post(owner, '/catalog/categories', { name: 'Food' }).expect(201)).body,
    );
    const product = async (name: string) =>
      productSchema.parse(
        (
          await post(owner, '/catalog/products', {
            categoryId: food.id,
            name,
            price: '6.90',
            taxRate: '7',
          }).expect(201)
        ).body,
      ).id;
    const location = org.locations[0];
    const table = diningTableSchema.parse(
      (await post(owner, '/pos/tables', { locationId: location, name: 'T1', seats: 4 }).expect(201))
        .body,
    );
    return {
      org,
      owner,
      location,
      table,
      link: `${org.id}.${table.menuCode}`,
      soup: await product('Soup'),
      fish: await product('Fish'),
    };
  }

  const set = (
    token: string,
    r: { location: string },
    productId: string,
    soldOut: boolean,
    key?: string,
  ) => post(token, '/catalog/availability', { locationId: r.location, productId, soldOut }, key);

  const guestMenu = async (link: string) =>
    publicMenuSchema
      .parse((await request(server).get(`/api/v1/public/menu/${link}`).expect(200)).body)
      .categories.flatMap((c) => c.products);

  it('marks a product sold out at one location: till, order and QR menu; then back again', async () => {
    const r = await restaurant();
    const kitchen = await memberToken(r.org, 'kitchen');
    const waiter = await memberToken(r.org, 'waiter');
    await set(kitchen, r, r.soup, true).expect(200, { productId: r.soup, soldOut: true });

    const soldOutAt = async (location: string) =>
      pricesResponseSchema
        .parse((await get(waiter, `/catalog/prices?locationId=${location}`).expect(200)).body)
        .data.filter((p) => p.soldOut)
        .map((p) => p.productId);
    expect(await soldOutAt(r.location)).toEqual([r.soup]);
    expect(await soldOutAt(r.org.locations[1])).toEqual([]);
    expect((await guestMenu(r.link)).map((p) => p.name)).toEqual(['Fish']);

    const order = () =>
      post(waiter, `/pos/tables/${r.table.id}/tickets`, {
        lines: [
          { productId: r.soup, quantity: 1 },
          { productId: r.fish, quantity: 1 },
        ],
      });
    const refused = await order().expect(409);
    expect(refused.body).toMatchObject({
      code: 'pos.product_sold_out',
      details: { productIds: [r.soup] },
    });

    await set(waiter, r, r.soup, false).expect(200);
    expect(await soldOutAt(r.location)).toEqual([]);
    await order().expect(201);
  });

  it('ends by itself with the business day', async () => {
    const r = await restaurant();
    const mark = (hours: number) =>
      seed.as(r.org.id, (db) =>
        db.soldOutMark.create({
          data: {
            tenantId: r.org.id,
            locationId: r.location,
            productId: r.soup,
            createdByUserId: uuidv7(),
            createdAt: new Date(Date.now() - hours * 3_600_000),
          },
        }),
      );
    await mark(26);
    expect((await guestMenu(r.link)).map((p) => p.name).sort()).toEqual(['Fish', 'Soup']);
    // Marking it again today works although an old mark is the latest one.
    await set(r.owner, r, r.soup, true).expect(200);
    expect((await guestMenu(r.link)).map((p) => p.name)).toEqual(['Fish']);
  });

  it('writes one mark and one audit row per change, and replays a repeated key', async () => {
    const r = await restaurant();
    const key = uuidv7();
    await set(r.owner, r, r.soup, true, key).expect(200);
    await set(r.owner, r, r.soup, true, key).expect(200);
    await set(r.owner, r, r.soup, true).expect(200);
    const marks = await seed.as(r.org.id, (db) => db.soldOutMark.count());
    expect(marks).toBe(1);
    const audit = await seed.as(r.org.id, (db) =>
      db.auditLog.findMany({ where: { action: 'catalog.product.availability_changed' } }),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      before: { soldOut: false },
      after: { id: r.soup, name: 'Soup', locationId: r.location, soldOut: true },
    });
  });

  it('refuses roles without the key, other locations, other organizations and unknown products', async () => {
    const r = await restaurant();
    const other = await restaurant();
    const host = await memberToken(r.org, 'host');
    await set(host, r, r.soup, true).expect(403);
    await get(host, `/catalog/availability?locationId=${r.location}`).expect(403);
    const elsewhere = await memberToken(r.org, 'waiter', [r.org.locations[1]]);
    await set(elsewhere, r, r.soup, true).expect(403);

    // Another organization's location or product does not exist here (RLS).
    const foreign = await set(r.owner, other, r.soup, true);
    expect([403, 404]).toContain(foreign.status);
    await set(r.owner, r, other.soup, true).expect(404);
    await set(r.owner, r, uuidv7(), true).expect(404);
    expect(await seed.as(r.org.id, (db) => db.soldOutMark.count())).toBe(0);
    await set(other.owner, other, other.soup, true).expect(200);
    expect(await seed.as(r.org.id, (db) => db.soldOutMark.count())).toBe(0);
  });

  it('records allergens and additives, and shows them to guests and to the kitchen', async () => {
    const r = await restaurant();
    const saved = productSchema.parse(
      (
        await patch(r.owner, `/catalog/products/${r.soup}`, {
          allergens: ['milk', 'gluten.wheat'],
          additives: ['preservative'],
          allergensChecked: true,
        }).expect(200)
      ).body,
    );
    const info = {
      allergens: ['gluten', 'gluten.wheat', 'milk'],
      additives: ['preservative'],
      allergensChecked: true,
    };
    expect(saved).toMatchObject(info);
    // Another change keeps them.
    await patch(r.owner, `/catalog/products/${r.soup}`, { price: '7.50' }).expect(200);

    const guest = await guestMenu(r.link);
    expect(guest.find((p) => p.name === 'Soup')).toMatchObject(info);
    expect(guest.find((p) => p.name === 'Fish')).toMatchObject({
      allergens: [],
      allergensChecked: false,
    });
    const kitchen = await memberToken(r.org, 'kitchen');
    const list = availabilityResponseSchema.parse(
      (await get(kitchen, `/catalog/availability?locationId=${r.location}`).expect(200)).body,
    ).data;
    expect(list.find((p) => p.productId === r.soup)).toMatchObject({ ...info, soldOut: false });

    await patch(r.owner, `/catalog/products/${r.soup}`, { allergens: ['pollen'] }).expect(400);
    const [audit] = await seed.as(r.org.id, (db) =>
      db.auditLog.findMany({
        where: { action: 'catalog.product.updated', entityId: r.soup },
        orderBy: { createdAt: 'asc' },
      }),
    );
    expect(audit).toMatchObject({
      before: { allergensChecked: false },
      after: { allergensChecked: true, allergens: info.allergens },
    });
  });
});
