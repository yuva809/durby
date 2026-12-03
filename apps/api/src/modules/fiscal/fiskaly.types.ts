/**
 * fiskaly SIGN DE v2 and Management API v0 shapes Durby uses (docs/modules/fiscal.md, ADR 0090). Field names as in
 * fiskaly's reference (workspace.fiskaly.com/api/sign-de, /api/management/v0). Values only shown as examples there
 * (vat_rate besides NORMAL, payment_type besides CASH) are checked against the test environment before going live.
 */

export interface FiskalyCredentials {
  apiKey: string;
  apiSecret: string;
}

/** TSS states (SIGN DE v2). */
export type TssState =
  'CREATED' | 'UNINITIALIZED' | 'INITIALIZED' | 'DISABLED' | 'DELETED' | 'DEFECTIVE' | 'EVICTED';

export interface Tss {
  _id: string;
  state: TssState;
  serial_number: string;
  public_key?: string;
  signature_algorithm?: string;
  signature_timestamp_format?: string;
  /** Only in the create answer. */
  admin_puk?: string;
}

export interface TssClient {
  _id: string;
  serial_number: string;
  state: 'REGISTERED' | 'DEREGISTERED';
  tss_id: string;
}

/** `standard_v1` amounts are decimal strings with 2 places. */
export interface ReceiptSchema {
  receipt: {
    /** TRANSFER: cash in/out; CANCELLATION: a storno; TRAINING: a training booking (ADR 0091). */
    receipt_type: 'RECEIPT' | 'CANCELLATION' | 'TRAINING' | 'TRANSFER';
    amounts_per_vat_rate: { vat_rate: VatRate; amount: string }[];
    amounts_per_payment_type: {
      payment_type: PaymentType;
      amount: string;
      currency_code?: string;
    }[];
  };
}
export interface OrderSchema {
  order: { line_items: { quantity: string; text: string; price_per_unit: string }[] };
}

/** German VAT rates as SIGN DE names them: NORMAL 19 %, REDUCED_1 7 % (VERIFY against the test environment). */
export type VatRate = 'NORMAL' | 'REDUCED_1' | 'SPECIAL_RATE_1' | 'SPECIAL_RATE_2' | 'NULL';
export type PaymentType = 'CASH' | 'NON_CASH';

export interface TxRequest {
  state: 'ACTIVE' | 'FINISHED' | 'CANCELLED';
  client_id: string;
  schema?: { standard_v1: ReceiptSchema | OrderSchema };
}

export interface Transaction {
  _id: string;
  number: number;
  state: 'ACTIVE' | 'FINISHED' | 'CANCELLED';
  client_id: string;
  client_serial_number?: string;
  tss_id: string;
  tss_serial_number: string;
  /** Unix seconds or ISO 8601, depending on the API version: normalised by the client. */
  time_start: number | string;
  time_end?: number | string;
  revision: number;
  qr_code_data?: string;
  signature?: { value: string; counter: number | string; algorithm?: string; public_key?: string };
  log?: { operation: string; timestamp: number | string; timestamp_format?: string };
}

export interface ManagedOrganization {
  _id: string;
  name: string;
}
export interface ApiKey {
  _id: string;
  key: string;
  /** Only in the create answer. */
  secret?: string;
}

/** What Durby needs from fiskaly; the real HTTP client and the test fake both implement it. */
export interface FiskalyApi {
  createOrganization(input: {
    name: string;
    addressLine1: string;
    zip: string;
    town: string;
  }): Promise<ManagedOrganization>;
  createApiKey(
    organizationId: string,
    name: string,
  ): Promise<Required<Pick<ApiKey, 'key' | 'secret'>>>;

  createTss(as: FiskalyCredentials, tssId: string, description: string): Promise<Tss>;
  setTssState(
    as: FiskalyCredentials,
    tssId: string,
    state: 'UNINITIALIZED' | 'INITIALIZED' | 'DISABLED',
  ): Promise<Tss>;
  changeAdminPin(
    as: FiskalyCredentials,
    tssId: string,
    adminPuk: string,
    newPin: string,
  ): Promise<void>;
  adminLogin(as: FiskalyCredentials, tssId: string, pin: string): Promise<void>;
  adminLogout(as: FiskalyCredentials, tssId: string): Promise<void>;
  createClient(
    as: FiskalyCredentials,
    tssId: string,
    clientId: string,
    serial: string,
  ): Promise<TssClient>;
  /** Start (revision 1, ACTIVE) or finish (revision 2, FINISHED) a transaction. Same request again: same answer. */
  putTransaction(
    as: FiskalyCredentials,
    tssId: string,
    txId: string,
    revision: number,
    body: TxRequest,
  ): Promise<Transaction>;
}

/** A fiskaly answer Durby can't go on with; `retryable` for network errors, 5xx and 429. */
export class FiskalyError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}
