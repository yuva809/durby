import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionStore, REFRESH_LOCK, type SessionStoreDeps } from './session';

const user = { id: uuidv7(), email: 'a@b.test', locale: 'en' };
const org = { id: uuidv7(), name: 'Org' };
const sessionBody = (accessToken = 'access-1', activeOrganizationId: string | null = org.id) => ({
  accessToken,
  expiresIn: 600,
  user,
  organizations: [org],
  activeOrganizationId,
  activeRole: null,
  activePermissions: [],
  activeFeatures: [],
});
const error = (status: number, code: string) => Response.json({ code, message: 'x' }, { status });

function setup(responses: (Response | Error)[] = [], extra: Partial<SessionStoreDeps> = {}) {
  const queue = [...responses];
  const fetchImpl = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
    () => {
      const next = queue.shift() ?? Response.json(sessionBody());
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  );
  const timers: { fn: () => void; ms: number }[] = [];
  const store = createSessionStore({
    fetch: fetchImpl,
    now: () => 1_000_000,
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    clearTimer: () => undefined,
    ...extra,
  });
  return { store, fetchImpl, timers };
}

const call = (fetchImpl: ReturnType<typeof setup>['fetchImpl'], i: number) => {
  const [url, init] = fetchImpl.mock.calls[i] ?? [];
  return { url, init: init ?? {}, headers: new Headers(init?.headers) };
};

