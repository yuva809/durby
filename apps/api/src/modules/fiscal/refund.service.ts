import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Receipt, RefundReceiptRequest } from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { NumberingService } from '../../platform/numbering';
import { OutboxService } from '../../platform/outbox';
import { AccessService } from '../../platform/rbac';
import { TENANT_PRISMA, TenantContext, type TenantPrismaClient } from '../../platform/tenancy';
import {
  CheckoutService,
  checkoutErrors,
  lock,
  mergePayments,
  remainder,
  SAFETY_RETRY_MS,
  vatAmounts,
} from './checkout.service';
import { FiscalSigner } from './fiscal-signer';
import type { ReceiptSchema } from './fiskaly.types';
import { TillSigner } from './till-signer';

/**
 * Partial refund of a sale (ADR 0093): a new receipt (`kind = refund`) paying back gross per VAT rate with one
 * method, signed as CANCELLATION with negative amounts. Never more per rate than the sale has left; a later storno
 * takes back only the rest.
 */
@Injectable()
export class RefundService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly signer: FiscalSigner,
    private readonly tillSigner: TillSigner,
    private readonly outbox: OutboxService,
    private readonly checkout: CheckoutService,
  ) {}

  async refund(id: string, body: RefundReceiptRequest): Promise<Receipt> {
    const { tenantId, userId } = this.tenantContext.require();
    const sale = await this.db.posReceipt.findUnique({
      where: { id },
      select: {
        id: true,
        kind: true,
        locationId: true,
        guestCheckId: true,
        training: true,
        cancelledBy: { select: { id: true } },
      },
    });
    if (!sale) throw checkoutErrors.receiptNotFound();
    await this.access.assert('pos.bills.cancel', { locationId: sale.locationId });
    if (sale.kind !== 'sale' || sale.training) throw checkoutErrors.cannotRefund();
    if (sale.cancelledBy) throw checkoutErrors.receiptCancelled();

    const amounts = body.amounts
      .map((a) => ({ taxRate: new Decimal(a.taxRate).toFixed(2), gross: new Decimal(a.gross) }))
      .sort((a, b) => Number(a.taxRate) - Number(b.taxRate));
    const total = amounts.reduce((s, a) => s.plus(a.gross), new Decimal(0));
    const refundId = randomUUID();
    const booked = await this.db.$transaction(async (tx) => {
      // The same lock as a storno of this sale: refunds and the storno run one after the other.
      await lock(tx, sale.id);
      if ((await tx.posReceipt.count({ where: { cancelsReceiptId: sale.id } })) > 0)
        throw checkoutErrors.receiptCancelled();
      const left = await remainder(tx, sale.id);
      for (const a of amounts) {
        const have = left.perRate.get(a.taxRate) ?? new Decimal(0);
        if (a.gross.greaterThan(have))
          throw checkoutErrors.refundTooLarge(a.taxRate, have.toFixed(2));
      }
      // Paid back in money, never more money than the guest paid: what vouchers paid stays spent (ADR 0095).
      const money = [...left.payments.values()].reduce((s, p) => s.plus(p), new Decimal(0));
      if (total.greaterThan(money)) throw checkoutErrors.refundTooLarge('all', money.toFixed(2));
      const perRate = amounts.map((a) => ({
        taxRate: a.taxRate,
        gross: a.gross.negated().toFixed(2),
      }));
      const payment = { method: body.method, amount: total.negated().toFixed(2) };
      const schema = (): ReceiptSchema => ({
        receipt: {
          receipt_type: 'CANCELLATION',
          amounts_per_vat_rate: vatAmounts(perRate, '0'),
          amounts_per_payment_type: mergePayments([payment]),
        },
      });
      const fiscal = await this.signer.recordIfSwitchedOn(tx, {
        tenantId,
        locationId: sale.locationId,
        kind: 'receipt',
        sourceId: refundId,
        schema,
      });
      const { number } = await this.numbering.next('pos.receipt', tx);
      await tx.posReceipt.create({
        data: {
          id: refundId,
          tenantId,
          locationId: sale.locationId,
          unitId: fiscal?.unitId ?? null,
          guestCheckId: sale.guestCheckId,
          number,
          gross: payment.amount,
          grossPerRate: Object.fromEntries(perRate.map((r) => [r.taxRate, r.gross])),
          fiscalTransactionId: fiscal?.id ?? null,
          kind: 'refund',
          refundsReceiptId: sale.id,
          reason: body.reason,
          createdByUserId: userId,
        },
      });
      await tx.posPayment.create({ data: { tenantId, receiptId: refundId, ...payment } });
      await this.audit.record(tx, {
        action: 'pos.receipt.refunded',
        actor: auditActor.user(userId),
        entityId: refundId,
        after: snapshot('pos_receipt', {
          id: refundId,
          number,
          guestCheckId: sale.guestCheckId,
          gross: payment.amount,
          paymentCount: 1,
          refundsReceiptId: sale.id,
          reason: body.reason,
        }),
      });
      if (!fiscal) return this.checkout.booked(tx, refundId, null);
      await this.outbox.add(
        tx,
        { type: 'fiscal.transaction.retry', payload: { fiscalTransactionId: fiscal.id } },
        { availableAt: new Date(Date.now() + SAFETY_RETRY_MS) },
      );
      return this.checkout.booked(tx, refundId, fiscal.id);
    });
    return this.tillSigner.finish(booked, sale.locationId, () =>
      this.checkout.read(this.db, refundId),
    );
  }
}
