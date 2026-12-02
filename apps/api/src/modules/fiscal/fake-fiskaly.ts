/* eslint-disable @typescript-eslint/require-await -- the fake answers at once but keeps the async shape of the real client, so a refusal is a rejected promise like fiskaly's. */
import { createHash, randomUUID } from 'node:crypto';
import {
  type FiskalyApi,
  type FiskalyCredentials,
  FiskalyError,
  type ManagedOrganization,
  type Transaction,
  type Tss,
  type TssClient,
  type TxRequest,
} from './fiskaly.types';

/**
 * An in-memory fiskaly for tests and local development (ADR 0090): the same lifecycle rules as SIGN DE (TSS states,
 * admin login, clients, transaction revisions) and deterministic signatures. `down` simulates an outage.
 */
export class FakeFiskaly implements FiskalyApi {
  down = false;
  readonly calls: string[] = [];
  private readonly keys = new Map<string, string>();
  private readonly tss = new Map<
    string,
    Tss & { pin?: string; puk: string; admin: boolean; counter: number; txs: number }
  >();
  private readonly clients = new Map<string, TssClient>();
  private readonly txs = new Map<string, Transaction>();

  /** A key the fake accepts without creating it (e.g. Durby's own, for shared mode). */
  registerKey(key: string, secret: string): void {
    this.keys.set(key, secret);
  }

  private guard(what: string, as?: FiskalyCredentials) {
    this.calls.push(what);
    if (this.down) throw new FiskalyError('fiskaly unreachable: TypeError', 0, null, true);
    if (as && this.keys.get(as.apiKey) !== as.apiSecret) {
      throw new FiskalyError('fiskaly answered 401', 401, 'E_UNAUTHORIZED', false);
    }
  }

  async createOrganization(input: { name: string }): Promise<ManagedOrganization> {
    this.guard('createOrganization');
    return { _id: randomUUID(), name: input.name };
  }

  async createApiKey(organizationId: string): Promise<{ key: string; secret: string }> {
    this.guard('createApiKey');
    const key = `key-${organizationId.slice(0, 8)}-${this.keys.size}`;
    const secret = `secret-${randomUUID()}`;
    this.keys.set(key, secret);
    return { key, secret };
  }

  async createTss(as: FiskalyCredentials, tssId: string): Promise<Tss> {
    this.guard('createTss', as);
    const existing = this.tss.get(tssId);
    if (existing) return this.view(existing);
    const tss = {
      _id: tssId,
      state: 'CREATED' as const,
      serial_number: createHash('sha256').update(tssId).digest('hex'),
      public_key: `pk-${tssId.slice(0, 8)}`,
      signature_algorithm: 'ecdsa-plain-SHA384',
      signature_timestamp_format: 'unixTime',
      puk: `puk-${tssId.slice(0, 6)}`,
      admin: false,
      counter: 0,
      txs: 0,
    };
    this.tss.set(tssId, tss);
    return { ...this.view(tss), admin_puk: tss.puk };
  }

  async setTssState(
    as: FiskalyCredentials,
    tssId: string,
    state: 'UNINITIALIZED' | 'INITIALIZED' | 'DISABLED',
  ): Promise<Tss> {
    this.guard(`setTssState:${state}`, as);
    const tss = this.find(tssId);
    const allowed: Record<string, string[]> = {
      CREATED: ['UNINITIALIZED'],
      UNINITIALIZED: ['INITIALIZED', 'DISABLED'],
      INITIALIZED: ['DISABLED'],
    };
    if (tss.state === state) return this.view(tss);
    if (!allowed[tss.state]?.includes(state)) {
      throw new FiskalyError('fiskaly answered 400', 400, 'E_TSS_INVALID_STATE', false);
    }
    if (state !== 'UNINITIALIZED' && !tss.admin) {
      throw new FiskalyError('fiskaly answered 401', 401, 'E_ADMIN_NOT_AUTHENTICATED', false);
    }
    tss.state = state;
    return this.view(tss);
  }

  async changeAdminPin(
    as: FiskalyCredentials,
    tssId: string,
    puk: string,
    pin: string,
  ): Promise<void> {
    this.guard('changeAdminPin', as);
    const tss = this.find(tssId);
    if (puk !== tss.puk || pin.length < 6)
      throw new FiskalyError('fiskaly answered 400', 400, 'E_PUK', false);
    tss.pin = pin;
    return;
  }

