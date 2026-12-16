import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  type BookingImportRow,
  diningTableSchema,
  type EventType,
  importBookingsResponseSchema,
  reservationsListResponseSchema,
  type SystemRole,
} from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { InMemoryMailer, MAILER } from '../src/platform/mail';
import { OutboxEventRunner } from '../src/platform/outbox';
import { RbacSeed, type SeededOrg } from './support/rbac';

/** docs/modules/reservations.md → Import (ADR 0109): bookings from another system's file. */
describe('reservations: import', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;
  const mailer = new InMemoryMailer();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAILER)
      .useValue(mailer)
      .compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    server = app.getHttpServer() as App;
    seed = new RbacSeed(app);
    entitlements = app.get(EntitlementsAdmin);
  });
  beforeEach(() => mailer.clear());
  afterAll(async () => {
    await app.close();
  });

  const SAT = '2027-03-06'; // a future Saturday, CET (+01:00)
  const post = (token: string, path: string, body: unknown, key = uuidv7()) =>
    request(server)
      .post(`/api/v1${path}`)
      .set('Idempotency-Key', key)
      .auth(token, { type: 'bearer' })
      .send(body as object);

  async function member(org: SeededOrg, role: SystemRole, locations?: string[]) {
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles[role], locations ? { locations } : {});
    return seed.token(userId, org.id);
  }

  /** T2 and T4 here, T9 at the second location. */
  async function restaurant() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await member(org, 'owner');
    const [here, there] = org.locations;
    const table = async (locationId: string, name: string, seats: number) =>
      diningTableSchema.parse(
        (await post(owner, '/pos/tables', { locationId, name, seats }).expect(201)).body,
      ).id;
    return {
      org,
      owner,
      here,
      there,
      t2: await table(here, 'T2', 2),
      t4: await table(here, 'T4', 4),
      t9: await table(there, 'T9', 4),
    };
  }
  type R = Awaited<ReturnType<typeof restaurant>>;

  let next = 0;
  const row = (over: Partial<BookingImportRow> = {}): BookingImportRow => {
    const n = ++next;
    return {
      row: n,
      date: SAT,
      time: '19:00',
      partySize: 2,
      name: `Guest ${n}`,
      ref: `OT-${n}`,
      ...over,
    };
  };
  const body = (r: R, rows: BookingImportRow[], over: object = {}) => ({
    locationId: r.here,
    channel: 'opentable',
    sendReminders: false,
    rows,
    ...over,
  });
  const run = async (r: R, rows: BookingImportRow[], over: object = {}) =>
    importBookingsResponseSchema.parse(
      (await post(r.owner, '/reservations/import', body(r, rows, over)).expect(201)).body,
    ).data;
  const list = async (r: R, date = SAT) =>
    reservationsListResponseSchema.parse(
      (
        await request(server)
          .get(`/api/v1/reservations?locationId=${r.here}&date=${date}`)
          .auth(r.owner, { type: 'bearer' })
          .expect(200)
      ).body,
    ).data;

  it('books each row at a free table, with its channel, guest and number', async () => {
    const r = await restaurant();
    const [a, b] = await run(r, [
      row({ name: 'Ada', phone: '030 1234567', email: 'ada@example.com', note: 'Window' }),
      row({ name: 'Ben', partySize: 4 }),
    ]);
    expect([a!.outcome, b!.outcome]).toEqual(['created', 'created']);
    const bookings = await list(r);
    expect(bookings.map((x) => [x.number, x.tableIds])).toEqual(
      expect.arrayContaining([
        [a!.number, [r.t2]],
        [b!.number, [r.t4]],
      ]),
    );
    expect(bookings.find((x) => x.number === a!.number)).toMatchObject({
      status: 'booked',
      source: 'staff',
      channel: 'opentable',
      startsAt: '2027-03-06T18:00:00.000Z',
      guestNote: 'Window',
      guest: { name: 'Ada', phone: '+49301234567', email: 'ada@example.com' },
    });
    const audit = await seed.as(r.org.id, (db) =>
      db.auditLog.findMany({ where: { action: 'reservations.reservation.created' } }),
    );
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).toContain('opentable');
    // Neither guest data nor the other system's number.
    expect(JSON.stringify(audit)).not.toMatch(/Ada|OT-/);
  });

  it('answers a row that fits no table and still books the others', async () => {
    const r = await restaurant();
    const results = await run(r, [
      row({ partySize: 4 }),
      row({ partySize: 4 }),
      row({ partySize: 40 }),
      row({ partySize: 2 }),
    ]);
    expect(results.map((x) => [x.outcome, x.reason])).toEqual([
      ['created', null],
      ['failed', 'no_table'],
      ['failed', 'party_size'],
      ['created', null],
    ]);
    expect(await list(r)).toHaveLength(2);
  });

  it('books outside the reservation hours, audited as an override', async () => {
    const r = await restaurant();
    const [only] = await run(r, [row({ time: '04:00' })]);
    expect(only!.outcome).toBe('created');
    const overrides = await seed.as(r.org.id, (db) =>
      db.auditLog.count({ where: { action: 'reservations.reservation.rules_overridden' } }),
    );
    expect(overrides).toBe(1);
  });

  it('makes nothing twice: known by number, or by time, party and guest', async () => {
    const r = await restaurant();
    const first = row({ name: 'Ada' });
    const second = row({ name: 'Ben', time: '12:00' });
    delete second.ref;
    const made = await run(r, [first, second]);
    const again = await run(r, [
      { ...first, name: 'Someone else' },
      { ...second, name: 'BEN' },
    ]);
    expect(again.map((x) => [x.outcome, x.number])).toEqual(made.map((x) => ['exists', x.number]));
    const [moved] = await run(r, [{ ...first, time: '20:00' }]);
    expect(moved).toMatchObject({ outcome: 'differs', number: made[0]!.number });
    const bookings = await list(r);
    expect(bookings).toHaveLength(2);
    expect(bookings.map((b) => b.startsAt)).toContain('2027-03-06T18:00:00.000Z');
    // Another channel may use the same number.
    const [other] = await run(r, [{ ...first, name: 'Cem' }], { channel: 'quandoo' });
    expect(other!.outcome).toBe('created');
  });

  it('skips the past, refuses a time the clock skips, and leaves out an unreadable phone', async () => {
    const r = await restaurant();
    const results = await run(r, [
      row({ date: '2020-01-04' }),
      row({ date: '2027-03-28', time: '02:30' }),
      row({ phone: 'ask at the bar' }),
    ]);
    expect(results.map((x) => [x.outcome, x.reason, x.phoneLeftOut])).toEqual([
      ['skipped', 'past', false],
      ['failed', 'time', false],
      ['created', null, true],
    ]);
    expect((await list(r))[0]!.guest.phone).toBeNull();
  });

  it('never books a table twice when two uploads run at once', async () => {
    const r = await restaurant();
    const rows = [row({ partySize: 4 }), row({ partySize: 4, time: '12:00' })];
    const rivals = [row({ partySize: 4 }), row({ partySize: 4, time: '12:00' })];
    const [a, b, same] = await Promise.all([run(r, rows), run(r, rivals), run(r, rows)]);
    expect([...a, ...b, ...same].filter((x) => x.outcome === 'created')).toHaveLength(2);
    expect(await list(r)).toHaveLength(2);
  });

  it('replays the answer for the same key', async () => {
    const r = await restaurant();
    const key = uuidv7();
    const payload = body(r, [row()]);
    const one = await post(r.owner, '/reservations/import', payload, key).expect(201);
    const two = await post(r.owner, '/reservations/import', payload, key).expect(201);
    expect(two.body).toEqual(one.body);
    expect(await list(r)).toHaveLength(1);
  });

  it('sends no confirmation, and reminders only when asked for', async () => {
    const r = await restaurant();
    await run(r, [row({ email: 'ada@example.com' })]);
    await run(r, [row({ email: 'ben@example.com', time: '12:00' })], { sendReminders: true });
    const events = await seed.as(r.org.id, (db) =>
      db.outboxEvent.findMany({ where: { type: 'reservations.reservation.created' } }),
    );
    expect(events).toHaveLength(2);
    for (const e of events) {
      await app.get(OutboxEventRunner).run({
        eventId: e.id,
        tenantId: r.org.id,
        type: e.type as EventType,
        version: e.version,
        payload: e.payload as Record<string, unknown>,
        occurredAt: e.occurredAt.toISOString(),
        handler: 'reservations.mailOnCreated',
      });
    }
    expect(mailer.sent).toHaveLength(0);
    const marks = await seed.as(r.org.id, (db) =>
      db.reservation.findMany({
        select: { reminderSentAt: true, guest: { select: { email: true } } },
      }),
    );
    const reminded = (email: string) =>
      marks.find((m) => m.guest.email === email)!.reminderSentAt === null;
    expect([reminded('ada@example.com'), reminded('ben@example.com')]).toEqual([false, true]);
  });

  it("erasing a guest erases the other system's number", async () => {
    const r = await restaurant();
    await run(r, [row({ name: 'Ada' })]);
    const [booking] = await list(r);
    await post(r.owner, `/reservations/guests/${booking!.guest.id}/anonymise`, {}).expect((res) =>
      expect(res.status).toBeLessThan(300),
    );
    const stored = await seed.as(r.org.id, (db) =>
      db.reservation.findUniqueOrThrow({ where: { id: booking!.id } }),
    );
    expect(stored).toMatchObject({ channel: 'opentable', externalRef: null });
  });

  it("needs the permission at that location, and never reaches another organization's", async () => {
    const r = await restaurant();
    const manager = await member(r.org, 'manager', [r.here]);
    await post(manager, '/reservations/import', body(r, [row()])).expect(201);
    const elsewhere = body(r, [row()], { locationId: r.there });
    expect((await post(manager, '/reservations/import', elsewhere)).status).toBeGreaterThan(400);
    const driver = await member(r.org, 'driver');
    await post(driver, '/reservations/import', body(r, [row()])).expect(403);
    const other = await restaurant();
    await post(other.owner, '/reservations/import', body(r, [row()])).expect(404);
    // The same number in another organization is another booking.
    const shared = row({ time: '12:00' });
    expect((await run(r, [shared]))[0]!.outcome).toBe('created');
    expect((await run(other, [shared]))[0]!.outcome).toBe('created');
  });

  it('refuses malformed rows and too many at once', async () => {
    const r = await restaurant();
    for (const rows of [
      [],
      [row({ date: '06.03.2027' })],
      [row({ time: '7 PM' })],
      [row({ partySize: 0 })],
      Array.from({ length: 11 }, () => row()),
    ]) {
      await post(r.owner, '/reservations/import', body(r, rows)).expect(400);
    }
  });
});
