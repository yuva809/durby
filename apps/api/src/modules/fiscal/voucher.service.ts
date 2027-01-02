import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  type Receipt,
  type SellVoucherRequest,
  type Voucher,
  voucherCodeSchema,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { AuthRateLimits, Clock } from '../../platform/auth';
import { NumberingService } from '../../platform/numbering';
import { OutboxService } from '../../platform/outbox';
import { AccessService } from '../../platform/rbac';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import {
  CheckoutService,
  checkoutErrors,
  mergePayments,
  SAFETY_RETRY_MS,
  vatAmounts,
} from './checkout.service';
import { FiscalSigner } from './fiscal-signer';
import { fiscalErrors } from './fiscal-setup.service';
import {
  newVoucherCode,
  normalizeVoucherCode,
  voucherBalance,
  voucherErrors,
  voucherExpiry,
} from './vouchers';
import { TillSigner } from './till-signer';

/**
 * Multi-purpose vouchers (Mehrzweckgutscheine, ADR 0095). Selling one is not a taxable sale (§3 (15) UStG): its
 * receipt (`kind = voucher_sale`, no guest check) is signed as a RECEIPT with one not-taxable (NULL) amount. VAT
 * arises when it is spent on a check (checkout).
 */
@Injectable()
export class VoucherService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly signer: FiscalSigner,
    private readonly tillSigner: TillSigner,
    private readonly outbox: OutboxService,
    private readonly limits: AuthRateLimits,
    private readonly clock: Clock,
    private readonly checkout: CheckoutService,
  ) {}

  async sell(body: SellVoucherRequest): Promise<Receipt> {
    const { tenantId, userId } = this.tenantContext.require();
    await this.access.assert('pos.bills.print', { locationId: body.locationId });
    const amount = new Decimal(body.amount);
    const paid = body.payments.reduce((s, p) => s.plus(p.amount), new Decimal(0));
    if (!paid.equals(amount)) throw checkoutErrors.paymentMismatch(amount.toFixed(2));
    const payments = body.payments.filter((p) => !new Decimal(p.amount).isZero());
    const training = body.training === true;
    const receiptId = randomUUID();
    const expiresAt = voucherExpiry(this.clock.now());

    const booked = await this.db.$transaction(async (tx) => {
      const fiscal = await this.signer.record(tx, {
        tenantId,
        locationId: body.locationId,
        kind: 'receipt',
        sourceId: receiptId,
        schema: {
          receipt: {
            receipt_type: training ? 'TRAINING' : 'RECEIPT',
            amounts_per_vat_rate: vatAmounts([], amount.toFixed(2)),
            amounts_per_payment_type: mergePayments(payments),
          },
        },
      });
      if (!fiscal) throw fiscalErrors.notReady();
      const { number } = await this.numbering.next('pos.receipt', tx);
      await tx.posReceipt.create({
        data: {
          id: receiptId,
          tenantId,
          locationId: body.locationId,
          unitId: fiscal.unitId,
          number,
          gross: amount.toFixed(2),
          grossPerRate: {},
          fiscalTransactionId: fiscal.id,
          kind: 'voucher_sale',
          training,
          createdByUserId: userId,
        },
      });
      await tx.posPayment.createMany({
        data: payments.map((p) => ({
          tenantId,
          receiptId,
          method: p.method,
          amount: new Decimal(p.amount).toFixed(2),
        })),
      });
      const voucher = await this.createVoucher(tx, {
        tenantId,
        amount: amount.toFixed(2),
        soldReceiptId: receiptId,
        locationId: body.locationId,
        expiresAt,
        createdByUserId: userId,
      });
      // A training voucher is printed but has nothing on it to spend.
      if (!training)
        await tx.posVoucherEntry.create({
          data: { tenantId, voucherId: voucher, receiptId, amount: amount.toFixed(2) },
        });
      await this.audit.record(tx, {
        action: 'pos.voucher.sold',
        actor: auditActor.user(userId),
        entityId: receiptId,
        after: snapshot('pos_receipt', {
          id: receiptId,
          number,
          gross: amount.toFixed(2),
          paymentCount: payments.length,
          training,
          expiresAt: expiresAt.toISOString(),
        }),
      });
      await this.outbox.add(
        tx,
        { type: 'fiscal.transaction.retry', payload: { fiscalTransactionId: fiscal.id } },
        { availableAt: new Date(Date.now() + SAFETY_RETRY_MS) },
      );
      return this.checkout.booked(tx, receiptId, fiscal.id);
    });
    return this.tillSigner.finish(booked, body.locationId, () =>
      this.checkout.read(this.db, receiptId),
    );
  }

  /** A voucher by its code, as typed in at the till: what is left and until when. */
  async lookUp(input: string): Promise<Voucher> {
    const { userId } = this.tenantContext.require();
    await this.limits.enforce([this.limits.rules.voucherLookupUser, userId]);
    if (!voucherCodeSchema.safeParse(input).success) throw voucherErrors.notFound();
    const code = normalizeVoucherCode(input);
    const voucher = await this.db.posVoucher.findFirst({
      where: { code },
      select: { id: true, code: true, amount: true, expiresAt: true },
    });
    if (!voucher) throw voucherErrors.notFound();
    const balance = await this.db.$transaction((tx) => voucherBalance(tx, voucher.id));
    return {
      code: voucher.code,
      amount: voucher.amount.toFixed(2),
      balance: balance.toFixed(2),
      expiresAt: voucher.expiresAt.toISOString(),
      usable: balance.gt(0) && voucher.expiresAt > this.clock.now(),
    };
  }

  /** A new random code; drawn again in the unlikely case it exists already in this organization. */
  private async createVoucher(
    tx: TenantTransactionClient,
    data: {
      tenantId: string;
      amount: string;
      soldReceiptId: string;
      locationId: string;
      expiresAt: Date;
      createdByUserId: string;
    },
  ): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      const code = newVoucherCode();
      const taken = await tx.posVoucher.count({ where: { code } });
      if (taken > 0 && attempt < 5) continue;
      return (await tx.posVoucher.create({ data: { ...data, code }, select: { id: true } })).id;
    }
  }
}
