import {
  type ApiKey,
  type DsfinvkCashRegister,
  type DsfinvkClosing,
  type DsfinvkExport,
  type FiskalyApi,
  type FiskalyCredentials,
  FiskalyError,
  type ManagedOrganization,
  type Transaction,
  type Tss,
  type TssClient,
  type TxRequest,
} from './fiskaly.types';

export const FISKALY_SIGN_URL = 'https://kassensichv-middleware.fiskaly.com/api/v2';
export const FISKALY_MANAGEMENT_URL = 'https://dashboard.fiskaly.com/api/v0';
export const FISKALY_DSFINVK_URL = 'https://dsfinvk.fiskaly.com/api/v1';

/** Re-authenticate this long before the token runs out. */
const EARLY_MS = 60_000;
const TIMEOUT_MS = 15_000;

interface Token {
  value: string;
  expiresAt: number;
  /** The fiskaly organization the key belongs to (the token's `organization` claim). */
  organizationId: string | null;
}

/** The `organization` claim of a fiskaly access token (a JWT); null when it has none. */
export function tokenOrganization(token: string): string | null {
  try {
    const payload = token.split('.')[1] ?? '';
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      organization?: unknown;
    };
    return typeof claims.organization === 'string' ? claims.organization : null;
  } catch {
    return null;
  }
}

/**
 * fiskaly over HTTPS (ADR 0090): Durby's own key for the Management API (managed organization per Durby organization,
 * its API key), and each managed organization's key for SIGN DE. Tokens are cached per key until shortly before they
 * expire and renewed once on a 401. Secrets never reach a log or an error message.
 */
export class FiskalyHttpClient implements FiskalyApi {
  private readonly tokens = new Map<string, Token>();

  constructor(
    private readonly management: FiskalyCredentials,
    private readonly signUrl: string = FISKALY_SIGN_URL,
    private readonly managementUrl: string = FISKALY_MANAGEMENT_URL,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly dsfinvkUrl: string = FISKALY_DSFINVK_URL,
  ) {}

  async createOrganization(input: {
    name: string;
    addressLine1: string;
    zip: string;
    town: string;
  }): Promise<ManagedOrganization> {
    // fiskaly lets an API key create managed organizations only: under Durby's own organization (from its token).
    await this.token(this.managementUrl, this.management);
    const owner = this.tokens.get(
      this.tokenKey(this.managementUrl, this.management),
    )?.organizationId;
    if (!owner) throw new FiskalyError('fiskaly token has no organization', 502, null, false);
    return this.call<ManagedOrganization>(
      this.managementUrl,
      this.management,
      'POST',
      '/organizations',
      {
        name: input.name,
        address_line1: input.addressLine1,
        zip: input.zip,
        town: input.town,
        country_code: 'DEU',
        managed_by_organization_id: owner,
      },
    );
  }

  async createApiKey(
    organizationId: string,
    name: string,
  ): Promise<{ key: string; secret: string }> {
    const answer = await this.call<ApiKey>(
      this.managementUrl,
      this.management,
      'POST',
      `/organizations/${organizationId}/api-keys`,
      { name, status: 'enabled' },
    );
    if (!answer.secret) throw new FiskalyError('fiskaly returned no API secret', 502, null, false);
    return { key: answer.key, secret: answer.secret };
  }

  createTss(as: FiskalyCredentials, tssId: string, description: string): Promise<Tss> {
    return this.call<Tss>(this.signUrl, as, 'PUT', `/tss/${tssId}`, {
      description: description.slice(0, 100),
    });
  }

  setTssState(
    as: FiskalyCredentials,
    tssId: string,
    state: 'UNINITIALIZED' | 'INITIALIZED' | 'DISABLED',
  ): Promise<Tss> {
    return this.call<Tss>(this.signUrl, as, 'PATCH', `/tss/${tssId}`, { state });
  }

  async changeAdminPin(
    as: FiskalyCredentials,
    tssId: string,
    adminPuk: string,
    newPin: string,
  ): Promise<void> {
    await this.call(this.signUrl, as, 'PATCH', `/tss/${tssId}/admin`, {
      admin_puk: adminPuk,
      new_admin_pin: newPin,
    });
  }

  async adminLogin(as: FiskalyCredentials, tssId: string, pin: string): Promise<void> {
    await this.call(this.signUrl, as, 'POST', `/tss/${tssId}/admin/auth`, { admin_pin: pin });
  }

  async adminLogout(as: FiskalyCredentials, tssId: string): Promise<void> {
    await this.call(this.signUrl, as, 'POST', `/tss/${tssId}/admin/logout`, {});
  }

  createClient(
    as: FiskalyCredentials,
    tssId: string,
    clientId: string,
    serial: string,
  ): Promise<TssClient> {
    return this.call<TssClient>(this.signUrl, as, 'PUT', `/tss/${tssId}/client/${clientId}`, {
      serial_number: serial.trim().slice(0, 70),
    });
  }

