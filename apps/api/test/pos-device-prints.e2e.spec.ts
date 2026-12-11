import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  diningTableSchema,
  duePrintJobsResponseSchema,
  printerSchema,
  printJobStatusSchema,
  productCategorySchema,
  productSchema,
  sendTicketResponseSchema,
  ticketPrintingSchema,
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
 * ADR 0104: an order that waited on a device which printed its tickets itself. At sync the api records which printers
 * printed which station and queues no job for them, so nothing prints twice; tickets of an order taken longer ago than
 * the maximum age don't print by surprise.
 */
describe('pos tickets printed by the ordering device', () => {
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

  async function member(o: SeededOrg, role: 'owner' | 'waiter' | 'staff', locations?: string[]) {
    const userId = await seed.user();
    await seed.member(o.id, userId, o.roles[role], locations ? { locations } : {});
    return seed.token(userId, o.id);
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
      uuidv7(),
    ).send(body);

  const put = (token: string, path: string, body: object) =>
    withIdempotencyKey(
      request(server).put(`/api/v1${path}`).auth(token, { type: 'bearer' }),
      uuidv7(),
    ).send(body);

  interface Restaurant {
    org: SeededOrg;
    owner: string;
    waiter: string;
    here: string;
    soup: string;
    beer: string;
    table: string;
  }

  /** A soup (kitchen) and a beer (bar), a table at the first location and a waiter there. */
  async function restaurant(): Promise<Restaurant> {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await member(org, 'owner');
    const category = async (name: string, station: string) =>
      productCategorySchema.parse(
        (await post(owner, '/catalog/categories', { name, station }).expect(201)).body,
      ).id;
    const product = async (categoryId: string, name: string) =>
      productSchema.parse(
        (
          await post(owner, '/catalog/products', {
            categoryId,
            name,
            price: '5.00',
            taxRate: '19',
          }).expect(201)
        ).body,
      ).id;
    const soup = await product(await category('Food', 'kitchen'), 'Soup');
    const beer = await product(await category('Drinks', 'bar'), 'Beer');
    const table = diningTableSchema.parse(
      (
        await post(owner, '/pos/tables', {
          locationId: org.locations[0],
          name: 'T1',
          seats: 4,
        }).expect(201)
      ).body,
    ).id;
    const waiter = await member(org, 'waiter', [org.locations[0]]);
    return { org, owner, waiter, here: org.locations[0], soup, beer, table };
  }

  async function printer(
    r: Restaurant,
    name: string,
    { stations = [] as string[], on = true, locationId = r.here } = {},
  ) {
    const created = printerSchema.parse(
      (
        await post(r.owner, '/pos/printers', {
          locationId,
          name,
          host: '192.168.64.20',
          port: 9100,
          widthDots: 576,
          cutter: true,
          imageMode: 'gsV0',
          printsBills: false,
          stations,
        }).expect(201)
      ).body,
    );
    if (on) await patch(r.owner, `/pos/printers/${created.id}`, { enabled: true }).expect(200);
    return created.id;
  }

  const jobsOf = (r: Restaurant) =>
    seed.as(r.org.id, (db) =>
      db.posPrintJob.findMany({
        select: {
          printerId: true,
          ticketId: true,
          status: true,
          lastCode: true,
          printedOnDevice: true,
          claimedAt: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
    );

  const due = async (r: Restaurant) =>
    duePrintJobsResponseSchema.parse(
      (await get(r.waiter, `/pos/print-jobs/due?locationId=${r.here}`).expect(200)).body,
    ).data;

  const soupAndBeer = (r: Restaurant) => [
    { productId: r.soup, quantity: 1 },
    { productId: r.beer, quantity: 1 },
  ];

  it('stores the printers the device printed on and queues no second job for them', async () => {
    const r = await restaurant();
    const kitchenA = await printer(r, 'Kitchen A', { stations: ['kitchen'] });
    const kitchenB = await printer(r, 'Kitchen B', { stations: ['kitchen'] });
    const bar = await printer(r, 'Bar', { stations: ['bar'] });
    const key = uuidv7();
    const body = {
      lines: soupAndBeer(r),
      takenAt: new Date().toISOString(),
      devicePrints: [
        { station: 'kitchen', printers: [{ printerId: kitchenA, outcome: 'sent' }] },
        { station: 'bar', printers: [{ printerId: bar, outcome: 'sent' }] },
      ],
    };
    const res = sendTicketResponseSchema.parse(
      (await post(r.waiter, `/pos/tables/${r.table}/tickets`, body, key).expect(201)).body,
    );
    const [kitchenTicket, barTicket] = res.ticketIds;

    const jobs = await jobsOf(r);
    expect(jobs.map((j) => [j.ticketId, j.printerId, j.status, j.printedOnDevice]).sort()).toEqual(
      [
        [kitchenTicket, kitchenA, 'printed', true],
        // Kitchen B didn't print on the device: it gets its job as usual.
        [kitchenTicket, kitchenB, 'pending', false],
        [barTicket, bar, 'printed', true],
      ].sort(),
    );
    expect(jobs.filter((j) => j.printedOnDevice).every((j) => j.claimedAt !== null)).toBe(true);
    // Only Kitchen B's job is due: the till never prints the other two again.
    expect(await due(r)).toHaveLength(1);
    // The sending device leaves nothing to print by hand.
    expect([...(res.printQueuedIds ?? [])].sort()).toEqual([kitchenTicket, barTicket].sort());
    const audited = await seed.as(r.org.id, (db) =>
      db.auditLog.count({ where: { action: 'pos.print_job.printed_on_device' } }),
    );
    expect(audited).toBe(2);

    // The same order sent again (a lost answer): the stored answer, no second ticket, no second job.
    const again = sendTicketResponseSchema.parse(
      (await post(r.waiter, `/pos/tables/${r.table}/tickets`, body, key).expect(201)).body,
    );
    expect(again.ticketIds).toEqual(res.ticketIds);
    expect(await jobsOf(r)).toHaveLength(3);
  });

  it('stores a print that may have happened as "check printer", never as a new job', async () => {
    const r = await restaurant();
    const kitchen = await printer(r, 'Kitchen', { stations: ['kitchen'] });
    await post(r.waiter, `/pos/tables/${r.table}/tickets`, {
      lines: [{ productId: r.soup, quantity: 1 }],
      takenAt: new Date().toISOString(),
      devicePrints: [{ station: 'kitchen', printers: [{ printerId: kitchen, outcome: 'unsure' }] }],
    }).expect(201);
    expect(await jobsOf(r)).toEqual([
      expect.objectContaining({
        printerId: kitchen,
        status: 'needs_check',
        lastCode: 'print.printer_disconnected',
        printedOnDevice: true,
      }),
    ]);
    expect(await due(r)).toEqual([]);
    const status = printJobStatusSchema.parse(
      (await get(r.owner, `/pos/print-jobs/status?locationId=${r.here}`).expect(200)).body,
    );
    expect(status.attention.map((j) => j.printerId)).toEqual([kitchen]);
  });

  it('stores the missing jobs of an order older than the maximum age as "check printer" (print.expired)', async () => {
    const r = await restaurant();
    const kitchenA = await printer(r, 'Kitchen A', { stations: ['kitchen'] });
    const kitchenB = await printer(r, 'Kitchen B', { stations: ['kitchen'] });
    const bar = await printer(r, 'Bar', { stations: ['bar'] });
    await put(r.owner, `/settings/pos.printJobMaxAgeSeconds?locationId=${r.here}`, {
      value: 60,
    }).expect(200);

    await post(r.waiter, `/pos/tables/${r.table}/tickets`, {
      lines: soupAndBeer(r),
      // Taken five minutes ago, with a maximum age of one minute.
      takenAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      devicePrints: [{ station: 'kitchen', printers: [{ printerId: kitchenA, outcome: 'sent' }] }],
    }).expect(201);

    const jobs = await jobsOf(r);
    const of = (id: string) => jobs.find((j) => j.printerId === id);
    expect(of(kitchenA)).toMatchObject({ status: 'printed', printedOnDevice: true });
    for (const id of [kitchenB, bar]) {
      expect(of(id)).toMatchObject({
        status: 'needs_check',
        lastCode: 'print.expired',
        printedOnDevice: false,
        claimedAt: null,
      });
    }
    // Nothing old prints by itself.
    expect(await due(r)).toEqual([]);
    const status = printJobStatusSchema.parse(
      (await get(r.owner, `/pos/print-jobs/status?locationId=${r.here}`).expect(200)).body,
    );
    expect(status.attention.map((j) => j.printerId).sort()).toEqual([kitchenB, bar].sort());
  });

  it('queues the missing jobs as usual for an order taken within the maximum age', async () => {
    const r = await restaurant();
    await printer(r, 'Kitchen', { stations: ['kitchen'] });
    await post(r.waiter, `/pos/tables/${r.table}/tickets`, {
      lines: [{ productId: r.soup, quantity: 1 }],
      takenAt: new Date(Date.now() - 30_000).toISOString(),
    }).expect(201);
    expect(await jobsOf(r)).toEqual([expect.objectContaining({ status: 'pending' })]);
    expect(await due(r)).toHaveLength(1);
  });

  it('refuses a printer of another location and writes nothing', async () => {
    const r = await restaurant();
    await printer(r, 'Kitchen', { stations: ['kitchen'] });
    const elsewhere = await printer(r, 'Elsewhere', {
      stations: ['kitchen'],
      locationId: r.org.locations[1],
    });
    const res = await post(r.waiter, `/pos/tables/${r.table}/tickets`, {
      lines: [{ productId: r.soup, quantity: 1 }],
      devicePrints: [{ station: 'kitchen', printers: [{ printerId: elsewhere, outcome: 'sent' }] }],
    }).expect(400);
    expect((res.body as { code: string }).code).toBe('pos.device_print_invalid');
    const written = await seed.as(r.org.id, (db) =>
      Promise.all([db.posOrder.count(), db.posPrintJob.count()]),
    );
    expect(written).toEqual([0, 0]);
  });

  it("refuses another organization's printer (tenant isolation)", async () => {
    const r = await restaurant();
    const other = await restaurant();
    const theirs = await printer(other, 'Theirs', { stations: ['kitchen'] });
    const res = await post(r.waiter, `/pos/tables/${r.table}/tickets`, {
      lines: [{ productId: r.soup, quantity: 1 }],
      devicePrints: [{ station: 'kitchen', printers: [{ printerId: theirs, outcome: 'sent' }] }],
    }).expect(400);
    expect((res.body as { code: string }).code).toBe('pos.device_print_invalid');
    expect(await jobsOf(other)).toEqual([]);
  });

  describe('GET /pos/ticket-printing', () => {
    it('gives a waiter the mode, processing, ticket text and the printers that print tickets', async () => {
      const r = await restaurant();
      const kitchen = await printer(r, 'Kitchen', { stations: ['kitchen'] });
      await printer(r, 'Switched off', { stations: ['bar'], on: false });
      await printer(r, 'Receipt only');
      const res = ticketPrintingSchema.parse(
        (await get(r.waiter, `/pos/ticket-printing?locationId=${r.here}`).expect(200)).body,
      );
      expect(res.mode).toBe('offline');
      expect(res.processing).toEqual({ kitchen: true, bar: true });
      expect(res.printers.map((p) => p.id)).toEqual([kitchen]);
    });

    it('answers the location setting', async () => {
      const r = await restaurant();
      await put(r.owner, `/settings/pos.ticketsFromOrderingDevice?locationId=${r.here}`, {
        value: 'always',
      }).expect(200);
      const res = ticketPrintingSchema.parse(
        (await get(r.waiter, `/pos/ticket-printing?locationId=${r.here}`).expect(200)).body,
      );
      expect(res.mode).toBe('always');
    });

    it("hides a location the caller can't take orders at, and another organization's", async () => {
      const r = await restaurant();
      const other = await restaurant();
      await get(r.waiter, `/pos/ticket-printing?locationId=${r.org.locations[1]}`).expect(404);
      await get(r.waiter, `/pos/ticket-printing?locationId=${other.here}`).expect(404);
      const staff = await member(r.org, 'staff');
      await get(staff, `/pos/ticket-printing?locationId=${r.here}`).expect(403);
    });
  });
});
