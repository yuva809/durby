import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  billingCustomerListResponseSchema,
  billingCustomerSchema,
  businessProfileSchema,
  EMPTY_BUSINESS_PROFILE,
  type SystemRole,
} from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/** docs/modules/billing.md (ADR 0101): business details and invoice customers. */

const PROFILE = '/organization/business-profile';
const CUSTOMERS = '/billing/customers';
const IBAN = 'DE89370400440532013000';
const ACME = {
  name: 'Acme GmbH',
  contact: 'Kim Beispiel',
  street: 'Hauptstr. 1',
  postalCode: '80331',
  city: 'München',
  email: 'rechnung@acme.test',
};

describe('billing (ADR 0101)', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;
  let org: SeededOrg;
  let owner: string;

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

  beforeEach(async () => {
    org = await newOrg('full');
    owner = await as(org, 'owner');
  });

  async function newOrg(plan: 'inventory' | 'full') {
    const o = await seed.org();
    await entitlements.setPlan(o.id, plan, 'cli.entitlements');
    return o;
  }

  async function as(o: SeededOrg, role: SystemRole, locations?: string[]) {
    const userId = await seed.user();
    await seed.member(o.id, userId, o.roles[role], { locations });
    return seed.token(userId, o.id);
  }

  const get = (token: string, path: string) =>
    request(server).get(`/api/v1${path}`).auth(token, { type: 'bearer' });
  const send = (
    method: 'post' | 'patch',
    token: string,
    path: string,
    body: object,
    key = uuidv7(),
  ) =>
    withIdempotencyKey(
      request(server)[method](`/api/v1${path}`).auth(token, { type: 'bearer' }),
      key,
    ).send(body);

  const profile = async (token = owner) =>
    businessProfileSchema.parse((await get(token, PROFILE).expect(200)).body);
  const customers = async (token = owner, query = '') =>
    billingCustomerListResponseSchema.parse(
      (await get(token, `${CUSTOMERS}${query}`).expect(200)).body,
    ).data;
  const create = async (body: object = ACME, key?: string) =>
    billingCustomerSchema.parse((await send('post', owner, CUSTOMERS, body, key).expect(201)).body);

  const audit = () =>
    seed.as(org.id, (db) =>
      db.auditLog.findMany({
        where: { entityType: { in: ['business_profile', 'billing_customer'] } },
        orderBy: { id: 'asc' },
        select: { action: true, before: true, after: true },
      }),
    );

  describe('business details', () => {
    it('start empty, are saved piece by piece, and can be emptied again', async () => {
      expect(await profile()).toEqual(EMPTY_BUSINESS_PROFILE);
      await send('patch', owner, PROFILE, { legalName: 'Bistro GmbH', city: 'Köln' }).expect(200);
      await send('patch', owner, PROFILE, { iban: 'de89 3704 0044 0532 0130 00' }).expect(200);
      await send('patch', owner, PROFILE, { city: null }).expect(200);
      expect(await profile()).toEqual({
        ...EMPTY_BUSINESS_PROFILE,
        legalName: 'Bistro GmbH',
        iban: IBAN,
      });
    });

    it('refuse typing mistakes', async () => {
      for (const body of [
        { iban: 'DE89370400440532013001' },
        { vatId: 'DE136695977' },
        { bic: 'X' },
        { email: 'x' },
        { country: 'XX' },
        { legalName: ' ' },
      ])
        await send('patch', owner, PROFILE, body).expect(400);
    });

    it('two first saves at once both stay', async () => {
      const [a, b] = await Promise.all([
        send('patch', owner, PROFILE, { legalName: 'A' }),
        send('patch', owner, PROFILE, { city: 'B' }),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(await profile()).toMatchObject({ legalName: 'A', city: 'B' });
    });

    it('audit names the changed fields, never the values; the same again writes nothing', async () => {
      const body = { iban: IBAN, directors: 'Kim Beispiel' };
      await send('patch', owner, PROFILE, body).expect(200);
      await send('patch', owner, PROFILE, body).expect(200);
      const rows = await audit();
      expect(rows.map((r) => r.action)).toEqual(['platform.business_profile.updated']);
      expect(rows[0]!.after).toMatchObject({ changedFields: 'directors, iban' });
      expect(JSON.stringify(rows)).not.toContain(IBAN);
      expect(JSON.stringify(rows)).not.toContain('Beispiel');
    });

    it('owners and admins change, managers see, others nothing; also without billing', async () => {
      const small = await newOrg('inventory');
      await send('patch', await as(small, 'admin'), PROFILE, { city: 'Ulm' }).expect(200);
      const manager = await as(small, 'manager');
      expect((await profile(manager)).city).toBe('Ulm');
      await send('patch', manager, PROFILE, { city: 'X' }).expect(403);
      await get(await as(small, 'waiter'), PROFILE).expect(403);
    });

    it('belong to one organization', async () => {
      await send('patch', owner, PROFILE, { legalName: 'Secret' }).expect(200);
      const other = await as(await newOrg('full'), 'owner');
      expect(await profile(other)).toEqual(EMPTY_BUSINESS_PROFILE);
      await send('patch', other, PROFILE, { legalName: 'Other' }).expect(200);
      expect((await profile()).legalName).toBe('Secret');
    });
  });

  describe('customers', () => {
    it('are numbered, and pay within 14 days in Germany unless said otherwise', async () => {
      const first = await create();
      expect(first).toMatchObject({
        ...ACME,
        number: 'C-000001',
        country: 'DE',
        paymentDays: 14,
        vatId: null,
        archivedAt: null,
      });
      expect((await create()).number).toBe('C-000002');
      const numbers = await Promise.all([create(), create(), create()]);
      expect(new Set(numbers.map((c) => c.number)).size).toBe(3);
    });

    it('a replayed request adds one', async () => {
      const key = uuidv7();
      expect((await create(ACME, key)).id).toBe((await create(ACME, key)).id);
      expect(await customers()).toHaveLength(1);
    });

    it('refuse missing addresses and typing mistakes', async () => {
      for (const body of [
        { name: 'A' },
        { ...ACME, vatId: 'DE1' },
        { ...ACME, paymentDays: 366 },
        { ...ACME, email: 'x' },
        { ...ACME, number: 'C-1' },
      ])
        await send('post', owner, CUSTOMERS, body).expect(400);
      expect(await customers()).toEqual([]);
    });

    it('are edited, archived and restored', async () => {
      const { id } = await create();
      const path = `${CUSTOMERS}/${id}`;
      await send('patch', owner, path, { vatId: 'de136695976', contact: null }).expect(200);
      await send('patch', owner, path, { vatId: 'DE136695976' }).expect(200);
      expect((await customers())[0]).toMatchObject({ vatId: 'DE136695976', contact: null });
      await send('patch', owner, path, { archived: true }).expect(200);
      await send('patch', owner, path, { archived: true }).expect(200);
      expect(await customers()).toEqual([]);
      expect((await customers(owner, '?includeArchived=true'))[0]!.archivedAt).not.toBeNull();
      await send('patch', owner, path, { archived: false }).expect(200);
      expect(await customers()).toHaveLength(1);

      const rows = await audit();
      expect(rows.map((r) => r.action)).toEqual([
        'billing.customer.created',
        'billing.customer.updated',
        'billing.customer.archived',
        'billing.customer.restored',
      ]);
      const { changedFields } = rows[1]!.after as { changedFields: string };
      expect(changedFields.split(', ').sort()).toEqual(['contact', 'vatId']);
      for (const value of ['Acme', 'Beispiel', 'rechnung@', 'DE136695976'])
        expect(JSON.stringify(rows)).not.toContain(value);
    });

    it('managers add and edit but do not archive; waiters and one-branch managers see nothing', async () => {
      const { id } = await create();
      const manager = await as(org, 'manager');
      await send('post', manager, CUSTOMERS, ACME).expect(201);
      await send('patch', manager, `${CUSTOMERS}/${id}`, { city: 'Bonn' }).expect(200);
      await send('patch', manager, `${CUSTOMERS}/${id}`, { archived: true }).expect(403);
      await get(await as(org, 'waiter'), CUSTOMERS).expect(403);
      await get(await as(org, 'manager', [org.locations[0]]), CUSTOMERS).expect(403);
    });

    it('need the billing feature', async () => {
      const token = await as(await newOrg('inventory'), 'owner');
      const res = await get(token, CUSTOMERS).expect(403);
      expect(res.body).toMatchObject({ code: 'entitlements.feature_disabled' });
      await send('post', token, CUSTOMERS, ACME).expect(403);
    });

    it('belong to one organization', async () => {
      const { id } = await create();
      const other = await as(await newOrg('full'), 'owner');
      expect(await customers(other, '?includeArchived=true')).toEqual([]);
      const res = await send('patch', other, `${CUSTOMERS}/${id}`, { name: 'X' }).expect(404);
      expect(res.body).toMatchObject({ code: 'billing.customer_not_found' });
      await send('patch', owner, `${CUSTOMERS}/nonsense`, { name: 'X' }).expect(404);
    });
  });
});