  putTransaction(
    as: FiskalyCredentials,
    tssId: string,
    txId: string,
    revision: number,
    body: TxRequest,
    signal?: AbortSignal,
  ): Promise<Transaction> {
    return this.call<Transaction>(
      this.signUrl,
      as,
      'PUT',
      `/tss/${tssId}/tx/${txId}?tx_revision=${revision}`,
      body,
      signal,
    );
  }

  getTransaction(
    as: FiskalyCredentials,
    tssId: string,
    txId: string,
    signal?: AbortSignal,
  ): Promise<Transaction> {
    return this.call<Transaction>(
      this.signUrl,
      as,
      'GET',
      `/tss/${tssId}/tx/${txId}`,
      undefined,
      signal,
    );
  }

  async upsertCashRegister(
    as: FiskalyCredentials,
    clientId: string,
    body: DsfinvkCashRegister,
  ): Promise<void> {
    await this.call(this.dsfinvkUrl, as, 'PUT', `/cash_registers/${clientId}`, body);
  }

  async insertCashPointClosing(
    as: FiskalyCredentials,
    closingId: string,
    body: DsfinvkClosing,
  ): Promise<void> {
    await this.call(this.dsfinvkUrl, as, 'PUT', `/cash_point_closings/${closingId}`, body);
  }

  triggerExport(
    as: FiskalyCredentials,
    exportId: string,
    range: { business_date_start: string; business_date_end: string },
  ): Promise<DsfinvkExport> {
    return this.call<DsfinvkExport>(this.dsfinvkUrl, as, 'PUT', `/exports/${exportId}`, range);
  }

  getExport(as: FiskalyCredentials, exportId: string): Promise<DsfinvkExport> {
    return this.call<DsfinvkExport>(this.dsfinvkUrl, as, 'GET', `/exports/${exportId}`, undefined);
  }

  async downloadExport(as: FiskalyCredentials, exportId: string): Promise<Buffer> {
    const res = await this.raw(this.dsfinvkUrl, as, 'GET', `/exports/${exportId}/download`);
    return Buffer.from(await res.arrayBuffer());
  }

  private async raw(
    base: string,
    as: FiskalyCredentials,
    method: string,
    path: string,
    retried = false,
  ): Promise<Response> {
    const token = await this.token(base, as);
    const res = await this.send(`${base}${path}`, method, undefined, token);
    if (res.status === 401 && !retried) {
      this.tokens.delete(this.tokenKey(base, as));
      return this.raw(base, as, method, path, true);
    }
    if (!res.ok) throw await errorOf(res);
    return res;
  }

  private async call<T>(
    base: string,
    as: FiskalyCredentials,
    method: string,
    path: string,
    body: unknown,
    signal?: AbortSignal,
    retried = false,
  ): Promise<T> {
    const token = await this.token(base, as, signal);
    const res = await this.send(`${base}${path}`, method, body, token, signal);
    if (res.status === 401 && !retried) {
      this.tokens.delete(this.tokenKey(base, as));
      return this.call<T>(base, as, method, path, body, signal, true);
    }
    if (!res.ok) throw await errorOf(res);
    return await answerOf<T>(res);
  }

  private tokenKey(base: string, as: FiskalyCredentials) {
    return `${base}|${as.apiKey}`;
  }

  private async token(base: string, as: FiskalyCredentials, signal?: AbortSignal): Promise<string> {
    const key = this.tokenKey(base, as);
    const cached = this.tokens.get(key);
    if (cached && cached.expiresAt - EARLY_MS > this.now()) return cached.value;
    const res = await this.send(
      `${base}/auth`,
      'POST',
      { api_key: as.apiKey, api_secret: as.apiSecret },
      null,
      signal,
    );
    if (!res.ok) throw await errorOf(res);
    const answer = await answerOf<{ access_token: string; access_token_expires_in?: number }>(res);
    const value = answer.access_token;
    this.tokens.set(key, {
      value,
      expiresAt: this.now() + (answer.access_token_expires_in ?? 3600) * 1000,
      organizationId: tokenOrganization(value),
    });
    return value;
  }

  private async send(
    url: string,
    method: string,
    body: unknown,
    token: string | null,
    signal?: AbortSignal,
  ): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
      });
    } catch (error) {
      throw new FiskalyError(`fiskaly unreachable: ${(error as Error).name}`, 0, null, true);
    }
  }
}

/** The body of a good answer; cut off or timed out while it arrives is retryable, like no answer at all. */
async function answerOf<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (error) {
    throw new FiskalyError(`fiskaly answer unreadable: ${(error as Error).name}`, 0, null, true);
  }
}

/** fiskaly's error body `{ status_code, error, code, message }`; 5xx, 429 and network errors are retryable. */
async function errorOf(res: Response): Promise<FiskalyError> {
  let code: string | null = null;
  let message = `fiskaly answered ${res.status}`;
  try {
    const body = (await res.json()) as { code?: string; message?: string };
    code = body.code ?? null;
    if (body.message) message = `${message}: ${body.message.slice(0, 200)}`;
  } catch {
    // Not JSON: keep the status only.
  }
  return new FiskalyError(message, res.status, code, res.status >= 500 || res.status === 429);
}