  async adminLogin(as: FiskalyCredentials, tssId: string, pin: string): Promise<void> {
    this.guard('adminLogin', as);
    const tss = this.find(tssId);
    if (tss.pin !== pin) throw new FiskalyError('fiskaly answered 401', 401, 'E_ADMIN_PIN', false);
    tss.admin = true;
    return;
  }

  async adminLogout(as: FiskalyCredentials, tssId: string): Promise<void> {
    this.guard('adminLogout', as);
    this.find(tssId).admin = false;
    return;
  }

  async createClient(
    as: FiskalyCredentials,
    tssId: string,
    clientId: string,
    serial: string,
  ): Promise<TssClient> {
    this.guard('createClient', as);
    const tss = this.find(tssId);
    if (!tss.admin)
      throw new FiskalyError('fiskaly answered 401', 401, 'E_ADMIN_NOT_AUTHENTICATED', false);
    const client = this.clients.get(clientId) ?? {
      _id: clientId,
      serial_number: serial,
      state: 'REGISTERED' as const,
      tss_id: tssId,
    };
    this.clients.set(clientId, client);
    return client;
  }

  async putTransaction(
    as: FiskalyCredentials,
    tssId: string,
    txId: string,
    revision: number,
    body: TxRequest,
  ): Promise<Transaction> {
    this.guard(`tx:${body.state}`, as);
    const tss = this.find(tssId);
    if (tss.state !== 'INITIALIZED')
      throw new FiskalyError('fiskaly answered 400', 400, 'E_TSS_NOT_INITIALIZED', false);
    if (!this.clients.has(body.client_id))
      throw new FiskalyError('fiskaly answered 400', 400, 'E_CLIENT_NOT_FOUND', false);
    const key = `${tssId}/${txId}`;
    const current = this.txs.get(key);
    // The same revision again answers the same (retries are safe).
    if (current && current.revision === revision) return current;
    if (revision !== (current?.revision ?? 0) + 1) {
      throw new FiskalyError('fiskaly answered 409', 409, 'E_TX_REVISION', false);
    }
    if (current?.state === 'FINISHED')
      throw new FiskalyError('fiskaly answered 422', 422, 'E_TX_INVALID_STATE', false);
    const at = 1_800_000_000 + tss.counter;
    const next: Transaction = current
      ? { ...current, state: body.state, revision }
      : {
          _id: txId,
          number: ++tss.txs,
          state: body.state,
          client_id: body.client_id,
          client_serial_number: this.clients.get(body.client_id)!.serial_number,
          tss_id: tssId,
          tss_serial_number: tss.serial_number,
          time_start: at,
          revision,
        };
    if (body.state === 'FINISHED') {
      tss.counter += 1;
      next.time_end = at + 1;
      next.signature = {
        value: createHash('sha384')
          .update(`${key}:${JSON.stringify(body.schema)}`)
          .digest('base64'),
        counter: tss.counter,
        algorithm: 'ecdsa-plain-SHA384',
        public_key: tss.public_key,
      };
      next.qr_code_data = [
        'V0',
        body.client_id,
        'Kassenbeleg-V1',
        'Beleg^…',
        next.number,
        tss.counter,
        next.time_start,
        next.time_end,
        'ecdsa-plain-SHA384',
        'unixTime',
        next.signature.value,
        tss.public_key,
      ].join(';');
      next.log = { operation: 'FINISH', timestamp: at + 1, timestamp_format: 'unixTime' };
    }
    this.txs.set(key, next);
    return next;
  }

  private find(tssId: string) {
    const tss = this.tss.get(tssId);
    if (!tss) throw new FiskalyError('fiskaly answered 404', 404, 'E_TSS_NOT_FOUND', false);
    return tss;
  }

  private view(t: Tss): Tss {
    return {
      _id: t._id,
      state: t.state,
      serial_number: t.serial_number,
      public_key: t.public_key,
      signature_algorithm: t.signature_algorithm,
      signature_timestamp_format: t.signature_timestamp_format,
    };
  }
}