describe('session store', () => {
  it('login stores the session in memory and schedules a refresh before expiry', async () => {
    const { store, fetchImpl, timers } = setup([Response.json(sessionBody())]);
    expect(await store.login('a@b.test', 'pw')).toEqual({ ok: true });
    expect(store.get()).toEqual({
      user,
      organizations: [org],
      activeOrganizationId: org.id,
      activeRole: null,
      activePermissions: [],
      activeFeatures: [],
      passwordChangeRequired: false,
      accessToken: 'access-1',
      expiresAt: 1_000_000 + 600_000,
    });
    expect(call(fetchImpl, 0)).toMatchObject({
      url: '/api/v1/auth/login',
      init: {
        method: 'POST',
        credentials: 'same-origin',
        body: '{"email":"a@b.test","password":"pw"}',
      },
    });
    expect(timers.at(-1)?.ms).toBe(540_000);
  });

  it('returns the error code of a failed login and keeps no session', async () => {
    const { store } = setup([error(401, 'auth.invalid_credentials')]);
    expect(await store.login('a@b.test', 'nope')).toEqual({
      ok: false,
      code: 'auth.invalid_credentials',
    });
    expect(store.get()).toBeNull();
  });

  it('runs one refresh for concurrent callers', async () => {
    const { store, fetchImpl } = setup();
    const results = await Promise.all([store.refresh(), store.refresh(), store.refresh()]);
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(call(fetchImpl, 0).url).toBe('/api/v1/auth/refresh');
  });

  it('refreshes under a Web Lock so tabs never rotate the cookie at the same time', async () => {
    const names: string[] = [];
    const request = <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      names.push(name);
      return fn();
    };
    const { store } = setup([], { locks: { request } });
    await store.refresh();
    expect(names).toEqual([REFRESH_LOCK]);
  });

  it('the scheduled refresh renews the token', async () => {
    const { store, timers } = setup([
      Response.json(sessionBody('access-1')),
      Response.json(sessionBody('access-2')),
    ]);
    await store.login('a@b.test', 'pw');
    timers.at(-1)?.fn();
    await vi.waitFor(() => expect(store.get()?.accessToken).toBe('access-2'));
  });

  it('ends the session when the refresh token is dead, but not on transient errors', async () => {
    const { store } = setup([
      Response.json(sessionBody()),
      error(503, 'auth.unavailable'),
      error(429, 'auth.rate_limited'),
      new Error('network down'),
      error(401, 'auth.refresh_reused'),
    ]);
    await store.login('a@b.test', 'pw');
    expect((await store.refresh()).ok).toBe(false);
    expect((await store.refresh()).ok).toBe(false);
    expect((await store.refresh()).ok).toBe(false);
    expect(store.get()).not.toBeNull();
    expect(await store.refresh()).toEqual({ ok: false, code: 'auth.refresh_reused' });
    expect(store.get()).toBeNull();
  });

  it('logout calls the api and clears the session even if the call fails', async () => {
    const { store, fetchImpl } = setup([Response.json(sessionBody()), new Error('offline')]);
    const seen: unknown[] = [];
    store.subscribe((s) => seen.push(s));
    await store.login('a@b.test', 'pw');
    await expect(store.logout()).rejects.toThrow('offline');
    expect(store.get()).toBeNull();
    expect(seen.at(-1)).toBeNull();
    expect(call(fetchImpl, 1).url).toBe('/api/v1/auth/logout');
  });

  it('switchOrganization sends the access token and adopts the new session', async () => {
    const other = uuidv7();
    const { store, fetchImpl } = setup([
      Response.json(sessionBody('access-1')),
      Response.json(sessionBody('access-2', other)),
    ]);
    await store.login('a@b.test', 'pw');
    expect(await store.switchOrganization(other)).toEqual({ ok: true });
    const { url, init, headers } = call(fetchImpl, 1);
    expect(url).toBe('/api/v1/auth/switch-organization');
    expect(headers.get('Authorization')).toBe('Bearer access-1');
    expect(init.body).toBe(JSON.stringify({ organizationId: other }));
    expect(store.get()).toMatchObject({ accessToken: 'access-2', activeOrganizationId: other });
  });

  it('apiFetch adds the bearer token and retries once after refreshing on 401', async () => {
    const { store, fetchImpl } = setup([
      Response.json(sessionBody('access-1')),
      error(401, 'auth.unauthenticated'),
      Response.json(sessionBody('access-2')),
      Response.json({ hello: 'world' }),
    ]);
    await store.login('a@b.test', 'pw');
    const res = await store.apiFetch('/api/v1/something');
    expect(await res.json()).toEqual({ hello: 'world' });
    expect(call(fetchImpl, 1).headers.get('Authorization')).toBe('Bearer access-1');
    expect(call(fetchImpl, 2).url).toBe('/api/v1/auth/refresh');
    expect(call(fetchImpl, 3).headers.get('Authorization')).toBe('Bearer access-2');
  });

  describe('never persists the token', () => {
    const touched: string[] = [];
    const trap = (name: string) =>
      new Proxy(
        {},
        {
          get: (_t, prop) => {
            touched.push(`${name}.${String(prop)}`);
            return () => undefined;
          },
        },
      );

    beforeEach(() => {
      touched.length = 0;
      vi.stubGlobal('localStorage', trap('localStorage'));
      vi.stubGlobal('sessionStorage', trap('sessionStorage'));
      vi.stubGlobal('document', trap('document'));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('opened offline, sends nothing until the same person is signed in again (ADR 0099)', async () => {
      const { store, fetchImpl } = setup([
        new TypeError('offline'),
        Response.json(sessionBody('access-1', uuidv7())),
      ]);
      const me = { ...sessionBody(), passwordChangeRequired: false };
      store.openOffline(me);
      expect(store.get()).toMatchObject({ offline: true, accessToken: '' });
      await expect(store.apiFetch('/api/v1/x')).rejects.toThrow();
      // Back, but in another organization.
      await expect(store.apiFetch('/api/v1/x')).rejects.toThrow();
      expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
        '/api/v1/auth/refresh',
        '/api/v1/auth/refresh',
      ]);
      store.openOffline(me);
      expect(store.get()).toMatchObject({ accessToken: 'access-1' });
    });

    it('opened offline, carries on once the api answers', async () => {
      const { store, fetchImpl } = setup([Response.json(sessionBody()), Response.json({})]);
      store.openOffline({ ...sessionBody(), passwordChangeRequired: false });
      await store.apiFetch('/api/v1/x');
      expect(call(fetchImpl, 1).headers.get('Authorization')).toBe('Bearer access-1');
    });

    it('tells an outage from a refusal', async () => {
      const { store } = setup([new Response(null, { status: 502 }), error(403, 'auth.forbidden')]);
      expect(await store.refresh()).toMatchObject({ unreachable: true });
      expect(await store.refresh()).not.toHaveProperty('unreachable');
    });

    it('no flow touches localStorage, sessionStorage or document (cookies)', async () => {
      const { store } = setup();
      await store.login('a@b.test', 'pw');
      await store.refresh();
      await store.switchOrganization(org.id);
      await store.apiFetch('/api/v1/x');
      await store.logout();
      expect(touched).toEqual([]);
    });

    it('no web source file mentions browser storage or document.cookie', () => {
      const root = join(__dirname, '..', '..');
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          if (['node_modules', '.next'].includes(name)) continue;
          const path = join(dir, name);
          if (statSync(path).isDirectory()) walk(path);
          else if (/\.tsx?$/.test(name) && !name.endsWith('.test.ts')) files.push(path);
        }
      };
      walk(join(root, 'app'));
      walk(join(root, 'lib'));
      // Three exceptions. ADR 0098: orders waiting for a connection. ADR 0099: what the till opens with offline. ADR 0047: which email is signed in in which account slot. Never a token.
      const accountsList = join(root, 'lib', 'auth', 'accounts.ts');
      const orderQueue = join(root, 'lib', 'offline', 'queue-db.ts');
      const till = join(root, 'lib', 'offline', 'till-db.ts');
      const offenders = files.filter(
        (f) =>
          f !== accountsList &&
          f !== orderQueue &&
          f !== till &&
          /localStorage|sessionStorage|indexedDB|document\.cookie/.test(readFileSync(f, 'utf8')),
      );
      expect(offenders).toEqual([]);
      for (const file of [accountsList, orderQueue, till])
        expect(readFileSync(file, 'utf8')).not.toMatch(/token|accessToken|password/i);
    });

    it('sends the account slot on auth calls and switches accounts only on success (ADR 0047)', async () => {
      const { store, fetchImpl } = setup(
        [
          Response.json(sessionBody('access-0')),
          error(401, 'auth.refresh_invalid'),
          Response.json(sessionBody('access-2')),
        ],
        { slot: 0 },
      );
      await store.refresh();
      expect(call(fetchImpl, 0).headers.get('X-Durby-Account')).toBe('0');

      // A dead slot: nothing changes.
      expect(await store.selectAccount(1)).toEqual({ ok: false, code: 'auth.refresh_invalid' });
      expect(call(fetchImpl, 1).headers.get('X-Durby-Account')).toBe('1');
      expect(store.slot()).toBe(0);
      expect(store.get()?.accessToken).toBe('access-0');

      expect(await store.selectAccount(2)).toEqual({ ok: true });
      expect(store.slot()).toBe(2);
      expect(store.get()?.accessToken).toBe('access-2');

      // Signing out another slot leaves this tab's session alone.
      await store.logoutSlot(0);
      expect(call(fetchImpl, 3)).toMatchObject({ url: '/api/v1/auth/logout' });
      expect(call(fetchImpl, 3).headers.get('X-Durby-Account')).toBe('0');
      expect(store.get()?.accessToken).toBe('access-2');
    });

    it('signs in another account into its slot', async () => {
      const { store, fetchImpl } = setup([Response.json(sessionBody('access-3'))]);
      expect(await store.login('b@b.test', 'pw', 3)).toEqual({ ok: true });
      expect(call(fetchImpl, 0).headers.get('X-Durby-Account')).toBe('3');
      expect(store.slot()).toBe(3);
    });
  });
});
