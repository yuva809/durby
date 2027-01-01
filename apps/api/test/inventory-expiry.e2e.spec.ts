import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  addDays,
  expiryOptionsSchema,
  notificationListResponseSchema,
  stockItemSchema,
  stockLotListResponseSchema,
  type SystemRole,
  undatedStockListResponseSchema,
  vendorInvoiceSchema,
  warehouseSchema,
} from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ExpiryAlert } from '../src/modules/inventory';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/** docs/modules/inventory.md → Best-before dates (ADR 0110). */
describe('inventory: best-before dates and alerts', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;
  let alert: ExpiryAlert;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    server = app.getHttpServer() as App;
    seed = new RbacSeed(app);
    entitlements = app.get(EntitlementsAdmin);
    alert = app.get(ExpiryAlert);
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
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });
  const send = (
    token: string,
    method: 'post' | 'patch' | 'put',
    path: string,
    body: unknown,
    key = uuidv7(),
  ) =>
    withIdempotencyKey(
      request(server)[method](`/api/v1${path}`).auth(token, { type: 'bearer' }),
      key,
    ).send(body as object);

  async function setup() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await memberToken(org, 'owner');
    const warehouse = async (name: string) =>
      warehouseSchema.parse(
        (
          await send(owner, 'post', '/inventory/warehouses', {
            locationId: org.locations[0],
            name,
          }).expect(201)
        ).body,
      ).id;
    const main = await warehouse('Main');
    const item = async (body: object) =>
      stockItemSchema.parse((await send(owner, 'post', '/inventory/items', body).expect(201)).body);
    const milk = await item({ name: 'Milk', unit: 'box', tracksLots: true });
    const salt = await item({ name: 'Salt', unit: 'box' });
    const receive = (itemId: string, quantity: string, more: object = {}) =>
      send(owner, 'post', '/inventory/receipts', {
        warehouseId: main,
        lines: [{ itemId, quantity, unitCost: '1', ...more }],
      });
    const adjust = (lines: { itemId: string; quantity: string }[]) =>
      send(owner, 'post', '/inventory/adjustments', { warehouseId: main, reason: 'count', lines });
    const lots = async (query = '') =>
      stockLotListResponseSchema
        .parse((await get(owner, `/inventory/lots${query}`).expect(200)).body)
        .data.map((l) => [l.itemName, l.lotNumber, l.expiresOn, l.quantity]);
    const undated = async (token = owner) =>
      undatedStockListResponseSchema
        .parse((await get(token, '/inventory/stock/undated').expect(200)).body)
        .data.map((u) => [u.itemName, u.tracksLots, u.quantity]);
    const inbox = async (kind: string, token = owner) =>
      notificationListResponseSchema
        .parse((await get(token, '/notifications').expect(200)).body)
        .data.filter((n) => n.kind === kind);
    return { org, owner, main, milk, salt, item, receive, adjust, lots, undated, inbox };
  }

  const invoice = (warehouseId: string, lines: object[]) => ({
    warehouseId,
    supplier: 'Wholesaler',
    source: 'pdf',
    lines,
  });

  it('books the batches of an approved invoice as lots, in the item’s unit', async () => {
    const s = await setup();
    const unit = (
      (
        await send(s.owner, 'post', '/inventory/units', {
          name: 'Pallet',
          symbol: 'PAL',
          baseUnit: 'box',
          factor: '10',
        }).expect(201)
      ).body as { id: string }
    ).id;
    const submitted = vendorInvoiceSchema.parse(
      (
        await send(
          s.owner,
          'post',
          '/inventory/invoices',
          invoice(s.main, [
            {
              description: 'Milk',
              itemId: s.milk.id,
              unitId: unit,
              quantity: '4',
              unitCost: '30',
              lots: [
                { lotNumber: '185643', expiresOn: '2099-03-20', quantity: '3' },
                { lotNumber: '196126', expiresOn: '2099-02-23', quantity: '1' },
              ],
            },
            {
              description: 'Salt',
              itemId: s.salt.id,
              quantity: '2',
              unitCost: '1',
              lots: [{ lotNumber: 'S1', expiresOn: '2099-09-01', quantity: '2' }],
            },
          ]),
        ).expect(201)
      ).body,
    );
    expect(submitted.lines[0]).toMatchObject({
      expiresOn: '2099-02-23',
      lots: [
        { lotNumber: '196126', expiresOn: '2099-02-23', quantity: '1.000' },
        { lotNumber: '185643', expiresOn: '2099-03-20', quantity: '3.000' },
      ],
    });
    await send(s.owner, 'post', `/inventory/invoices/${submitted.id}/approve`, {}).expect(201);
    expect(await s.lots()).toEqual([
      ['Milk', '196126', '2099-02-23', '10.000'],
      ['Milk', '185643', '2099-03-20', '30.000'],
      // No lots: the warehouse keeps the date.
      ['Salt', null, '2099-09-01', '2.000'],
    ]);
  });

  it('refuses batches that do not add up to the line', async () => {
    const s = await setup();
    await send(
      s.owner,
      'post',
      '/inventory/invoices',
      invoice(s.main, [
        {
          description: 'Milk',
          itemId: s.milk.id,
          quantity: '4',
          unitCost: '1',
          lots: [{ expiresOn: '2099-03-20', quantity: '3' }],
        },
      ]),
    ).expect(400);
  });

  it('keeps the date of a corrected invoice line, also when it has none', async () => {
    const s = await setup();
    for (const lots of [[{ lotNumber: 'A', expiresOn: '2099-03-20', quantity: '4' }], null]) {
      const sent = vendorInvoiceSchema.parse(
        (
          await send(
            s.owner,
            'post',
            '/inventory/invoices',
            invoice(s.main, [
              { description: 'Milk', itemId: s.milk.id, quantity: '4', unitCost: '1', lots },
            ]),
          ).expect(201)
        ).body,
      );
      await send(s.owner, 'post', `/inventory/invoices/${sent.id}/approve`, {}).expect(201);
      await send(
        s.owner,
        'post',
        `/inventory/invoices/${sent.id}/lines/${sent.lines[0]!.id}/corrections`,
        { quantity: '5', unitCost: '1', reason: 'Counted again' },
      ).expect(201);
      expect(await s.lots()).toEqual([
        ['Milk', lots ? 'A' : null, lots ? '2099-03-20' : null, '5.000'],
      ]);
      await s.adjust([{ itemId: s.milk.id, quantity: '-5' }]).expect(201);
    }
  });

  it('dates stock that has none, all or part of it, and corrects a lot', async () => {
    const s = await setup();
    await s.receive(s.salt.id, '5').expect(201);
    await s.adjust([{ itemId: s.milk.id, quantity: '10' }]).expect(201);
    expect(await s.undated()).toEqual([
      ['Milk', true, '10.000'],
      ['Salt', false, '5.000'],
    ]);
    const body = {
      warehouseId: s.main,
      lines: [
        { itemId: s.milk.id, expiresOn: '2099-02-01', lotNumber: 'L1', quantity: '4' },
        { itemId: s.salt.id, expiresOn: '2099-05-01' },
      ],
    };
    const key = uuidv7();
    await send(s.owner, 'post', '/inventory/stock/expiry', body, key).expect(200);
    // A replay dates nothing more.
    await send(s.owner, 'post', '/inventory/stock/expiry', body, key).expect(200);
    expect(await s.undated()).toEqual([['Milk', true, '6.000']]);
    expect(await s.lots()).toEqual([
      ['Milk', 'L1', '2099-02-01', '4.000'],
      ['Salt', null, '2099-05-01', '5.000'],
      ['Milk', null, null, '6.000'],
    ]);
    // More than has no date.
    await send(s.owner, 'post', '/inventory/stock/expiry', {
      warehouseId: s.main,
      lines: [{ itemId: s.milk.id, expiresOn: '2099-02-01', quantity: '7' }],
    }).expect(409);
    const lot = stockLotListResponseSchema
      .parse((await get(s.owner, '/inventory/lots').expect(200)).body)
      .data.find((l) => l.lotNumber === 'L1')!;
    await send(s.owner, 'post', '/inventory/stock/expiry', {
      warehouseId: s.main,
      lines: [{ itemId: s.milk.id, lotId: lot.id, expiresOn: '2099-12-01', lotNumber: 'L2' }],
    }).expect(200);
    expect(await s.lots()).toContainEqual(['Milk', 'L2', '2099-12-01', '4.000']);
  });

  it('dates stock only for who adjusts it, never another organization’s', async () => {
    const s = await setup();
    await s.receive(s.salt.id, '5').expect(201);
    const other = await setup();
    expect(await other.undated()).toEqual([]);
    const line = { itemId: s.salt.id, expiresOn: '2099-05-01' };
    await send(other.owner, 'post', '/inventory/stock/expiry', {
      warehouseId: s.main,
      lines: [line],
    }).expect(404);
    await send(other.owner, 'post', '/inventory/stock/expiry', {
      warehouseId: other.main,
      lines: [line],
    }).expect(409);
    await send(other.owner, 'post', '/inventory/items/track-lots', {
      itemIds: [s.salt.id],
      tracksLots: true,
    }).expect(200, { changed: 0, kept: 0 });
    const waiter = await memberToken(s.org, 'waiter');
    await send(waiter, 'post', '/inventory/stock/expiry', {
      warehouseId: s.main,
      lines: [line],
    }).expect(403);
    expect(await s.undated()).toEqual([['Salt', false, '5.000']]);
  });

  it('turns lots on for many items at once, and off only where none hold stock', async () => {
    const s = await setup();
    await s.receive(s.salt.id, '5', { expiresOn: '2099-05-01' }).expect(201);
    const sugar = await s.item({ name: 'Sugar', unit: 'box' });
    const itemIds = [s.salt.id, sugar.id, s.milk.id];
    const track = (tracksLots: boolean) =>
      send(s.owner, 'post', '/inventory/items/track-lots', { itemIds, tracksLots });
    // Milk tracks them already.
    await track(true).expect(200, { changed: 2, kept: 0 });
    expect(await s.lots()).toEqual([['Salt', null, '2099-05-01', '5.000']]);
    await track(false).expect(200, { changed: 2, kept: 1 });
  });

  it('starts new items with the organization’s setting, unless told otherwise', async () => {
    const s = await setup();
    expect((await s.item({ name: 'Before', unit: 'box' })).tracksLots).toBe(false);
    await send(s.owner, 'put', '/settings/inventory.trackLotsByDefault', { value: true }).expect(
      200,
    );
    expect(
      expiryOptionsSchema.parse((await get(s.owner, '/inventory/expiry-options').expect(200)).body),
    ).toEqual({ trackLotsByDefault: true, alertDays: 14 });
    expect((await s.item({ name: 'After', unit: 'box' })).tracksLots).toBe(true);
    expect((await s.item({ name: 'Never', unit: 'box', tracksLots: false })).tracksLots).toBe(
      false,
    );
    const sent = vendorInvoiceSchema.parse(
      (
        await send(
          s.owner,
          'post',
          '/inventory/invoices',
          invoice(s.main, [
            {
              description: 'Oats',
              newItem: { name: 'Oats', unit: 'box' },
              quantity: '3',
              unitCost: '1',
              lots: [{ lotNumber: 'O1', expiresOn: '2099-01-01', quantity: '3' }],
            },
          ]),
        ).expect(201)
      ).body,
    );
    await send(s.owner, 'post', `/inventory/invoices/${sent.id}/approve`, {}).expect(201);
    expect(await s.lots()).toEqual([['Oats', 'O1', '2099-01-01', '3.000']]);
  });

  it('tells stock readers once when an item runs out, several of one document together', async () => {
    const s = await setup();
    const sugar = await s.item({ name: 'Sugar', unit: 'box' });
    for (const id of [s.salt.id, sugar.id]) await s.receive(id, '5').expect(201);
    await s.adjust([{ itemId: s.salt.id, quantity: '-4' }]).expect(201);
    expect(await s.inbox('out_of_stock')).toHaveLength(0);
    await s.adjust([{ itemId: s.salt.id, quantity: '-1' }]).expect(201);
    expect((await s.inbox('out_of_stock')).map((n) => n.params)).toEqual([
      { item: 'Salt', warehouse: 'Main' },
    ]);
    await s.receive(s.salt.id, '2').expect(201);
    await s
      .adjust([
        { itemId: s.salt.id, quantity: '-2' },
        { itemId: sugar.id, quantity: '-5' },
      ])
      .expect(201);
    const all = await s.inbox('out_of_stock');
    expect(all).toHaveLength(2);
    expect(all[0]!.params).toEqual({ item: 'Salt', warehouse: 'Main', more: '1' });
  });

  it('sends each warehouse’s best-before alert once a day, and none without anything to say', async () => {
    const s = await setup();
    const now = new Date('2030-06-10T07:00:00Z'); // 09:00 in Berlin
    const today = '2030-06-10';
    await send(s.owner, 'put', '/settings/timezone', { value: 'Europe/Berlin' }).expect(200);
    await s.receive(s.milk.id, '1', { expiresOn: addDays(today, 15) }).expect(201);
    expect(await alert.send(s.org.id, now)).toBe(0);
    await s.receive(s.milk.id, '1', { expiresOn: addDays(today, 14) }).expect(201);
    await s.receive(s.milk.id, '1', { expiresOn: addDays(today, -1) }).expect(201);
    await s.receive(s.salt.id, '1', { expiresOn: today }).expect(201);
    // 07:59 in Berlin: too early.
    expect(await alert.send(s.org.id, new Date('2030-06-10T05:59:00Z'))).toBe(0);
    expect(await alert.send(s.org.id, now)).toBe(1);
    expect(await alert.send(s.org.id, now)).toBe(0);
    const sent = await s.inbox('expiring_stock');
    expect(sent).toHaveLength(1);
    // Milk has an expired lot and one expiring soon; salt is good for today.
    expect(sent[0]!.params).toEqual({ warehouse: 'Main', expired: '1', soon: '2', days: '14' });
    expect(await alert.send(s.org.id, new Date('2030-06-11T07:00:00Z'))).toBe(1);
  });
});
