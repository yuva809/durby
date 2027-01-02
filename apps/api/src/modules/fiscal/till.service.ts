import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { CashMovement, CashMovementRequest, FiscalTransactionIssue } from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { ApiError } from '../../platform/http';
import { IdempotencyService } from '../../platform/idempotency';
import { OutboxService } from '../../platform/outbox';
import { AccessService } from '../../platform/rbac';
import {
  asTenantDb,
  TENANT_PRISMA,
  TenantContext,
  type TenantDb,
  type TenantPrismaClient,
} from '../../platform/tenancy';
import { SAFETY_RETRY_MS } from './checkout.service';
import { FiscalSigner } from './fiscal-signer';
import { fiscalErrors } from './fiscal-setup.service';
import type { ReceiptSchema } from './fiskaly.types';
import { TillSigner } from './till-signer';

export const tillErrors = {
  transactionNotFound: () =>
    new ApiError(
      HttpStatus.NOT_FOUND,
      'fiscal.transaction_not_found',
      'Fiscal transaction not found.',
    ),
};

/**
 * The till beyond sales (ADR 0091): cash put in or taken out, signed as a TRANSFER, and the outage view of every
 * TSE transaction fiskaly has not signed yet, with "retry now".
 */
@Injectable()
export class TillService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly signer: FiscalSigner,
    private readonly tillSigner: TillSigner,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  async moveCash(body: CashMovementRequest): Promise<CashMovement> {
    const { tenantId, userId } = this.tenantContext.require();
    await this.access.assert('pos.bills.print', { locationId: body.locationId });
    const amount = new Decimal(body.amount).toFixed(2);
    // Into the till counts up, out of it down (SIGN DE TRANSFER, VAT "NULL").
    const signed = body.direction === 'in' ? amount : new Decimal(amount).negated().toFixed(2);
    const id = randomUUID();
    const booked = await this.db.$transaction(async (tx) => {
      const schema: ReceiptSchema = {
        receipt: {
          receipt_type: 'TRANSFER',
          amounts_per_vat_rate: [{ vat_rate: 'NULL', amount: signed }],
          amounts_per_payment_type: [
            { payment_type: 'CASH', amount: signed, currency_code: 'EUR' },
          ],
        },
      };
      const fiscal = await this.signer.record(tx, {
        tenantId,
        locationId: body.locationId,
        kind: 'cash_movement',
        sourceId: id,
        schema,
      });
      if (!fiscal) throw fiscalErrors.notReady();
      await tx.posCashMovement.create({
        data: {
          id,
          tenantId,
          locationId: body.locationId,
          unitId: fiscal.unitId,
          direction: body.direction,
          amount,
          reason: body.reason,
          fiscalTransactionId: fiscal.id,
          createdByUserId: userId,
        },
      });
      await this.audit.record(tx, {
        action: 'pos.cash_movement.created',
        actor: auditActor.user(userId),
        entityId: id,
        after: snapshot('pos_cash_movement', {
          id,
          locationId: body.locationId,
          direction: body.direction,
          amount,
          reason: body.reason,
        }),
      });
      await this.outbox.add(
        tx,
        { type: 'fiscal.transaction.retry', payload: { fiscalTransactionId: fiscal.id } },
        { availableAt: new Date(Date.now() + SAFETY_RETRY_MS) },
      );
      const answer = await this.movement(tx, id);
      await this.idempotency.completeInTransaction(tx, answer, { provisional: true });
      return { answer, fiscalTransactionId: fiscal.id };
    });
    return this.tillSigner.finish(booked, body.locationId, () =>
      this.movement(asTenantDb(this.db), id),
    );
  }

  private async movement(db: TenantDb, id: string): Promise<CashMovement> {
    const row = await db.posCashMovement.findUniqueOrThrow({
      where: { id },
      include: { fiscalTransaction: { select: { state: true, number: true } } },
    });
    return {
      id: row.id,
      locationId: row.locationId,
      direction: row.direction,
      amount: row.amount.toFixed(2),
      reason: row.reason,
      createdAt: row.createdAt.toISOString(),
      tseFailed: row.fiscalTransaction.state !== 'signed',
      transactionNumber: row.fiscalTransaction.number,
    };
  }

  /** Every transaction not signed yet, oldest first. */
  async issues(): Promise<FiscalTransactionIssue[]> {
    const rows = await this.db.fiscalTransaction.findMany({
      where: { state: { in: ['pending', 'failed'] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 200,
      include: { unit: { select: { locationId: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      locationId: r.unit.locationId,
      kind: r.kind,
      state: r.state as 'pending' | 'failed',
      attempts: r.attempts,
      lastError: r.lastError,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /** Tries to sign one now; a refused one (failed) is tried once more. */
  async retry(id: string): Promise<{ state: 'pending' | 'signed' | 'failed' }> {
    const row = await this.db.fiscalTransaction.findUnique({
      where: { id },
      select: { state: true },
    });
    if (!row) throw tillErrors.transactionNotFound();
    if (row.state === 'signed') return { state: 'signed' };
    if (row.state === 'failed') {
      await this.db.$transaction(async (tx) => {
        const { count } = await tx.fiscalTransaction.updateMany({
          where: { id, state: 'failed' },
          data: { state: 'pending' },
        });
        // Pending again means someone must try it: the background does if the try below never happens.
        if (count > 0)
          await this.outbox.add(
            tx,
            { type: 'fiscal.transaction.retry', payload: { fiscalTransactionId: id } },
            { availableAt: new Date(Date.now() + SAFETY_RETRY_MS) },
          );
      });
    }
    await this.tillSigner.retryNow(id);
    const after = await this.db.fiscalTransaction.findUniqueOrThrow({
      where: { id },
      select: { state: true },
    });
    return { state: after.state };
  }
}
