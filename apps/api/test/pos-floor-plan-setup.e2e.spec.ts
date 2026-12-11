import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  diningAreaSchema,
  diningTableListResponseSchema,
  diningTableSchema,
  type FloorPlanLayout,
  floorPlanVersionSchema,
  productCategorySchema,
  productSchema,
  publishCheckResponseSchema,
  publishFloorPlanResponseSchema,
  reservationCombinationSchema,
  reservationSchema,
  type SystemRole,
} from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { Clock } from '../src/platform/auth';
import { AccessTokenService } from '../src/platform/auth/access-token.service';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { FakeClock } from './support/fake-clock';
import { RbacSeed, type SeededOrg } from './support/rbac';

/**
 * docs/modules/pos.md → D1 (ADR 0073 decision 12): publishing a plan sets tables up. Changes and booking rules applied
 * in one transaction, the one capacity rule, conflicts with the Tables page, archiving with its blockers and
 * combinations, rename warnings, and the race between a publish and a booking. The api's clock is a FakeClock on a
 * Saturday evening (Europe/Berlin, the default timezone).
 */
describe('floor plan table setup (D1)', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;
  let tokens: AccessTokenService;
  const clock = new FakeClock();
  const SAT = '2027-03-06';
  const at = (time: string, date = SAT) => `${date}T${time}:00+01:00`;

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
    tokens = app.get(AccessTokenService);
  });

  beforeEach(() => clock.set(new Date(at('17:00'))));

  afterAll(async () => {
    await app.close();
  });

  interface Member {
    userId: string;
    orgId: string;
  }
  const token = (m: Member) =>
    tokens.sign({ userId: m.userId, organizationId: m.orgId, sessionId: uuidv7() }, clock.now());
  const get = async (m: Member, path: string) =>
    request(server)
      .get(`/api/v1${path}`)
      .auth(await token(m), { type: 'bearer' });
  const send = async (
    m: Member,
    method: 'post' | 'put' | 'patch',
    path: string,
    body: object = {},
  ) =>
    request(server)
      [method](`/api/v1${path}`)
      .set('Idempotency-Key', uuidv7())
      .auth(await token(m), { type: 'bearer' })
      .send(body);
  const code = (res: { body: unknown }) => (res.body as { code: string }).code;
  const details = (res: { body: unknown }) => (res.body as { details: unknown }).details;

  async function member(org: SeededOrg, role: SystemRole): Promise<Member> {
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles[role]);
    return { userId, orgId: org.id };
  }

  /** Room with T1–T4 (4 seats each) on a live plan at version 1. */
  async function restaurant() {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    const owner = await member(org, 'owner');
    const [here] = org.locations;
    const room = diningAreaSchema.parse(
      (await send(owner, 'post', '/pos/areas', { locationId: here, name: 'Room' })).body,
    ).id;
    const t: Record<string, string> = {};
    for (const name of ['T1', 'T2', 'T3', 'T4']) {
      const res = await send(owner, 'post', '/pos/tables', {
        locationId: here,
        name,
        seats: 4,
        areaId: room,
      });
      expect(res.status).toBe(201);
      t[name] = diningTableSchema.parse(res.body).id;
    }
    const path = `/pos/areas/${room}/floor-plan`;
    let latest = 0;
    const save = async (plan: FloorPlanLayout) => {
      const res = await send(owner, 'post', `${path}/versions`, {
        baseVersion: latest,
        layout: plan,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      latest = floorPlanVersionSchema.parse(res.body).version;
      return latest;
    };
    const check = async (version: number) => {
      const res = await get(owner, `${path}/versions/${version}/publish-check`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return publishCheckResponseSchema.parse(res.body);
    };
    /** Publishing may write a version (new tables, applied changes): the next save builds on it. */
    const publish = async (version: number, extra: object = {}, by: Member = owner) => {
      const res = await send(by, 'post', `${path}/publish`, { version, ...extra });
      if (res.status === 201)
        latest = Math.max(latest, floorPlanVersionSchema.parse(res.body).version);
      return res;
    };
    const tables = async () =>
      diningTableListResponseSchema.parse(
        (await get(owner, `/pos/tables?locationId=${here}&includeArchived=true`)).body,
      ).data;
    const rules = async () =>
      (
        (await get(owner, `/reservations/tables?locationId=${here}`)).body as {
          data: { id: string; bookingMode: string; minParty: number; maxParty: number | null }[];
        }
      ).data;
    const book = async (tableId: string, startsAt: string) => {
      const res = await send(owner, 'post', '/reservations', {
        locationId: here,
        startsAt,
        partySize: 2,
        tableIds: [tableId],
        guest: { name: 'Weber' },
        force: true,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return reservationSchema.parse(res.body);
    };
    const openOrder = async (tableId: string) => {
      const category = productCategorySchema.parse(
        (await send(owner, 'post', '/catalog/categories', { name: `Food ${uuidv7()}` })).body,
      );
      const soup = productSchema.parse(
        (
          await send(owner, 'post', '/catalog/products', {
            categoryId: category.id,
            name: `Soup ${uuidv7()}`,
            price: '6.90',
            taxRate: '7',
          })
        ).body,
      );
      const res = await send(owner, 'post', `/pos/tables/${tableId}/tickets`, {
        lines: [{ productId: soup.id, quantity: 1 }],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    };
    const r = { org, owner, here, room, t, save, check, publish, tables, rules, book, openOrder };
    await save(plan(r, ['T1', 'T2', 'T3', 'T4']));
    expect((await publish(1)).status).toBe(201);
    return r;
  }

  type R = { t: Record<string, string> };
  /** A version 3 layout with these tables (by name), in a row; `extra` per name. */
  function plan(r: R, names: string[], extra: Record<string, object> = {}): FloorPlanLayout {
    return {
      schemaVersion: 3,
      room: { width: 1000, height: 600 },
      tables: names.map((name, i) => ({
        key: `t-${i + 1}`,
        x: 50 + i * 150,
        y: 100,
        width: 90,
        height: 90,
        tableId: r.t[name] ?? null,
        create: null,
        ...extra[name],
      })),
      pieces: [],
    };
  }
  const change = (to: object, from: object) => ({ update: { to, from } });

  it('applies table changes and booking rules at publish, in one go, and drops them from the live plan', async () => {
    const r = await restaurant();
    const version = await r.save(
      plan(r, ['T1', 'T2', 'T3', 'T4', 'N1'], {
        T1: change(
          { name: 'Window 1', seats: 6, shape: 'long' },
          { name: 'T1', seats: 4, shape: 'square' },
        ),
        T2: change(
          { bookingMode: 'staff_only', minParty: 2, maxParty: 5 },
          { bookingMode: 'all', minParty: 1, maxParty: null },
        ),
        N1: {
          tableId: null,
          create: { name: 'N1', seats: 2, shape: 'square', bookingMode: 'walk_in_only' },
        },
      }),
    );
    const check = await r.check(version);
    expect(check.created).toEqual([{ key: 't-5', name: 'N1' }]);
    expect(
      check.changes.map((c) => [c.name, c.fields.map((f) => [f.field, f.to, f.conflict])]),
    ).toEqual([
      [
        'T1',
        [
          ['name', 'Window 1', false],
          ['seats', 6, false],
          ['shape', 'long', false],
        ],
      ],
      [
        'T2',
        [
          ['bookingMode', 'staff_only', false],
          ['minParty', 2, false],
          ['maxParty', 5, false],
        ],
      ],
    ]);
    expect(check.renames).toEqual([{ tableId: r.t.T1, from: 'T1', to: 'Window 1', reasons: [] }]);

    const res = await r.publish(version);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const published = publishFloorPlanResponseSchema.parse(res.body);
    expect(published.layout.tables.every((t) => t.update === undefined && t.create === null)).toBe(
      true,
    );
    const n1 = published.created[0]!.id;

    const tables = new Map((await r.tables()).map((t) => [t.id, t]));
    expect(tables.get(r.t.T1!)).toMatchObject({ name: 'Window 1', seats: 6, shape: 'long' });
    const rules = new Map((await r.rules()).map((t) => [t.id, t]));
    expect(rules.get(r.t.T2!)).toMatchObject({
      bookingMode: 'staff_only',
      minParty: 2,
      maxParty: 5,
    });
    expect(rules.get(n1)).toMatchObject({
      bookingMode: 'walk_in_only',
      minParty: 1,
      maxParty: null,
    });

    const audit = await seed.as(r.org.id, (db) =>
      db.auditLog.findMany({
        where: {
          action: { in: ['pos.dining_table.updated', 'reservations.table_rule.updated'] },
          entityId: { in: [r.t.T1!, r.t.T2!, n1] },
        },
        select: { action: true, entityId: true, before: true, after: true },
      }),
    );
    expect(audit.map((a) => [a.action, a.entityId]).sort()).toEqual(
      [
        ['pos.dining_table.updated', r.t.T1],
        ['reservations.table_rule.updated', r.t.T2],
        ['reservations.table_rule.updated', n1],
      ].sort(),
    );
    const t1 = audit.find((a) => a.entityId === r.t.T1)!;
    expect(t1.before).toMatchObject({ name: 'T1', seats: 4 });
    expect(t1.after).toMatchObject({ name: 'Window 1', seats: 6 });
  });

  it('keeps one capacity rule: seats per side add up to the seats the table will have', async () => {
    const r = await restaurant();
    const sides = { top: 3, right: 0, bottom: 3, left: 0 };
    // T1 has 4 seats: sides of 6 don't fit…
    const bad = await r.save(plan(r, ['T1'], { T1: { seatSides: sides } }));
    const res = await r.publish(bad);
    expect(res.status).toBe(422);
    expect(code(res)).toBe('pos.floor_plan_seats_mismatch');
    expect(details(res)).toEqual({ tableIds: [r.t.T1] });
    // …unless the plan gives it 6.
    const good = await r.save(
      plan(r, ['T1'], { T1: { seatSides: sides, ...change({ seats: 6 }, { seats: 4 }) } }),
    );
    expect((await r.publish(good)).status).toBe(201);
    // A round table has no sides: the plan can't say so (the schema), and a shape set on the Tables page since is
    // caught at publish.
    const fourSides = { top: 2, right: 0, bottom: 2, left: 0 };
    const kept = await r.save(plan(r, ['T2'], { T2: { seatSides: fourSides } }));
    expect((await send(r.owner, 'patch', `/pos/tables/${r.t.T2}`, { shape: 'round' })).status).toBe(
      200,
    );
    const round = await r.publish(kept);
    expect(round.status).toBe(422);
    expect(details(round)).toEqual({ tableIds: [r.t.T2] });
    const res3 = await send(r.owner, 'post', `/pos/areas/${r.room}/floor-plan/versions`, {
      baseVersion: kept,
      layout: plan(r, ['T1'], {
        T1: { seatSides: sides, ...change({ shape: 'round' }, { shape: 'long' }) },
      }),
    });
    expect(res3.status).toBe(400);
    // In the layout itself the schema checks it (a new table).
    const res2 = await send(r.owner, 'post', `/pos/areas/${r.room}/floor-plan/versions`, {
      baseVersion: kept,
      layout: plan(r, ['N1'], {
        N1: { tableId: null, create: { name: 'N1', seats: 5, shape: 'long' }, seatSides: sides },
      }),
    });
    expect(res2.status).toBe(400);
  });

  it('shows a field changed on the Tables page since the draft as a conflict, and asks which to keep', async () => {
    const r = await restaurant();
    const version = await r.save(
      plan(r, ['T1', 'T2'], {
        T1: change({ seats: 6 }, { seats: 4 }),
        T2: change({ seats: 2 }, { seats: 4 }),
      }),
    );
    // Meanwhile the Tables page: T1 to 5 (a conflict), T2 to 2 (the same as the draft: nothing to do).
    expect((await send(r.owner, 'patch', `/pos/tables/${r.t.T1}`, { seats: 5 })).status).toBe(200);
    expect((await send(r.owner, 'patch', `/pos/tables/${r.t.T2}`, { seats: 2 })).status).toBe(200);
    const check = await r.check(version);
    expect(check.changes).toEqual([
      {
        tableId: r.t.T1,
        name: 'T1',
        fields: [{ field: 'seats', from: 4, to: 6, current: 5, conflict: true }],
      },
    ]);
    const refused = await r.publish(version);
    expect(refused.status).toBe(409);
    expect(code(refused)).toBe('pos.floor_plan_conflict');
    expect(details(refused)).toEqual({ conflicts: [{ tableId: r.t.T1, field: 'seats' }] });

    const keep = await r.publish(version, {
      resolutions: [{ tableId: r.t.T1, field: 'seats', use: 'current' }],
    });
    expect(keep.status, JSON.stringify(keep.body)).toBe(201);
    expect((await r.tables()).find((t) => t.id === r.t.T1)?.seats).toBe(5);

    // The same choice the other way, on a fresh draft.
    const again = await r.save(plan(r, ['T1', 'T2'], { T1: change({ seats: 8 }, { seats: 4 }) }));
    const take = await r.publish(again, {
      resolutions: [{ tableId: r.t.T1, field: 'seats', use: 'plan' }],
    });
    expect(take.status).toBe(201);
    expect((await r.tables()).find((t) => t.id === r.t.T1)?.seats).toBe(8);
  });

  it('archives tables taken off the plan, never one on it, and keeps those in use', async () => {
    const r = await restaurant();
    clock.set(new Date(at('19:00')));
    await r.openOrder(r.t.T3!);
    await r.book(r.t.T4!, at('21:00'));
    const version = await r.save(plan(r, ['T1']));
    const check = await r.check(version);
    expect(check.offPlan).toEqual([
      { tableId: r.t.T2, name: 'T2', wasOnPlan: true, blockers: [] },
      { tableId: r.t.T3, name: 'T3', wasOnPlan: true, blockers: ['open_order'] },
      { tableId: r.t.T4, name: 'T4', wasOnPlan: true, blockers: ['booking'] },
    ]);

    const onPlan = await r.publish(version, { archive: [r.t.T1] });
    expect(onPlan.status).toBe(422);
    expect(code(onPlan)).toBe('pos.floor_plan_archive_invalid');
    const inUse = await r.publish(version, { archive: [r.t.T2, r.t.T3, r.t.T4] });
    expect(inUse.status).toBe(409);
    expect(code(inUse)).toBe('pos.table_in_use');
    expect(details(inUse)).toEqual({
      tables: [
        { tableId: r.t.T3, name: 'T3', reason: 'open_order' },
        { tableId: r.t.T4, name: 'T4', reason: 'booking' },
      ],
    });
    // Nothing happened: all or nothing.
    expect((await r.tables()).filter((t) => t.archivedAt !== null)).toEqual([]);

    const res = await r.publish(version, { archive: [r.t.T2] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(publishFloorPlanResponseSchema.parse(res.body).archived).toEqual([r.t.T2]);
    const archived = (await r.tables()).filter((t) => t.archivedAt !== null).map((t) => t.name);
    expect(archived).toEqual(['T2']);
    const audit = await seed.as(r.org.id, (db) =>
      db.auditLog.findFirst({
        where: { action: 'pos.dining_table.updated', entityId: r.t.T2 },
        select: { before: true, after: true },
      }),
    );
    expect(audit?.before).toMatchObject({ archivedAt: null });
    expect(audit?.after).toMatchObject({ archivedAt: expect.any(String) as unknown });
  });

  it('does not let a booking that has ended keep a table', async () => {
    const r = await restaurant();
    await r.book(r.t.T2!, at('17:30'));
    clock.set(new Date(at('22:00')));
    const version = await r.save(plan(r, ['T1', 'T3', 'T4']));
    expect((await r.check(version)).offPlan[0]?.blockers).toEqual([]);
    expect((await r.publish(version, { archive: [r.t.T2] })).status).toBe(201);
  });

  it('archives the combinations of an archived table with it, and lists them first', async () => {
    const r = await restaurant();
    const combine = async (name: string, tableIds: string[]) =>
      reservationCombinationSchema.parse(
        (
          await send(r.owner, 'post', '/reservations/combinations', {
            locationId: r.here,
            name,
            tableIds,
            minParty: 5,
            maxParty: 8,
          })
        ).body,
      ).id;
    const c23 = await combine('T2+T3', [r.t.T2!, r.t.T3!]);
    const c34 = await combine('T3+T4', [r.t.T3!, r.t.T4!]);
    const version = await r.save(plan(r, ['T1', 'T3', 'T4']));
    expect((await r.check(version)).combinations).toEqual([
      { id: c23, name: 'T2+T3', tableIds: [r.t.T2, r.t.T3].sort() },
    ]);
    // Kept off the plan but not archived: the combination stays.
    expect((await r.publish(version)).status).toBe(201);
    const live = async () =>
      (
        (await get(r.owner, `/reservations/combinations?locationId=${r.here}`)).body as {
          data: { id: string }[];
        }
      ).data.map((c) => c.id);
    expect((await live()).sort()).toEqual([c23, c34].sort());

    const res = await r.publish(version, { archive: [r.t.T2] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(publishFloorPlanResponseSchema.parse(res.body).combinationsArchived).toEqual([c23]);
    expect(await live()).toEqual([c34]);
    // No live combination points at an archived table.
    const dangling = await seed.as(r.org.id, (db) =>
      db.reservationCombination.count({
        where: { archivedAt: null, tables: { some: { table: { archivedAt: { not: null } } } } },
      }),
    );
    expect(dangling).toBe(0);
  });

  it('warns before renaming a table with an open order or a booking today, and still renames', async () => {
    const r = await restaurant();
    clock.set(new Date(at('18:00')));
    await r.openOrder(r.t.T1!);
    await r.book(r.t.T2!, at('20:00'));
    await r.book(r.t.T3!, at('20:00', '2027-03-07'));
    const version = await r.save(
      plan(r, ['T1', 'T2', 'T3', 'T4'], {
        T1: change({ name: 'A1' }, { name: 'T1' }),
        T2: change({ name: 'A2' }, { name: 'T2' }),
        T3: change({ name: 'A3' }, { name: 'T3' }),
      }),
    );
    expect((await r.check(version)).renames).toEqual([
      { tableId: r.t.T1, from: 'T1', to: 'A1', reasons: ['open_order'] },
      { tableId: r.t.T2, from: 'T2', to: 'A2', reasons: ['booking_today'] },
      { tableId: r.t.T3, from: 'T3', to: 'A3', reasons: [] },
    ]);
    expect((await r.publish(version)).status).toBe(201);
    expect((await r.tables()).map((t) => t.name).sort()).toEqual(['A1', 'A2', 'A3', 'T4']);
  });

  it('swaps names in one publish, and takes the name of a table it archives', async () => {
    const r = await restaurant();
    const version = await r.save(
      plan(r, ['T1', 'T2', 'T3'], {
        T1: change({ name: 'T2' }, { name: 'T1' }),
        T2: change({ name: 'T1' }, { name: 'T2' }),
        T3: change({ name: 'T4' }, { name: 'T3' }),
      }),
    );
    const res = await r.publish(version, { archive: [r.t.T4] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const names = new Map((await r.tables()).map((t) => [t.id, [t.name, t.archivedAt !== null]]));
    expect(names.get(r.t.T1!)).toEqual(['T2', false]);
    expect(names.get(r.t.T2!)).toEqual(['T1', false]);
    expect(names.get(r.t.T3!)).toEqual(['T4', false]);
    expect(names.get(r.t.T4!)).toEqual(['T4', true]);
    // A name another table in service still has: refused, nothing changes.
    const clash = await r.save(plan(r, ['T1'], { T1: change({ name: 'T1' }, { name: 'T2' }) }));
    const refused = await r.publish(clash);
    expect(refused.status).toBe(409);
    expect(code(refused)).toBe('pos.table_name_taken');
  });

  describe('publish race', () => {
    const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

    it('a booking waits for a publish that archives its table, then refuses it', async () => {
      const r = await restaurant();
      clock.set(new Date(at('18:00')));
      // A publish in progress: T2 locked for update, archived, not committed yet.
      let release!: () => void;
      const held = new Promise<void>((done) => (release = done));
      let locked!: () => void;
      const lockTaken = new Promise<void>((done) => (locked = done));
      const publishing = seed.as(r.org.id, (db) =>
        db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM dining_tables WHERE id = ${r.t.T2}::uuid FOR UPDATE`;
          await tx.diningTable.update({ where: { id: r.t.T2 }, data: { archivedAt: new Date() } });
          locked();
          await held;
        }),
      );
      await lockTaken;
      let settled = false;
      const booking = send(r.owner, 'post', '/reservations', {
        locationId: r.here,
        startsAt: at('20:00'),
        partySize: 2,
        tableIds: [r.t.T2],
        guest: { name: 'Weber' },
        force: true,
      }).then((res) => {
        settled = true;
        return res;
      });
      await sleep(400);
      expect(settled).toBe(false);
      release();
      await publishing;
      const res = await booking;
      expect(res.status).toBe(404);
      expect(code(res)).toBe('reservations.table_not_found');
    });

    it('a publish waits for a booking on a table it archives, then refuses to archive it', async () => {
      const r = await restaurant();
      clock.set(new Date(at('18:00')));
      const version = await r.save(plan(r, ['T1', 'T3', 'T4']));
      // A booking in progress: it holds T2 (as insertTables does) and writes itself on it, not committed yet.
      let release!: () => void;
      const held = new Promise<void>((done) => (release = done));
      let locked!: () => void;
      const lockTaken = new Promise<void>((done) => (locked = done));
      const booking = seed.as(r.org.id, (db) =>
        db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM dining_tables WHERE id = ${r.t.T2}::uuid AND archived_at IS NULL FOR KEY SHARE`;
          const guest = await tx.reservationGuest.create({
            data: { tenantId: r.org.id, name: 'Weber', locale: 'de' },
          });
          const { id } = await tx.reservation.create({
            data: {
              tenantId: r.org.id,
              locationId: r.here,
              number: `R-${uuidv7().slice(-12)}`,
              guestId: guest.id,
              partySize: 2,
              startsAt: new Date(at('20:00')),
              endsAt: new Date(at('21:30')),
              status: 'booked',
              source: 'staff',
            },
          });
          await tx.$executeRaw`
            INSERT INTO reservation_tables (tenant_id, reservation_id, location_id, table_id, period, blocking)
            VALUES (${r.org.id}::uuid, ${id}::uuid, ${r.here}::uuid, ${r.t.T2}::uuid,
                    tstzrange(${new Date(at('20:00'))}, ${new Date(at('21:30'))}, '[)'), true)`;
          locked();
          await held;
        }),
      );
      await lockTaken;
      let settled = false;
      const publishing = r.publish(version, { archive: [r.t.T2] }).then((res) => {
        settled = true;
        return res;
      });
      await sleep(400);
      expect(settled).toBe(false);
      release();
      await booking;
      // The publish read T2 only after the booking committed: it sees it and archives nothing.
      const res = await publishing;
      expect(res.status).toBe(409);
      expect(code(res)).toBe('pos.table_in_use');
      expect((await r.tables()).every((t) => t.archivedAt === null)).toBe(true);
    });
  });

  it('needs reservations.setup.edit and the reservations feature for booking fields', async () => {
    const r = await restaurant();
    const roleId = await seed.customRole(r.org.id, [
      'pos.tables.read',
      'pos.tables.edit',
      'reservations.bookings.read',
    ]);
    const userId = await seed.user();
    await seed.member(r.org.id, userId, roleId);
    const tablesOnly = { userId, orgId: r.org.id };
    const version = await r.save(plan(r, ['T1'], { T1: change({ minParty: 2 }, { minParty: 1 }) }));
    const denied = await r.publish(version, {}, tablesOnly);
    expect(denied.status).toBe(403);
    expect(details(denied)).toEqual({ permission: 'reservations.setup.edit' });
    // Without booking fields, that key isn't needed.
    const plain = await r.save(plan(r, ['T1'], { T1: change({ seats: 2 }, { seats: 4 }) }));
    expect((await r.publish(plain, {}, tablesOnly)).status).toBe(201);

    const again = await r.save(plan(r, ['T1'], { T1: change({ minParty: 2 }, { minParty: 1 }) }));
    await entitlements.setOverride(r.org.id, 'reservations', false, undefined, 'cli.entitlements');
    const off = await r.publish(again);
    expect(off.status).toBe(403);
    expect(code(off)).toBe('entitlements.feature_disabled');
    // Nothing was applied.
    await entitlements.setOverride(r.org.id, 'reservations', true, undefined, 'cli.entitlements');
    expect((await r.rules()).find((t) => t.id === r.t.T1)?.minParty).toBe(1);
  });

  it('keeps organizations apart', async () => {
    const a = await restaurant();
    const b = await restaurant();
    const res = await get(b.owner, `/pos/areas/${a.room}/floor-plan/versions/1/publish-check`);
    expect(res.status).toBe(404);
    expect(code(res)).toBe('pos.area_not_found');
    const archive = await send(b.owner, 'post', `/pos/areas/${b.room}/floor-plan/publish`, {
      version: 1,
      archive: [a.t.T2],
    });
    expect(archive.status).toBe(422);
    expect((await a.tables()).every((t) => t.archivedAt === null)).toBe(true);
  });
});
