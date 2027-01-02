import { describe, expect, it, vi } from 'vitest';
import { FiskalyHttpClient } from './fiskaly.client';
import { FiskalyError } from './fiskaly.types';

const SIGN = 'https://sign.test/api/v2';
const MGMT = 'https://mgmt.test/api/v0';
const ME = { apiKey: 'durby-key', apiSecret: 'durby-secret' };
const SUB = { apiKey: 'sub-key', apiSecret: 'sub-secret' };

function server(handler: (url: string, init: RequestInit) => [number, unknown]) {
  const calls: { url: string; method: string; auth: string | null; body: unknown }[] = [];
  const fetchImpl = vi.fn((url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    calls.push({
      url,
      method: init.method!,
      auth: headers.authorization ?? null,
      body: JSON.parse(init.body as string),
    });
    const [status, body] = handler(url, init);
    return Promise.resolve(Response.json(body, { status }));
  });
  return { calls, fetchImpl };
}

describe('FiskalyHttpClient (ADR 0090)', () => {
  it('authenticates once per key, sends bearer tokens and the SIGN DE paths', async () => {
    const { calls, fetchImpl } = server((url) =>
      url.endsWith('/auth')
        ? [200, { access_token: 'tok', access_token_expires_in: 86400 }]
        : [200, { _id: 'x', state: 'CREATED', serial_number: 's', admin_puk: 'puk' }],
    );
    const client = new FiskalyHttpClient(ME, SIGN, MGMT, fetchImpl as never);
    await client.createTss(SUB, 'tss-1', 'Durby – Main');
    await client.setTssState(SUB, 'tss-1', 'UNINITIALIZED');
    await client.putTransaction(SUB, 'tss-1', 'tx-1', 1, { state: 'ACTIVE', client_id: 'c-1' });
    expect(calls.map((c) => `${c.method} ${c.url.replace(SIGN, '')}`)).toEqual([
      'POST /auth',
      'PUT /tss/tss-1',
      'PATCH /tss/tss-1',
      'PUT /tss/tss-1/tx/tx-1?tx_revision=1',
    ]);
    expect(calls[0]!.body).toEqual({ api_key: 'sub-key', api_secret: 'sub-secret' });
    expect(calls[1]!.auth).toBe('Bearer tok');
  });

  it('renews the token near its end and once after a 401', async () => {
    let now = 0;
    let unauthorized = false;
    const { calls, fetchImpl } = server((url) => {
      if (url.endsWith('/auth'))
        return [200, { access_token: `t${calls.length}`, access_token_expires_in: 120 }];
      if (unauthorized) {
        unauthorized = false;
        return [401, { code: 'E_UNAUTHORIZED' }];
      }
      return [200, { _id: 'c', serial_number: 'till', state: 'REGISTERED', tss_id: 't' }];
    });
    const client = new FiskalyHttpClient(ME, SIGN, MGMT, fetchImpl as never, () => now);
    await client.createClient(SUB, 't', 'c', 'till');
    now = 70_000; // within a minute of expiry
    await client.createClient(SUB, 't', 'c', 'till');
    unauthorized = true;
    await client.createClient(SUB, 't', 'c', 'till');
    expect(calls.filter((c) => c.url.endsWith('/auth'))).toHaveLength(3);
  });

  it('creates managed organizations and their API keys with Durby’s key', async () => {
    // A JWT whose `organization` claim is Durby's own fiskaly organization.
    const jwt = `h.${Buffer.from(JSON.stringify({ organization: 'durby-org' })).toString('base64url')}.s`;
    const { calls, fetchImpl } = server((url) =>
      url.endsWith('/auth')
        ? [200, { access_token: jwt, access_token_expires_in: 86400 }]
        : url.endsWith('/api-keys')
          ? [200, { _id: 'k', key: 'sub-key', secret: 'sub-secret' }]
          : [200, { _id: 'org-1', name: 'Bistro' }],
    );
    const client = new FiskalyHttpClient(ME, SIGN, MGMT, fetchImpl as never);
    const org = await client.createOrganization({
      name: 'Bistro',
      addressLine1: 'Main 1',
      zip: '10115',
      town: 'Berlin',
    });
    expect(await client.createApiKey(org._id, 'durby-org-1')).toEqual({
      key: 'sub-key',
      secret: 'sub-secret',
    });
    expect(calls[0]).toMatchObject({ url: `${MGMT}/auth`, body: { api_key: 'durby-key' } });
    expect(calls[1]).toMatchObject({
      url: `${MGMT}/organizations`,
      body: { country_code: 'DEU', town: 'Berlin', managed_by_organization_id: 'durby-org' },
    });
  });

  it('reads a transaction back, and gives up on a slow answer when asked to (ADR 0114)', async () => {
    const urls: string[] = [];
    const client = new FiskalyHttpClient(ME, SIGN, MGMT, ((url: string, init: RequestInit) => {
      urls.push(`${init.method} ${url.replace(SIGN, '')}`);
      if (url.endsWith('/auth'))
        return Promise.resolve(
          Response.json({ access_token: 't', access_token_expires_in: 86400 }),
        );
      if (init.method === 'GET') return Promise.resolve(Response.json({ state: 'FINISHED' }));
      // Never answers; only the signal ends it.
      return new Promise((_, reject) =>
        init.signal!.addEventListener('abort', () =>
          reject(new DOMException('timed out', 'TimeoutError')),
        ),
      );
    }) as never);
    expect(await client.getTransaction(SUB, 't', 'tx-1')).toEqual({ state: 'FINISHED' });
    expect(urls[1]).toBe('GET /tss/t/tx/tx-1');
    const late = await client
      .putTransaction(
        SUB,
        't',
        'tx-1',
        1,
        { state: 'ACTIVE', client_id: 'c' },
        AbortSignal.timeout(20),
      )
      .catch((e: unknown) => e);
    expect(late).toMatchObject({ status: 0, retryable: true });
  });

  it('maps errors: 4xx final with the code, 5xx and network retryable, never the secret', async () => {
    const { fetchImpl } = server((url) =>
      url.endsWith('/auth')
        ? [200, { access_token: 't', access_token_expires_in: 86400 }]
        : url.includes('tx-bad')
          ? [422, { status_code: 422, code: 'E_TX_INVALID_STATE', message: 'bad state' }]
          : [503, { message: 'down' }],
    );
    const client = new FiskalyHttpClient(ME, SIGN, MGMT, fetchImpl as never);
    const bad = await client
      .putTransaction(SUB, 't', 'tx-bad', 2, { state: 'FINISHED', client_id: 'c' })
      .catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(FiskalyError);
    expect(bad).toMatchObject({ status: 422, code: 'E_TX_INVALID_STATE', retryable: false });
    const down = await client
      .putTransaction(SUB, 't', 'tx-2', 1, { state: 'ACTIVE', client_id: 'c' })
      .catch((e: unknown) => e);
    expect(down).toMatchObject({ status: 503, retryable: true });
    expect(String((down as Error).message)).not.toContain('sub-secret');
    const offline = new FiskalyHttpClient(ME, SIGN, MGMT, () =>
      Promise.reject(new TypeError('fetch failed')),
    );
    expect(await offline.createTss(SUB, 't', 'd').catch((e: unknown) => e)).toMatchObject({
      status: 0,
      retryable: true,
    });
  });
});
