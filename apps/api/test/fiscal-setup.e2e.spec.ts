import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { SystemRole } from '@durby/shared';
import request from 'supertest';
import type { App } from 'supertest/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { FakeFiskaly } from '../src/modules/fiscal/fake-fiskaly';
import { FISCAL_OPTIONS, FISCAL_SECRETS, FISKALY } from '../src/modules/fiscal/fiscal.tokens';
import { SecretBox } from '../src/modules/fiscal/secret-box';
import { EntitlementsAdmin } from '../src/platform/config/entitlements';
import { RbacSeed, type SeededOrg } from './support/rbac';

/** docs/modules/fiscal.md (ADR 0090): switching a location's TSE on at fiskaly (the fake). */
describe('fiscal: setup', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  let entitlements: EntitlementsAdmin;
  const fiskaly = new FakeFiskaly();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FISKALY)
      .useValue(fiskaly)
      .overrideProvider(FISCAL_SECRETS)
      .useValue(new SecretBox('c'.repeat(64)))
      .compile();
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

  async function restaurant(address: string | null = 'Hauptstraße 1, 10115 Berlin') {
    const org = await seed.org();
    await entitlements.setPlan(org.id, 'full', 'cli.entitlements');
    await seed.as(org.id, (db) =>
      db.location.update({ where: { id: org.locations[0] }, data: { address } }),
    );
    return { org, owner: await memberToken(org, 'owner'), here: org.locations[0] };
  }

  const enable = (token: string, locationId: string) =>
    request(server)
      .post('/api/v1/fiscal/units')
      .auth(token, { type: 'bearer' })
      .send({ locationId });

  it('creates the organization, TSS and till at fiskaly, and keeps secrets sealed', async () => {
    const r = await restaurant();
    const res = await enable(r.owner, r.here).expect(200);
    expect(res.body).toMatchObject({ locationId: r.here, state: 'ready', lastError: null });
    expect((res.body as { tssSerial: string }).tssSerial).toMatch(/^[0-9a-f]{64}$/);
    const unit = await seed.as(r.org.id, (db) => db.fiscalUnit.findFirstOrThrow());
    expect(unit.apiSecretSealed).toMatch(/^v1\./);
    expect(unit.adminPinSealed).toMatch(/^v1\./);
    // Again: nothing new.
    const before = fiskaly.calls.length;
    await enable(r.owner, r.here).expect(200);
    expect(fiskaly.calls.length).toBe(before);
  });

  it('continues a setup that stopped while fiskaly was down', async () => {
    const r = await restaurant();
    fiskaly.down = true;
    expect((await enable(r.owner, r.here).expect(200)).body).toMatchObject({ state: 'pending' });
    fiskaly.down = false;
    expect((await enable(r.owner, r.here).expect(200)).body).toMatchObject({ state: 'ready' });
  });

  it('needs an address for the tax office, and the owner', async () => {
    const r = await restaurant(null);
    expect(((await enable(r.owner, r.here).expect(422)).body as { code: string }).code).toBe(
      'fiscal.address_missing',
    );
    const waiter = await memberToken(r.org, 'waiter');
    await enable(waiter, r.here).expect(403);
    const list = await request(server)
      .get('/api/v1/fiscal/units')
      .auth(r.owner, { type: 'bearer' })
      .expect(200);
    expect(list.body).toEqual({ data: [] });
  });
});

/** Shared mode (testing only): Durby's own key serves every location, no managed organization is created. */
describe('fiscal: setup in shared mode', () => {
  let app: INestApplication;
  let server: App;
  let seed: RbacSeed;
  const fiskaly = new FakeFiskaly();
  fiskaly.registerKey('durby-key', 'durby-secret');

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FISKALY)
      .useValue(fiskaly)
      .overrideProvider(FISCAL_SECRETS)
      .useValue(new SecretBox('e'.repeat(64)))
      .overrideProvider(FISCAL_OPTIONS)
      .useValue({ shared: { apiKey: 'durby-key', apiSecret: 'durby-secret' } })
      .compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    server = app.getHttpServer() as App;
    seed = new RbacSeed(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('sets the TSS up with Durby\u2019s key and creates no organization', async () => {
    const org = await seed.org();
    await app.get(EntitlementsAdmin).setPlan(org.id, 'full', 'cli.entitlements');
    const userId = await seed.user();
    await seed.member(org.id, userId, org.roles.owner);
    const owner = await seed.token(userId, org.id);
    await seed.as(org.id, (db) =>
      db.location.update({
        where: { id: org.locations[0] },
        data: { address: 'Markt 2, 20095 Hamburg' },
      }),
    );
    const res = await request(server)
      .post('/api/v1/fiscal/units')
      .auth(owner, { type: 'bearer' })
      .send({ locationId: org.locations[0] })
      .expect(200);
    expect(res.body).toMatchObject({ state: 'ready' });
    expect(fiskaly.calls).not.toContain('createOrganization');
    const unit = await seed.as(org.id, (db) => db.fiscalUnit.findFirstOrThrow());
    expect(unit).toMatchObject({ apiKey: 'durby-key', fiskalyOrganizationId: null });
  });
});
