import { type Device, deviceListResponseSchema } from '@durby/shared';
import request from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/platform/audit';
import { PrismaService } from '../src/platform/database';
import {
  type AuthTestKit,
  cookie,
  PASSWORD,
  refreshCookieOf,
  startAuthApp,
} from './support/auth-app';
import { withIdempotencyKey } from './support/idempotency';
import { RbacSeed, type SeededOrg } from './support/rbac';

/** docs/platform/auth.md → Devices (ADR 0100). */

const DEVICE_COOKIE = '__Secure-durby_device';
const PHONE =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
const MIN = 60_000;

describe('/devices', () => {
  let kit: AuthTestKit;
  let seed: RbacSeed;
  let a: SeededOrg;
  let b: SeededOrg;
  let owner: string;

  beforeAll(async () => {
    kit = await startAuthApp();
    seed = new RbacSeed(kit.app);
  });

  afterAll(async () => {
    await kit.close();
  });

  beforeEach(async () => {
    kit.clock.set(new Date());
    [a, b] = await Promise.all([seed.org('A'), seed.org('B')]);
    owner = await tokenAs(a, a.roles.owner);
  });

  async function tokenAs(org: SeededOrg, roleId: string) {
    const user = await kit.createUser();
    await seed.member(org.id, user.id, roleId);
    return seed.token(user.id, org.id);
  }

  async function person(...orgs: SeededOrg[]) {
    const user = await kit.createUser();
    for (const org of orgs) await seed.member(org.id, user.id, org.roles.waiter);
    return user;
  }

  /** A browser: keeps its cookies like a real one. */
  class Browser {
    device: string | null = null;
    refreshToken = '';
    access = '';
    private readonly client = kit.client();

    private cookies() {
      return [
        ...(this.device ? [`${DEVICE_COOKIE}=${this.device}`] : []),
        ...(this.refreshToken ? [cookie(this.refreshToken)] : []),
      ].join('; ');
    }

    private took(res: request.Response) {
      const set = (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
      const header = set.find((c) => c.startsWith(`${DEVICE_COOKIE}=`));
      if (header) {
        expect(header).toMatch(/; Path=\/api\/v1\/auth/);
        expect(header).toMatch(/; HttpOnly/);
        expect(header).toMatch(/; Secure/);
        this.device = header.split(';')[0]!.slice(DEVICE_COOKIE.length + 1);
      }
      if (res.status === 200) {
        this.refreshToken = refreshCookieOf(res);
        this.access = (res.body as { accessToken: string }).accessToken;
      }
      return res;
    }

    async login(email: string) {
      const res = await this.client
        .post('/login')
        .set('User-Agent', PHONE)
        .set('Cookie', this.cookies())
        .send({ email, password: PASSWORD });
      expect(res.status).toBe(200);
      return this.took(res);
    }

    async refresh() {
      return this.took(
        await this.client.post('/refresh').set('User-Agent', PHONE).set('Cookie', this.cookies()),
      );
    }

    async switchTo(org: SeededOrg) {
      const res = await this.client
        .post('/switch-organization')
        .set('Cookie', this.cookies())
        .auth(this.access, { type: 'bearer' })
        .send({ organizationId: org.id });
      expect(res.status).toBe(200);
      return this.took(res);
    }

    me() {
      return this.client.get('/me').auth(this.access, { type: 'bearer' });
    }
  }

  const get = (token: string) =>
    request(kit.server).get('/api/v1/devices').auth(token, { type: 'bearer' });

  const list = async (token = owner): Promise<Device[]> =>
    deviceListResponseSchema.parse((await get(token).expect(200)).body).data;

  const send = (
    method: 'post' | 'patch',
    path: string,
    body?: unknown,
    token = owner,
    key = uuidv7(),
  ) =>
    withIdempotencyKey(
      request(kit.server)[method](`/api/v1/devices/${path}`).auth(token, { type: 'bearer' }),
      key,
    ).send(body ?? {});

  const signOut = (id: string) => send('post', `${id}/sign-out`).expect(204);

  const actions = (org: SeededOrg) =>
    seed.as(org.id, async (db) =>
      (
        await db.auditLog.findMany({
          where: { entityType: 'device' },
          orderBy: { id: 'asc' },
          select: { action: true },
        })
      ).map((row) => row.action),
    );

  it('knows a device from its first sign-in on, for several people', async () => {
    const [anna, ben] = await Promise.all([person(a), person(a)]);
    const phone = new Browser();
    await phone.login(anna.email);
    expect(await list()).toEqual([
      {
        id: expect.any(String) as string,
        name: null,
        browser: 'chrome',
        system: 'android',
        lastSeenAt: kit.clock.now().toISOString(),
        lastUser: anna.email,
        signedIn: true,
        current: false,
      },
    ]);
    await phone.login(ben.email);
    const devices = await list();
    expect(devices.map((d) => d.lastUser)).toEqual([ben.email]);
    expect(await actions(a)).toEqual(['platform.device.registered']);
  });

  it('stores only the hash of the cookie', async () => {
    const phone = new Browser();
    await phone.login((await person(a)).email);
    const rows = await seed.as(a.id, (db) => db.device.findMany());
    expect(phone.device).toBeTruthy();
    expect(JSON.stringify(rows)).not.toContain(phone.device);
  });

  it('marks the device of the request', async () => {
    const admin = await kit.createUser();
    await seed.member(a.id, admin.id, a.roles.admin);
    const own = new Browser();
    await own.login(admin.email);
    await new Browser().login((await person(a)).email);
    const devices = await list(own.access);
    expect(devices.filter((d) => d.current).map((d) => d.lastUser)).toEqual([admin.email]);
  });

  it('learns the device of a sign-in from before, at its next renewal', async () => {
    const phone = new Browser();
    await phone.login((await person(a)).email);
    const raw = kit.app.get(PrismaService);
    const familyId = sid(phone.access);
    await raw.refreshToken.updateMany({ where: { familyId }, data: { deviceKeyHash: null } });
    expect((await list())[0]?.signedIn).toBe(false);
    await phone.refresh();
    expect((await list())[0]?.signedIn).toBe(true);
  });

  it('writes "last seen" at most every five minutes', async () => {
    const phone = new Browser();
    await phone.login((await person(a)).email);
    const start = kit.clock.now().getTime();
    kit.clock.set(new Date(start + 4 * MIN));
    await phone.refresh();
    expect((await list())[0]?.lastSeenAt).toBe(new Date(start).toISOString());
    kit.clock.set(new Date(start + 6 * MIN));
    await phone.refresh();
    expect((await list())[0]?.lastSeenAt).toBe(new Date(start + 6 * MIN).toISOString());
  });

  describe('sign-out', () => {
    it('ends everyone on that device at once, and nobody elsewhere', async () => {
      const [anna, ben] = await Promise.all([person(a), person(a)]);
      const lost = new Browser();
      await lost.login(ben.email);
      const lostBen = { access: lost.access, refresh: lost.refreshToken };
      await lost.login(anna.email);
      const laptop = new Browser();
      await laptop.login(anna.email);

      const id = (await list()).find((d) => d.lastUser === anna.email && d.id)!.id;
      const rows = await seed.as(a.id, (db) =>
        db.device.findMany({ orderBy: { createdAt: 'asc' } }),
      );
      expect([rows[0]!.id, rows[1]!.id]).toContain(id);
      await signOut(rows[0]!.id);

      await lost.me().expect(401);
      expect((await lost.refresh()).status).toBe(401);
      await request(kit.server)
        .get('/api/v1/auth/me')
        .auth(lostBen.access, { type: 'bearer' })
        .expect(401);
      await kit.client().post('/refresh').set('Cookie', cookie(lostBen.refresh)).expect(401);
      await laptop.me().expect(200);
      expect((await laptop.refresh()).status).toBe(200);

      const after = await list();
      expect(after.find((d) => d.id === rows[0]!.id)?.signedIn).toBe(false);
      expect(after.find((d) => d.id === rows[1]!.id)?.signedIn).toBe(true);
      expect(await actions(a)).toContain('platform.device.signed_out');

      // With the password it is back, as the same device.
      await lost.login(anna.email);
      expect(await list()).toHaveLength(2);
    });

    it('cannot be dodged by deleting the device cookie', async () => {
      const phone = new Browser();
      await phone.login((await person(a)).email);
      const [device] = await list();
      phone.device = null;
      await phone.refresh();
      await signOut(device!.id);
      await phone.me().expect(401);
      expect((await phone.refresh()).status).toBe(401);
    });

    it('cannot be dodged by switching to another organization', async () => {
      const phone = new Browser();
      await phone.login((await person(a, b)).email);
      await phone.switchTo(a);
      await phone.switchTo(b);
      const [device] = await list();
      await signOut(device!.id);
      expect((await phone.refresh()).status).toBe(401);
    });

    it('ends the sign-in also after a renewal whose answer was lost', async () => {
      const phone = new Browser();
      await phone.login((await person(a)).email);
      const [device] = await list();
      const before = phone.refreshToken;
      await phone.refresh();
      phone.refreshToken = before;
      expect((await phone.refresh()).status).toBe(200);
      await signOut(device!.id);
      expect((await phone.refresh()).status).toBe(401);
    });

    it('is replayed with the same key', async () => {
      const phone = new Browser();
      await phone.login((await person(a)).email);
      const [device] = await list();
      const key = uuidv7();
      for (let i = 0; i < 2; i++) {
        await send('post', `${device!.id}/sign-out`, {}, owner, key).expect(204);
      }
      const all = await actions(a);
      expect(all.filter((x) => x === 'platform.device.signed_out')).toHaveLength(1);
    });
  });

  it('renames, also back to no name', async () => {
    await new Browser().login((await person(a)).email);
    const [device] = await list();
    await send('patch', device!.id, { name: '  Bar tablet ' }).expect(204);
    await send('patch', device!.id, { name: 'Bar tablet' }).expect(204);
    expect((await list())[0]?.name).toBe('Bar tablet');
    await send('patch', device!.id, { name: null }).expect(204);
    expect((await list())[0]?.name).toBeNull();
    expect((await actions(a)).filter((x) => x === 'platform.device.renamed')).toHaveLength(2);
    await send('patch', device!.id, { name: '' }).expect(400);
  });

  it('is one device per organization, invisible to the others', async () => {
    const phone = new Browser();
    await phone.login((await person(a, b)).email);
    await phone.switchTo(a);
    await phone.switchTo(b);
    const other = await tokenAs(b, b.roles.owner);
    const [[inA], [inB]] = [await list(), await list(other)];
    expect(inA!.id).not.toBe(inB!.id);
    const res = await send('post', `${inA!.id}/sign-out`, {}, other).expect(404);
    expect(res.body).toMatchObject({ code: 'devices.not_found' });
    await send('patch', inA!.id, { name: 'x' }, other).expect(404);
    expect((await phone.refresh()).status).toBe(200);
  });

  it('a sign-out leaves sign-ins that never opened this organization alone', async () => {
    const phone = new Browser();
    await phone.login((await person(a)).email);
    await phone.login((await person(b)).email);
    const [device] = await list();
    await signOut(device!.id);
    expect((await phone.refresh()).status).toBe(200);
  });

  it('owners and admins change, managers only see, others nothing', async () => {
    await new Browser().login((await person(a)).email);
    const [device] = await list();
    const admin = await tokenAs(a, a.roles.admin);
    const manager = await tokenAs(a, a.roles.manager);
    const waiter = await tokenAs(a, a.roles.waiter);
    await send('patch', device!.id, { name: 'x' }, admin).expect(204);
    await get(manager).expect(200);
    await send('patch', device!.id, { name: 'y' }, manager).expect(403);
    await send('post', `${device!.id}/sign-out`, {}, manager).expect(403);
    await get(waiter).expect(403);
  });

  it('never blocks a sign-in', async () => {
    const broken = vi.spyOn(kit.app.get(AuditService), 'record').mockRejectedValue(new Error('x'));
    await new Browser().login((await person(a)).email);
    broken.mockRestore();
    expect(await list()).toEqual([]);
  });

  it('forgets devices not used for 90 days', async () => {
    await new Browser().login((await person(a)).email);
    await seed.as(a.id, (db) =>
      db.device.updateMany({ data: { lastSeenAt: new Date(Date.now() - 91 * 24 * 60 * MIN) } }),
    );
    expect(await list()).toEqual([]);
    await new Browser().login((await person(a)).email);
    expect(await seed.as(a.id, (db) => db.device.count())).toBe(1);
  });
});

const sid = (token: string): string =>
  (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sid: string }).sid;
