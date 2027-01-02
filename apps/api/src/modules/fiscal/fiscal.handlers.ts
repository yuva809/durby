import { Injectable, Logger } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { EventPayload } from '@durby/shared';
import { OnEvent, type OutboxEvent, OutboxService } from '../../platform/outbox';
import { TenantContext, type TenantDb, type TenantTransactionClient } from '../../platform/tenancy';
import { FiscalSigner, type SignOutcome } from './fiscal-signer';
import type { OrderSchema } from './fiskaly.types';

/** Delays between tries while fiskaly can't be reached: 1, 2, 4 … minutes, at most an hour. */
export function retryDelayMs(attempts: number): number {
  return Math.min(60 * 60_000, 60_000 * 2 ** Math.max(0, attempts - 1));
}

/**
 * How long a background try waits for fiskaly in all, and its transaction's own limit, above it: the default 5 s would
 * end the transaction before a slow TSE answers, and the try would be lost (ADR 0114).
 */
const BACKGROUND_WAIT_MS = 30_000;
const BACKGROUND_TX_MS = 40_000;

/**
 * The TSE in the background (ADR 0090): every kitchen or bar ticket is signed as an order ("Bestellung") once it was
 * sent, so the waiter never waits for fiskaly; a transaction that did not finish is tried again later with growing
 * delays. Locations without a ready TSE are skipped.
 */
@Injectable()
export class FiscalHandlers {
  private readonly logger = new Logger(FiscalHandlers.name);

  constructor(
    private readonly signer: FiscalSigner,
    private readonly outbox: OutboxService,
    private readonly tenantContext: TenantContext,
  ) {}

  @OnEvent('pos.kitchen_ticket.created', {
    handler: 'fiscal.signOrder',
    timeoutMs: BACKGROUND_TX_MS,
  })
  async signOrder(event: OutboxEvent, tx: TenantTransactionClient): Promise<void> {
    const payload = event.payload as EventPayload<'pos.kitchen_ticket.created'>;
    const lines = await tx.posOrderLine.findMany({
      where: { id: { in: payload.lines.map((l) => l.lineId) } },
      select: { id: true, productName: true, unitPrice: true, quantity: true },
      orderBy: { id: 'asc' },
    });
    if (lines.length === 0) return;
    // The ticket's own quantities; a void takes them back, so it is signed negative (ADR 0093).
    const sign = payload.kind === 'void' ? -1 : 1;
    const sent = new Map(payload.lines.map((l) => [l.lineId, l.quantity]));
    const schema: OrderSchema = {
      order: {
        line_items: lines.map((l) => ({
          quantity: new Decimal(sign * Math.abs(sent.get(l.id) ?? l.quantity)).toFixed(3),
          text: l.productName.slice(0, 100),
          price_per_unit: new Decimal(l.unitPrice.toFixed(2)).toFixed(2),
        })),
      },
    };
    const row = await this.signer.record(tx, {
      tenantId: this.tenantContext.require().tenantId,
      locationId: payload.locationId,
      kind: 'order',
      sourceId: payload.ticketId,
      schema,
    });
    if (!row) return;
    await this.signAndMaybeRetry(tx, row.id, AbortSignal.timeout(BACKGROUND_WAIT_MS));
  }

  @OnEvent('fiscal.transaction.retry', { handler: 'fiscal.retry', timeoutMs: BACKGROUND_TX_MS })
  async retry(event: OutboxEvent, tx: TenantTransactionClient): Promise<void> {
    const { fiscalTransactionId } = event.payload as EventPayload<'fiscal.transaction.retry'>;
    await this.signAndMaybeRetry(tx, fiscalTransactionId, AbortSignal.timeout(BACKGROUND_WAIT_MS));
  }

  /** Signs; if fiskaly could not be reached, the next try is queued (the row stays pending meanwhile). */
  async signAndMaybeRetry(
    db: TenantDb,
    fiscalTransactionId: string,
    signal: AbortSignal,
  ): Promise<SignOutcome> {
    const outcome = await this.signer.sign(db, fiscalTransactionId, signal);
    if (outcome !== 'pending') return outcome;
    const { attempts } = await db.fiscalTransaction.findUniqueOrThrow({
      where: { id: fiscalTransactionId },
      select: { attempts: true },
    });
    await this.outbox.add(
      db,
      { type: 'fiscal.transaction.retry', payload: { fiscalTransactionId } },
      { availableAt: new Date(Date.now() + retryDelayMs(attempts)) },
    );
    this.logger.warn({ fiscalTransactionId, attempts }, 'fiscal signing will be retried');
    return outcome;
  }
}
