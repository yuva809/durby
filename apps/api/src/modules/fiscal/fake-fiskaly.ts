/* eslint-disable @typescript-eslint/require-await -- the fake answers at once but keeps the async shape of the real client, so a refusal is a rejected promise like fiskaly's. */
import { createHash, randomUUID } from 'node:crypto';
import {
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

/**
 * An in-memory fiskaly for tests and local development (ADR 0090): the same lifecycle rules as SIGN DE (TSS states,
 * admin login, clients, transaction revisions) and deterministic signatures. `down` simulates an outage;
 * `slowMs` a slow TSE: it does what it was asked, but its answer to a transaction call takes that long.
 */
export class FakeFiskaly implements FiskalyApi {
  down = false;
  slowMs = 0;
  readonly calls: string[] = [];
  private readonly keys = new Map<string, string>();
  private readonly tss = new Map<
    string,
    Tss & { pin?: string; puk: string; admin: boolean; counter: number; txs: number }
  >();
  private readonly clients = new Map<string, TssClient>();
  private readonly txs = new Map<string, Transaction>();
  /** DSFinV-K (ADR 0092): registers by client id, closings and exports by id. */
  readonly cashRegisters = new Map<string, DsfinvkCashRegister>();
  readonly closings = new Map<string, DsfinvkClosing>();
  private readonly exports = new Map<string, DsfinvkExport & { polls: number }>();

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
    signal?: AbortSignal,
  ): Promise<Transaction> {
    const answer = this.transact(as, tssId, txId, revision, body);
    await this.late(signal);
    return answer;
  }

  async getTransaction(
    as: FiskalyCredentials,
    tssId: string,
    txId: string,
    signal?: AbortSignal,
  ): Promise<Transaction> {
    this.guard('tx:get', as);
    const found = this.txs.get(`${tssId}/${txId}`);
    await this.late(signal);
    if (!found) throw new FiskalyError('fiskaly answered 404', 404, 'E_TX_NOT_FOUND', false);
    return found;
  }

  private late(signal?: AbortSignal): Promise<void> {
    if (this.slowMs === 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, this.slowMs);
      const giveUp = () => {
        clearTimeout(timer);
        reject(new FiskalyError('fiskaly unreachable: TimeoutError', 0, null, true));
      };
      if (signal?.aborted) giveUp();
      else signal?.addEventListener('abort', giveUp, { once: true });
    });
  }

  private transact(
    as: FiskalyCredentials,
    tssId: string,
    txId: string,
    revision: number,
    body: TxRequest,
  ): Transaction {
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

  async upsertCashRegister(
    as: FiskalyCredentials,
    clientId: string,
    body: DsfinvkCashRegister,
  ): Promise<void> {
    this.guard('upsertCashRegister', as);
    if (!this.tss.has(body.cash_register_type.tss_id))
      throw new FiskalyError('fiskaly answered 400', 400, 'E_TSS_NOT_FOUND', false);
    this.cashRegisters.set(clientId, body);
  }

  async insertCashPointClosing(
    as: FiskalyCredentials,
    closingId: string,
    body: DsfinvkClosing,
  ): Promise<void> {
    this.guard('insertCashPointClosing', as);
    if (!this.cashRegisters.has(body.client_id))
      throw new FiskalyError('fiskaly answered 400', 400, 'E_CASH_REGISTER_NOT_FOUND', false);
    const existing = this.closings.get(closingId);
    if (existing && JSON.stringify(existing) !== JSON.stringify(body))
      throw new FiskalyError('fiskaly answered 409', 409, 'E_CONFLICT', false);
    this.closings.set(closingId, body);
  }

  /** The export is ready on the second read (fiskaly needs seconds to an hour). */
  async triggerExport(as: FiskalyCredentials, exportId: string): Promise<DsfinvkExport> {
    this.guard('triggerExport', as);
    const existing = this.exports.get(exportId) ?? { _id: exportId, state: 'PENDING', polls: 0 };
    this.exports.set(exportId, existing);
    return { _id: existing._id, state: existing.state };
  }

  async getExport(as: FiskalyCredentials, exportId: string): Promise<DsfinvkExport> {
    this.guard('getExport', as);
    const e = this.exports.get(exportId);
    if (!e) throw new FiskalyError('fiskaly answered 404', 404, 'E_EXPORT_NOT_FOUND', false);
    e.polls += 1;
    if (e.polls >= 1) e.state = 'COMPLETED';
    return { _id: e._id, state: e.state };
  }

  async downloadExport(as: FiskalyCredentials, exportId: string): Promise<Buffer> {
    this.guard('downloadExport', as);
    if (this.exports.get(exportId)?.state !== 'COMPLETED')
      throw new FiskalyError('fiskaly answered 409', 409, 'E_EXPORT_NOT_READY', false);
    return Buffer.from(`dsfinvk-export-${exportId}`);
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
