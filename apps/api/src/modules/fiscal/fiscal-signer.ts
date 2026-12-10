import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { TenantTransactionClient } from '../../platform/tenancy';
import { fiscalErrors, FiscalSetupService } from './fiscal-setup.service';
import { FISKALY } from './fiscal.tokens';
import {
  type FiskalyApi,
  FiskalyError,
  type OrderSchema,
  type ReceiptSchema,
  type Transaction,
} from './fiskaly.types';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** A plain JSON copy of what is sent, for the payload column (modules don't import the database types). */
function asJson(value: ReceiptSchema | OrderSchema): { [key: string]: Json } {
  return JSON.parse(JSON.stringify(value)) as { [key: string]: Json };
}

export type SignOutcome = 'signed' | 'pending' | 'failed' | 'no_unit';

/** fiskaly gives times as unix seconds or ISO strings, depending on the version. */
export function fiskalyTime(value: number | string | undefined): Date | null {
  if (value === undefined) return null;
  return typeof value === 'number' ? new Date(value * 1000) : new Date(value);
}

/**
 * The one place that signs at fiskaly (ADR 0090): a `fiscal_transactions` row is written first (pending, with the
 * exact payload), then started (revision 1) and finished (revision 2) at fiskaly with Durby's own tx id, so a retry
 * sends the same and fiskaly answers the same. Signed rows store every field the receipt prints and are frozen by
 * the database. Network errors leave the row pending for a retry; a final refusal marks it failed.
 */
@Injectable()
export class FiscalSigner {
  private readonly logger = new Logger(FiscalSigner.name);

  constructor(
    @Inject(FISKALY) private readonly fiskaly: FiskalyApi | null,
    private readonly setup: FiscalSetupService,
  ) {}

  /** The pending row for `kind` + `source` (created once), or null when the location has no ready TSE. */
  async record(
    tx: TenantTransactionClient,
    input: {
      tenantId: string;
      locationId: string;
      kind: 'order' | 'receipt' | 'cash_movement';
      sourceId: string;
      schema: ReceiptSchema | OrderSchema;
    },
  ) {
    const ready = await this.setup.readyUnit(tx, input.locationId);
    if (!ready) return null;
    const existing = await tx.fiscalTransaction.findUnique({
      where: {
        tenantId_kind_sourceId: {
          tenantId: input.tenantId,
          kind: input.kind,
          sourceId: input.sourceId,
        },
      },
    });
    if (existing) return existing;
    return tx.fiscalTransaction.create({
      data: {
        tenantId: input.tenantId,
        unitId: ready.unit.id,
        kind: input.kind,
        sourceId: input.sourceId,
        txId: randomUUID(),
        payload: asJson(input.schema),
      },
    });
  }

  /**
   * The pending row of a sale, or null when the location's TSE was never switched on: a plain bill (ADR 0096). Once
   * it was ready, a sale is always signed: a TSE or a key that went missing since refuses it, never skips signing.
   * The schema is only built when there is something to sign.
   */
  async recordIfSwitchedOn(
    tx: TenantTransactionClient,
    input: Omit<Parameters<FiscalSigner['record']>[1], 'schema'> & {
      schema: () => ReceiptSchema | OrderSchema;
    },
  ) {
    const unit = await tx.fiscalUnit.findFirst({
      where: { locationId: input.locationId },
      select: { readyAt: true },
    });
    if (!unit?.readyAt) return null;
    const row = await this.record(tx, { ...input, schema: input.schema() });
    if (!row) throw fiscalErrors.notReady();
    return row;
  }

  /** Signs a pending row at fiskaly and stores the answer. */
  async sign(tx: TenantTransactionClient, fiscalTransactionId: string): Promise<SignOutcome> {
    const row = await tx.fiscalTransaction.findUniqueOrThrow({
      where: { id: fiscalTransactionId },
      include: { unit: true },
    });
    if (row.state === 'signed') return 'signed';
    if (row.state === 'failed') return 'failed';
    const ready = this.fiskaly ? await this.setup.readyUnit(tx, row.unit.locationId) : null;
    if (!this.fiskaly || !ready) return 'no_unit';
    const clientId = row.unit.clientId;
    try {
      if (row.revision < 1) {
        await this.fiskaly.putTransaction(ready.as, row.unit.tssId, row.txId, 1, {
          state: 'ACTIVE',
          client_id: clientId,
        });
        await tx.fiscalTransaction.update({ where: { id: row.id }, data: { revision: 1 } });
      }
      const done = await this.fiskaly.putTransaction(ready.as, row.unit.tssId, row.txId, 2, {
        state: 'FINISHED',
        client_id: clientId,
        schema: { standard_v1: row.payload as unknown as ReceiptSchema | OrderSchema },
      });
      await tx.fiscalTransaction.update({
        where: { id: row.id },
        data: signedFields(done, row.unit),
      });
      return 'signed';
    } catch (error) {
      const fiskalyError = error instanceof FiskalyError ? error : null;
      const retryable = !fiskalyError || fiskalyError.retryable;
      this.logger.warn(
        { fiscalTransactionId: row.id, status: fiskalyError?.status, code: fiskalyError?.code },
        'fiscal signing did not finish',
      );
      await tx.fiscalTransaction.update({
        where: { id: row.id },
        data: {
          attempts: { increment: 1 },
          lastError: (fiskalyError?.message ?? 'Unexpected error').slice(0, 300),
          ...(retryable ? {} : { state: 'failed' }),
        },
      });
      return retryable ? 'pending' : 'failed';
    }
  }
}

function signedFields(
  done: Transaction,
  unit: {
    tssSerial: string | null;
    publicKey: string | null;
    clientSerial: string;
    timestampFormat: string | null;
  },
) {
  return {
    revision: 2,
    state: 'signed' as const,
    signedAt: new Date(),
    number: done.number,
    timeStart: fiskalyTime(done.time_start),
    timeEnd: fiskalyTime(done.time_end ?? done.log?.timestamp),
    signatureValue: done.signature?.value ?? null,
    signatureCounter: done.signature ? BigInt(done.signature.counter) : null,
    signatureAlgorithm: done.signature?.algorithm ?? null,
    tssSerial: done.tss_serial_number || unit.tssSerial,
    clientSerial: done.client_serial_number ?? unit.clientSerial,
    publicKey: done.signature?.public_key ?? unit.publicKey,
    timestampFormat: done.log?.timestamp_format ?? unit.timestampFormat,
    qrCodeData: done.qr_code_data ?? null,
    lastError: null,
  };
}
