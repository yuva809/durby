import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billSchema,
  diningTableSchema,
  productCategorySchema,
  productSchema,
  profitReportResponseSchema,
  reservationsReportResponseSchema,
  salesCategoriesResponseSchema,
  salesHoursResponseSchema,
  salesItemsResponseSchema,
  reportPlacesResponseSchema,
  salesSummaryResponseSchema,
  sendTicketResponseSchema,
  type SystemRole,
  tablesReportResponseSchema,
  tipsReportResponseSchema,
} from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ReportsService } from '../src/modules/reports/reports.service';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/** docs/modules/reports.md: figures from facts at fixed times, at a fixed now: Tuesday 24 Nov 2026, 18:00 in Berlin. */
const NOW = new Date('2026-11-24T17:00:00Z');

describe('/api/v1/reports', () => {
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
    // Only the reports' clock: sign-in keeps the real one.
    Object.assign(app.get(ReportsService), { clock: { now: () => NOW } });
  });

  afterAll(async () => {
    await app.close();
  });

  const get = (token: string, path: string) =>
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });
  const post = (token: string, path: string, body: object = {}) =>
    withIdempotencyKey(
      request(server).post(`/api/v1${path}`).auth(token, { type: 'bearer' }),
      uuidv7(),
    ).send(body);
  const codeOf = (res: { body: unknown }) => (res.body as { code: string }).code;

  async function member(org: SeededOrg, role: SystemRole, locations?: string[]) {
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles[role], locations ? { locations } : {});
    return seed.token(userId, org.id);
  }

  async function setup() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await member(org, 'owner');
    const [here, there] = org.locations;
    const category = async (name: string) =>
      productCategorySchema.parse(
        (await post(owner, '/catalog/categories', { name }).expect(201)).body,
      ).id;
    const product = async (categoryId: string, name: string) =>
      productSchema.parse(
        (
          await post(owner, '/catalog/products', {
            categoryId,
            name,
            price: '5.00',
            taxRate: '7',
          }).expect(201)
        ).body,
      ).id;
    const table = async (locationId: string, name: string) =>
      diningTableSchema.parse(
        (await post(owner, '/pos/tables', { locationId, name, seats: 4 }).expect(201)).body,
      ).id;
    const food = await category('Food');
    const drinks = await category('Drinks');
    return {
      org,
      owner,
      here,
      there,
      food,
      drinks,
      soup: await product(food, 'Soup'),
      steak: await product(food, 'Steak'),
      cola: await product(drinks, 'Cola'),
      t1: await table(here, 'T1'),
      t2: await table(here, 'T2'),
      far: await table(there, 'F1'),
    };
  }

  /** One order with its lines, all sent at `at`. */
  async function order(
    org: SeededOrg,
    locationId: string,
    at: string,
    lines: [productId: string, quantity: number, gross: string][],
    extra: {
      rounds?: number;
      tableId?: string;
      closedAt?: string;
      mergedAway?: boolean;
    } = {},
  ) {
    const orderId = uuidv7();
    await seed.as(org.id, async (db) => {
      await db.reportOrderFact.create({
        data: {
          tenantId: org.id,
          locationId,
          orderId,
          tableId: extra.tableId ?? uuidv7(),
          openedAt: new Date(at),
          closedAt: extra.closedAt ? new Date(extra.closedAt) : null,
          mergedAway: extra.mergedAway ?? false,
          rounds: extra.rounds ?? 1,
          firstSentAt: lines.length > 0 ? new Date(at) : null,
        },
      });
      if (lines.length > 0) {
        await db.reportLineFact.createMany({
          data: lines.map(([productId, quantity, gross]) => ({
            tenantId: org.id,
            locationId,
            orderId,
            lineId: uuidv7(),
            productId,
            quantity,
            gross,
            sentAt: new Date(at),
          })),
        });
      }
    });
  }

  const period = '?from=2026-11-24&to=2026-11-24';
  const summary = async (token: string, query = period) =>
    salesSummaryResponseSchema.parse(
      (await get(token, `/reports/sales/summary${query}`).expect(200)).body,
    );

  it('cards compare with the same weekday; a day starts at 04:00 of the location', async () => {
    const s = await setup();
    const sold = (at: string, gross: string) => order(s.org, s.here, at, [[s.soup, 1, gross]]);
    await sold('2026-11-24T10:00:00Z', '30.00'); // today
    await sold('2026-11-24T02:59:59Z', '7.00'); // 03:59 in Berlin: still Monday, yesterday
    await sold('2026-11-24T03:00:00Z', '10.00'); // 04:00: today
    await sold('2026-11-24T17:00:00Z', '99.00'); // not yet (the end is excluded)
    await sold('2026-11-23T12:00:00Z', '50.00'); // yesterday, Monday
    await sold('2026-11-17T12:00:00Z', '20.00'); // last Tuesday, before 18:00
    await sold('2026-11-17T18:00:00Z', '500.00'); // last Tuesday, after 18:00
    await sold('2026-11-16T12:00:00Z', '60.00'); // last Monday

    const res = await summary(s.owner);
    expect(res.currency).toBe('EUR');
    const card = (key: string) => res.cards.find((c) => c.key === key);
    expect(card('today')).toEqual({
      key: 'today',
      figures: { gross: '40.00', items: 2, orders: 2, averageOrder: '20.00' },
      compare: { gross: '20.00', items: 1, orders: 1, averageOrder: '20.00' },
      changePercent: '100.0',
    });
    expect(card('yesterday')).toMatchObject({
      figures: { gross: '57.00', orders: 2 },
      compare: { gross: '60.00', orders: 1 },
      changePercent: '-5.0',
    });
    // Monday and Tuesday so far against last week's up to Tuesday 18:00: 97 against 80.
    expect(card('week')).toMatchObject({
      figures: { gross: '97.00', orders: 4 },
      compare: { gross: '80.00', orders: 2 },
      changePercent: '21.3',
    });
    // The whole business day, also what comes after now.
    expect(res.period).toMatchObject({ gross: '139.00', orders: 3 });
  });

  it('has no change without anything to compare with', async () => {
    const s = await setup();
    await order(s.org, s.here, '2026-11-24T10:00:00Z', [[s.soup, 1, '5.00']]);
    const res = await summary(s.owner);
    expect(res.cards.map((c) => c.changePercent)).toEqual([null, null, null]);
    expect((await summary(s.owner, '?from=2026-01-01&to=2026-01-31')).period).toEqual({
      gross: '0.00',
      items: 0,
      orders: 0,
      averageOrder: null,
      secondRoundOrders: 0,
      secondRoundRate: null,
    });
  });

  it('counts second rounds', async () => {
    const s = await setup();
    const at = '2026-11-24T10:00:00Z';
    await order(s.org, s.here, at, [[s.soup, 1, '5.00']], { rounds: 1 });
    await order(s.org, s.here, at, [[s.soup, 1, '5.00']], { rounds: 2 });
    await order(s.org, s.here, at, [[s.soup, 1, '5.00']], { rounds: 3 });
    await order(s.org, s.here, at, [], { rounds: 0 }); // everything voided: no order
    expect((await summary(s.owner)).period).toMatchObject({
      orders: 3,
      secondRoundOrders: 2,
      secondRoundRate: '66.7',
    });
  });

  it('each location counts by its own day start and zone', async () => {
    const s = await setup();
    await withIdempotencyKey(
      request(server)
        .put(`/api/v1/settings/timezone?locationId=${s.there}`)
        .auth(s.owner, { type: 'bearer' }),
      uuidv7(),
    )
      .send({ value: 'America/New_York' })
      .expect(200);
    // 08:30 UTC on the 24th: 09:30 in Berlin (the 24th), 03:30 in New York (still the 23rd).
    await order(s.org, s.here, '2026-11-24T08:30:00Z', [[s.soup, 1, '1.00']]);
    await order(s.org, s.there, '2026-11-24T08:30:00Z', [[s.soup, 1, '2.00']]);
    expect((await summary(s.owner)).period.gross).toBe('1.00');
    expect((await summary(s.owner, '?from=2026-11-23&to=2026-11-23')).period.gross).toBe('2.00');
    const hours = salesHoursResponseSchema.parse(
      (await get(s.owner, '/reports/sales/hours?from=2026-11-23&to=2026-11-24').expect(200)).body,
    );
    expect(hours.data.filter((h) => h.items > 0)).toEqual([
      { hour: 3, gross: '2.00', items: 1, orders: 1 },
      { hour: 9, gross: '1.00', items: 1, orders: 1 },
    ]);
  });

  it('lists hours, items and categories', async () => {
    const s = await setup();
    await order(s.org, s.here, '2026-11-24T11:10:00Z', [
      [s.soup, 3, '15.00'],
      [s.cola, 1, '5.00'],
    ]);
    await order(s.org, s.there, '2026-11-24T11:50:00Z', [[s.steak, 1, '20.00']]);
    const hours = salesHoursResponseSchema.parse(
      (await get(s.owner, `/reports/sales/hours${period}`).expect(200)).body,
    );
    expect(hours.data).toHaveLength(24);
    expect(hours.data[12]).toEqual({ hour: 12, gross: '40.00', items: 5, orders: 2 });
    expect(hours.data[13]).toEqual({ hour: 13, gross: '0.00', items: 0, orders: 0 });

    const items = salesItemsResponseSchema.parse(
      (await get(s.owner, `/reports/sales/items${period}`).expect(200)).body,
    );
    expect(items.data.map((i) => [i.name, i.categoryName, i.quantity, i.gross])).toEqual([
      ['Soup', 'Food', 3, '15.00'],
      ['Steak', 'Food', 1, '20.00'],
      ['Cola', 'Drinks', 1, '5.00'],
    ]);
    const categories = salesCategoriesResponseSchema.parse(
      (await get(s.owner, `/reports/sales/categories${period}`).expect(200)).body,
    );
    expect(categories.data).toEqual([
      { categoryId: s.food, name: 'Food', quantity: 4, gross: '35.00', share: '87.5' },
      { categoryId: s.drinks, name: 'Drinks', quantity: 1, gross: '5.00', share: '12.5' },
    ]);
    // One location only.
    const one = salesItemsResponseSchema.parse(
      (await get(s.owner, `/reports/sales/items${period}&locationId=${s.there}`).expect(200)).body,
    );
    expect(one.data.map((i) => i.name)).toEqual(['Steak']);
  });

  it('shows table times without merged orders, and the tables open now', async () => {
    const s = await setup();
    const closed = (tableId: string, minutes: number, extra = {}) =>
      order(s.org, s.here, '2026-11-24T11:00:00Z', [[s.soup, 1, '5.00']], {
        tableId,
        closedAt: new Date(Date.UTC(2026, 10, 24, 11, minutes)).toISOString(),
        ...extra,
      });
    await closed(s.t1, 30);
    await closed(s.t1, 60);
    await closed(s.t2, 90);
    await closed(s.t2, 5, { mergedAway: true });
    const opened = sendTicketResponseSchema.parse(
      (
        await post(s.owner, `/pos/tables/${s.t1}/tickets`, {
          lines: [{ productId: s.soup, quantity: 1 }],
          covers: 2,
        }).expect(201)
      ).body,
    ).order;
    const res = tablesReportResponseSchema.parse(
      (await get(s.owner, `/reports/tables${period}`).expect(200)).body,
    );
    expect(res).toMatchObject({ orders: 3, averageMinutes: 60 });
    expect(res.tables.map((t) => [t.name, t.orders, t.averageMinutes])).toEqual([
      ['T2', 1, 90],
      ['T1', 2, 45],
    ]);
    expect(res.open).toEqual([
      { tableId: s.t1, locationId: s.here, name: 'T1', openedAt: opened.openedAt, covers: 2 },
    ]);
  });

  it('reports covers, no-shows and turn times', async () => {
    const s = await setup();
    const booking = (
      partySize: number,
      status: 'seated' | 'finished' | 'no_show' | 'cancelled' | 'declined' | 'booked',
      source: 'staff' | 'online' | 'walk_in' = 'staff',
      minutes?: number,
    ) =>
      seed.as(s.org.id, (db) =>
        db.reportReservationFact.create({
          data: {
            tenantId: s.org.id,
            locationId: s.here,
            reservationId: uuidv7(),
            startsAt: new Date('2026-11-24T18:00:00Z'),
            status,
            source,
            partySize,
            seatedAt: minutes === undefined ? null : new Date('2026-11-24T18:00:00Z'),
            finishedAt:
              minutes === undefined ? null : new Date(Date.UTC(2026, 10, 24, 18, minutes)),
          },
        }),
      );
    await booking(2, 'finished', 'staff', 60);
    await booking(2, 'finished', 'online', 90);
    await booking(5, 'finished', 'walk_in', 120);
    await booking(4, 'seated');
    await booking(3, 'no_show', 'online');
    await booking(9, 'cancelled');
    await booking(9, 'declined');
    await booking(9, 'booked');
    const res = reservationsReportResponseSchema.parse(
      (await get(s.owner, `/reports/reservations${period}`).expect(200)).body,
    );
    expect(res).toEqual({
      covers: 13,
      walkInCovers: 5,
      kept: 3,
      noShows: 1,
      noShowRate: '25.0',
      turnMinutes: 90,
      turnTimes: [
        { min: 1, max: 2, bookings: 2, minutes: 75 },
        { min: 3, max: 4, bookings: 0, minutes: null },
        { min: 5, max: 6, bookings: 1, minutes: 120 },
        { min: 7, max: null, bookings: 0, minutes: null },
      ],
    });
  });

  const PATHS = [
    '/reports/sales/summary',
    '/reports/sales/hours',
    '/reports/sales/items',
    '/reports/sales/categories',
    '/reports/tables',
    '/reports/reservations',
  ];

  it("lists the caller's locations for each tab, each with its business day now", async () => {
    const s = await setup();
    await withIdempotencyKey(
      request(server)
        .put(`/api/v1/settings/timezone?locationId=${s.there}`)
        .auth(s.owner, { type: 'bearer' }),
      uuidv7(),
    )
      .send({ value: 'America/New_York' })
      .expect(200);
    const places = async (token: string, kind = 'sales') =>
      reportPlacesResponseSchema.parse(
        (await get(token, `/reports/${kind}/places`).expect(200)).body,
      );
    // 17:00 UTC on the 24th: Berlin is on the 24th; New York (12:00) too.
    const all = await places(s.owner);
    expect(all).toMatchObject({ currency: 'EUR', asOf: NOW.toISOString() });
    expect(all.locale).not.toBe('');
    expect(all.places.map((p) => p.today)).toEqual(['2026-11-24', '2026-11-24']);
    expect(new Set(all.places.map((p) => p.locationId))).toEqual(new Set([s.here, s.there]));
    // A manager of one branch is offered that one only, on both tabs.
    const limited = await member(s.org, 'manager', [s.there]);
    for (const kind of ['sales', 'reservations'])
      expect((await places(limited, kind)).places.map((p) => p.locationId)).toEqual([s.there]);
    for (const role of ['staff', 'waiter'] as const)
      await get(await member(s.org, role), '/reports/sales/places').expect(403);
    // Another organization sees none of these.
    const other = await setup();
    const theirs = (await places(other.owner)).places.map((p) => p.locationId);
    expect(theirs).not.toContain(s.here);
    expect(theirs).not.toContain(s.there);
  });

  it('a business day starts at the location\'s hour: before it, "today" is still yesterday', async () => {
    const s = await setup();
    // NOW is 17:00 UTC = 07:00 in Honolulu; with the day starting at 08:00 it is still the 23rd there.
    for (const [key, value] of [
      ['timezone', 'Pacific/Honolulu'],
      ['reports.dayStartsAt', '08:00'],
    ] as const)
      await withIdempotencyKey(
        request(server)
          .put(`/api/v1/settings/${key}?locationId=${s.here}`)
          .auth(s.owner, { type: 'bearer' }),
        uuidv7(),
      )
        .send({ value })
        .expect(200);
    const res = reportPlacesResponseSchema.parse(
      (await get(s.owner, '/reports/sales/places').expect(200)).body,
    );
    const today = new Map(res.places.map((p) => [p.locationId, p.today]));
    expect(today.get(s.here)).toBe('2026-11-23');
    expect(today.get(s.there)).toBe('2026-11-24');
  });

  it('keeps the sales of a product gone from the catalog, so the lists add up', async () => {
    const s = await setup();
    await order(s.org, s.here, '2026-11-24T11:10:00Z', [
      [s.soup, 2, '10.00'],
      [s.cola, 1, '5.00'],
    ]);
    await seed.as(s.org.id, (db) => db.product.delete({ where: { id: s.cola } }));
    const items = salesItemsResponseSchema.parse(
      (await get(s.owner, `/reports/sales/items${period}`).expect(200)).body,
    );
    expect(items.data.map((i) => [i.name, i.categoryName, i.gross])).toEqual([
      ['Soup', 'Food', '10.00'],
      [null, null, '5.00'],
    ]);
    const categories = salesCategoriesResponseSchema.parse(
      (await get(s.owner, `/reports/sales/categories${period}`).expect(200)).body,
    );
    expect(categories.data).toEqual([
      { categoryId: s.food, name: 'Food', quantity: 2, gross: '10.00', share: '66.7' },
      { categoryId: null, name: null, quantity: 1, gross: '5.00', share: '33.3' },
    ]);
  });

  it('limits a manager to their locations and refuses everyone else', async () => {
    const s = await setup();
    await order(s.org, s.here, '2026-11-24T10:00:00Z', [[s.soup, 1, '1.00']]);
    await order(s.org, s.there, '2026-11-24T10:00:00Z', [[s.soup, 1, '2.00']]);
    const limited = await member(s.org, 'manager', [s.there]);
    expect((await summary(limited)).period.gross).toBe('2.00');
    expect((await summary(await member(s.org, 'manager'))).period.gross).toBe('3.00');
    for (const path of PATHS) {
      expect(codeOf(await get(limited, `${path}${period}&locationId=${s.here}`).expect(404))).toBe(
        'reports.location_not_found',
      );
      await get(limited, `${path}${period}&locationId=${uuidv7()}`).expect(404);
    }
    for (const role of ['staff', 'waiter', 'cashier', 'host', 'kitchen', 'bar'] as const) {
      const token = await member(s.org, role);
      for (const path of PATHS) await get(token, `${path}${period}`).expect(403);
    }
  });

  it('shows another organization nothing', async () => {
    const s = await setup();
    const other = await setup();
    await order(s.org, s.here, '2026-11-24T10:00:00Z', [[s.soup, 1, '1.00']]);
    expect((await summary(other.owner)).period.gross).toBe('0.00');
    const items = salesItemsResponseSchema.parse(
      (await get(other.owner, `/reports/sales/items${period}`).expect(200)).body,
    );
    expect(items.data).toEqual([]);
    await get(other.owner, `/reports/sales/summary${period}&locationId=${s.here}`).expect(404);
  });

  it('needs reports, and the till or reservations for its parts', async () => {
    const s = await setup();
    const off = (feature: string) =>
      entitlements.setOverride(s.org.id, feature, false, undefined, 'cli.entitlements');
    await off('reservations');
    await get(s.owner, `/reports/reservations${period}`).expect(403);
    await get(s.owner, `/reports/tables${period}`).expect(200);
    await off('reports');
    for (const path of PATHS) {
      expect(codeOf(await get(s.owner, `${path}${period}`).expect(403))).toBe(
        'entitlements.feature_disabled',
      );
    }
  });

  describe('profit (ADR 0107)', () => {
    /** One sold line with its net, and what inventory booked for it: [portions, cost] per ticket. */
    async function line(
      org: SeededOrg,
      locationId: string,
      at: string,
      productId: string,
      quantity: number,
      net: string | null,
      booked: [portions: number, cost: string][] = [],
    ) {
      const lineId = uuidv7();
      await seed.as(org.id, async (db) => {
        await db.reportLineFact.create({
          data: {
            tenantId: org.id,
            locationId,
            orderId: uuidv7(),
            lineId,
            productId,
            quantity,
            gross: '1.00',
            net,
            sentAt: new Date(at),
          },
        });
        for (const [portions, cost] of booked) {
          await db.stockConsumptionLine.create({
            data: {
              tenantId: org.id,
              ticketId: uuidv7(),
              lineId,
              productId,
              quantity: portions,
              cost,
            },
          });
        }
      });
    }
    const week = '?from=2026-11-23&to=2026-11-24';
    const profit = async (token: string, query = week) =>
      profitReportResponseSchema.parse(
        (await get(token, `/reports/profit${query}`).expect(200)).body,
      );

    async function sold() {
      const s = await setup();
      // Tuesday: 2 soups at 1.50 a portion, its void booked back; a steak without a recipe.
      await line(s.org, s.here, '2026-11-24T10:00:00Z', s.soup, 2, '9.35', [
        [2, '3.0000'],
        [-1, '-1.5000'],
      ]);
      await line(s.org, s.here, '2026-11-24T11:00:00Z', s.steak, 1, '20.00');
      // Monday: 4 colas sent at 0.50 each, one voided, so 3 still sold.
      await line(s.org, s.here, '2026-11-23T12:00:00Z', s.cola, 3, '6.00', [[4, '2.0000']]);
      // The other location: a soup on Tuesday.
      await line(s.org, s.there, '2026-11-24T12:00:00Z', s.soup, 1, '4.67', [[1, '1.5000']]);
      // Projected before net was kept: left out until a rebuild.
      await line(s.org, s.here, '2026-11-24T13:00:00Z', s.soup, 1, null, [[1, '1.5000']]);
      return s;
    }

    it('sets net sales against the cost booked when sold, per business day and dish', async () => {
      const s = await sold();
      const res = await profit(s.owner);
      expect(res.currency).toBe('EUR');
      expect(res.targetCostPercent).toBe(30);
      expect(res.totals).toEqual({
        net: '40.02',
        costedNet: '20.02',
        uncostedNet: '20.00',
        cost: '6.00',
        profit: '14.02',
        costPercent: '30.0',
      });
      expect(res.days).toEqual([
        {
          day: '2026-11-23',
          net: '6.00',
          costedNet: '6.00',
          uncostedNet: '0.00',
          cost: '1.50',
          profit: '4.50',
          costPercent: '25.0',
        },
        {
          day: '2026-11-24',
          net: '34.02',
          costedNet: '14.02',
          uncostedNet: '20.00',
          cost: '4.50',
          profit: '9.52',
          costPercent: '32.1',
        },
      ]);
      // Soup's cost is 32.1 % of its sales, above the 30 % target; cola's 25 % is not.
      expect(
        res.dishes.map((d) => [d.name, d.quantity, d.costPerPortion, d.profit, d.aboveTarget]),
      ).toEqual([
        ['Soup', 3, '1.50', '9.52', true],
        ['Cola', 3, '0.50', '4.50', false],
        // No recipe: listed last, out of the margin.
        ['Steak', 1, null, '0.00', false],
      ]);
      expect(res.dishes[2]).toMatchObject({ net: '20.00', costedNet: '0.00', costPercent: null });
    });

    it("shows a branch manager only their branch's dishes", async () => {
      const s = await sold();
      const manager = await member(s.org, 'manager', [s.here]);
      const res = await profit(manager);
      expect(res.totals.net).toBe('35.35');
      expect(res.dishes.find((d) => d.name === 'Soup')?.quantity).toBe(2);
      await get(manager, `/reports/profit${week}&locationId=${s.there}`).expect(404);
      const places = reportPlacesResponseSchema.parse(
        (await get(manager, '/reports/profit/places').expect(200)).body,
      );
      expect(places.places.map((p) => p.locationId)).toEqual([s.here]);
    });

    it("never shows another organization's profit", async () => {
      const s = await sold();
      const other = await setup();
      const res = await profit(other.owner);
      expect(res.totals.net).toBe('0.00');
      expect(res.dishes).toEqual([]);
      await get(other.owner, `/reports/profit${week}&locationId=${s.here}`).expect(404);
    });

    it('needs inventory and the profit permission', async () => {
      const s = await setup();
      const staff = await member(s.org, 'staff');
      await get(staff, `/reports/profit${week}`).expect(403);
      await get(staff, '/reports/profit/places').expect(403);
      await entitlements.setOverride(s.org.id, 'inventory', false, undefined, 'cli.entitlements');
      expect(codeOf(await get(s.owner, `/reports/profit${week}`).expect(403))).toBe(
        'entitlements.feature_disabled',
      );
    });
  });

  describe('tips (ADR 0108)', () => {
    /** Two named people, and a billed guest check at each location for the receipts to point at. */
    async function till() {
      const s = await setup();
      const person = async (displayName: string) => {
        const userId = await seed.user();
        await seed.member(s.org.id, userId, s.org.roles.staff);
        await seed.as(s.org.id, (db) =>
          db.membership.updateMany({ where: { userId }, data: { displayName } }),
        );
        return userId;
      };
      const check = async (tableId: string) => {
        const { order: sent } = sendTicketResponseSchema.parse(
          (
            await post(s.owner, `/pos/tables/${tableId}/tickets`, {
              lines: [{ productId: s.soup, quantity: 1 }],
            }).expect(201)
          ).body,
        );
        return billSchema.parse(
          (await post(s.owner, '/pos/bills', { orderIds: [sent.id] }).expect(201)).body,
        ).checks[0]!.id;
      };
      const checks = new Map([
        [s.here, await check(s.t1)],
        [s.there, await check(s.far)],
      ]);
      let number = 0;
      /** A receipt over 5.00 plus tip, written at a fixed time. */
      const receipt = (
        locationId: string,
        userId: string,
        at: string,
        tip: string,
        payments: [method: 'cash' | 'card', amount: string][],
        extra: {
          kind?: 'sale' | 'cancellation' | 'refund';
          cancelsReceiptId?: string;
          refundsReceiptId?: string;
          training?: boolean;
          gross?: string;
          reason?: string;
        } = {},
      ) =>
        seed.as(s.org.id, async (db) => {
          const { id } = await db.posReceipt.create({
            data: {
              tenantId: s.org.id,
              locationId,
              guestCheckId: checks.get(locationId)!,
              number: `TIP-${++number}`,
              gross: '5.00',
              grossPerRate: { '7.00': '5.00' },
              tip,
              createdByUserId: userId,
              createdAt: new Date(at),
              ...extra,
            },
          });
          await db.posPayment.createMany({
            data: payments.map(([method, amount]) => ({
              tenantId: s.org.id,
              receiptId: id,
              method,
              amount,
            })),
          });
          return id;
        });
      return { ...s, receipt, ana: await person('Ana'), ben: await person('Ben') };
    }
    const week = '?from=2026-11-23&to=2026-11-24';
    const tips = async (token: string, query = week) =>
      tipsReportResponseSchema.parse((await get(token, `/reports/tips${query}`).expect(200)).body);

    it('sums tips per person and business day, cash and card apart', async () => {
      const s = await till();
      await s.receipt(s.here, s.ana, '2026-11-23T12:00:00Z', '1.00', [['cash', '6.00']]);
      // 01:30 in Berlin on Tuesday still belongs to Monday; too little cash for the tip, so card.
      await s.receipt(s.here, s.ana, '2026-11-24T00:30:00Z', '2.00', [
        ['cash', '1.00'],
        ['card', '6.00'],
      ]);
      await s.receipt(s.there, s.ben, '2026-11-24T12:00:00Z', '0.50', [['card', '5.50']]);
      // None of these count: no tip, training, another week.
      await s.receipt(s.here, s.ben, '2026-11-24T12:00:00Z', '0.00', [['cash', '5.00']]);
      await s.receipt(s.here, s.ben, '2026-11-24T12:00:00Z', '9.00', [['cash', '14.00']], {
        training: true,
      });
      await s.receipt(s.here, s.ben, '2026-11-20T12:00:00Z', '9.00', [['cash', '14.00']]);
      expect(await tips(s.owner)).toEqual({
        currency: 'EUR',
        totals: { total: '3.50', cash: '1.00', card: '2.50', count: 3 },
        people: [
          { userId: s.ana, name: 'Ana', total: '3.00', cash: '1.00', card: '2.00', count: 2 },
          { userId: s.ben, name: 'Ben', total: '0.50', cash: '0.00', card: '0.50', count: 1 },
        ],
        days: [
          { day: '2026-11-23', total: '3.00', cash: '1.00', card: '2.00', count: 2 },
          { day: '2026-11-24', total: '0.50', cash: '0.00', card: '0.50', count: 1 },
        ],
      });
    });

    it('takes a cancelled tip back from who took the payment, on the day it was cancelled', async () => {
      const s = await till();
      const sale = await s.receipt(s.here, s.ana, '2026-11-23T12:00:00Z', '2.00', [
        ['card', '7.00'],
      ]);
      // A partial refund leaves the tip alone.
      await s.receipt(s.here, s.ben, '2026-11-23T13:00:00Z', '0.00', [['cash', '-1.00']], {
        kind: 'refund',
        refundsReceiptId: sale,
        gross: '-1.00',
        reason: 'Cold',
      });
      expect((await tips(s.owner)).totals).toMatchObject({ total: '2.00', count: 1 });
      await s.receipt(s.here, s.ben, '2026-11-24T12:00:00Z', '-2.00', [['card', '-6.00']], {
        kind: 'cancellation',
        cancelsReceiptId: sale,
        gross: '-4.00',
        reason: 'Wrong',
      });
      const res = await tips(s.owner);
      expect(res.people).toEqual([
        { userId: s.ana, name: 'Ana', total: '0.00', cash: '0.00', card: '0.00', count: 0 },
      ]);
      expect(res.days.map((d) => [d.day, d.card, d.count])).toEqual([
        ['2026-11-23', '2.00', 1],
        ['2026-11-24', '-2.00', -1],
      ]);
    });

    it("shows managers only their locations, and never another organization's tips", async () => {
      const s = await till();
      await s.receipt(s.here, s.ana, '2026-11-24T12:00:00Z', '1.00', [['cash', '6.00']]);
      await s.receipt(s.there, s.ben, '2026-11-24T12:00:00Z', '4.00', [['cash', '9.00']]);
      const manager = await member(s.org, 'manager', [s.here]);
      expect((await tips(manager)).people.map((p) => p.name)).toEqual(['Ana']);
      await get(manager, `/reports/tips${week}&locationId=${s.there}`).expect(404);
      const places = reportPlacesResponseSchema.parse(
        (await get(manager, '/reports/tips/places').expect(200)).body,
      );
      expect(places.places.map((p) => p.locationId)).toEqual([s.here]);

      const other = await setup();
      expect(await tips(other.owner)).toMatchObject({ people: [], days: [] });
      await get(other.owner, `/reports/tips${week}&locationId=${s.here}`).expect(404);
    });

    it('needs the till and the tips permission', async () => {
      const s = await setup();
      const staff = await member(s.org, 'staff');
      await get(staff, `/reports/tips${week}`).expect(403);
      await get(staff, '/reports/tips/places').expect(403);
      await entitlements.setOverride(s.org.id, 'pos', false, undefined, 'cli.entitlements');
      expect(codeOf(await get(s.owner, `/reports/tips${week}`).expect(403))).toBe(
        'entitlements.feature_disabled',
      );
    });
  });

  it('refuses bad periods', async () => {
    const s = await setup();
    for (const query of [
      '',
      '?from=2026-11-24',
      '?from=2026-11-25&to=2026-11-24',
      '?from=2026-02-30&to=2026-03-01',
      '?from=2025-01-01&to=2026-11-24',
      `${period}&locationId=x`,
    ]) {
      await get(s.owner, `/reports/sales/summary${query}`).expect(400);
    }
  });
});
