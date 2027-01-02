import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { CancelReceiptRequest, CheckoutRequest, Receipt, ReceiptSummary } from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { ApiError } from '../../platform/http';
import { SettingsService } from '../../platform/config/settings';
import { IdempotencyService } from '../../platform/idempotency';
import { NumberingService } from '../../platform/numbering';
import { OutboxService } from '../../platform/outbox';
import { AccessService } from '../../platform/rbac';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { FiscalSigner } from './fiscal-signer';
import { fiscalErrors } from './fiscal-setup.service';
import { tipMethod } from './tip-reader';
import { type Booked, TillSigner } from './till-signer';
import {
  bookVoucherUses,
  prepareVoucherUses,
  spentOn,
  voucherBalance,
  voucherErrors,
  voucherLock,
} from './vouchers';
import type { PaymentType, ReceiptSchema, VatRate } from './fiskaly.types';

/** When the safety retry of a receipt runs if signing at checkout never happened. */
export const SAFETY_RETRY_MS = 2 * 60_000;

export const checkoutErrors = {
  checkNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'fiscal.check_not_found', 'Guest check not found.'),
  checkPaid: () =>
    new ApiError(HttpStatus.CONFLICT, 'fiscal.check_paid', 'This guest check is paid already.'),
  checkCancelled: () =>
    new ApiError(HttpStatus.CONFLICT, 'fiscal.check_cancelled', 'This bill was cancelled.'),
  paymentMismatch: (expected: string) =>
    new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'fiscal.payment_mismatch',
      'The payments must add up to the check total.',
      { expected },
    ),
  cashGivenTooLow: () =>
    new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'fiscal.cash_given_too_low',
      'The cash given must be at least the cash payment.',
    ),
  receiptNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'fiscal.receipt_not_found', 'Receipt not found.'),
  receiptCancelled: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'fiscal.receipt_cancelled',
      'This receipt is cancelled already.',
    ),
  vatRateUnsupported: (taxRate: string) =>
    new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'fiscal.vat_rate_unsupported',
      'The TSE only takes items with 19 %, 7 % or 0 % VAT.',
      { taxRate },
    ),
  cannotCancel: () =>
    new ApiError(HttpStatus.CONFLICT, 'fiscal.cannot_cancel', 'A storno cannot be cancelled.'),
  cannotRefund: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'fiscal.cannot_refund',
      'Only a sale that is not cancelled and not a training booking can be refunded.',
    ),
  refundTooLarge: (taxRate: string, left: string) =>
    new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'fiscal.refund_too_large',
      'The refund is more than what is left on the receipt.',
      { taxRate, left },
    ),
};

export const neg = (amount: string) => new Decimal(amount).negated().toFixed(2);

/** German VAT in SIGN DE's names (ADR 0090; VERIFY the reduced name against the test environment). */
export function vatRateName(taxRate: string): VatRate {
  const rate = new Decimal(taxRate);
  if (rate.equals(19)) return 'NORMAL';
  if (rate.equals(7)) return 'REDUCED_1';
  if (rate.isZero()) return 'NULL';
  throw checkoutErrors.vatRateUnsupported(rate.toFixed(2));
}

const PAYMENT_TYPE: Record<'cash' | 'card', PaymentType> = { cash: 'CASH', card: 'NON_CASH' };

/**
 * Checkout (docs/modules/fiscal.md, ADR 0090): a guest check paid in full becomes a receipt with its payments, and a
 * "Kassenbeleg" transaction at the location's TSE. Receipt, payments and the pending transaction commit together;
 * signing follows at once so the printed receipt carries the signature. If fiskaly can't be reached or is slower than
 * the location waits for it (`pos.tseWaitSeconds`, ADR 0113), the receipt is still valid business, prints "TSE
 * ausgefallen", and is signed in the background as soon as fiskaly answers.
 * A location whose TSE was never switched on gets a plain bill instead, without a transaction (ADR 0096).
 */
@Injectable()
export class CheckoutService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly signer: FiscalSigner,
    private readonly tillSigner: TillSigner,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
  ) {}

  async checkout(body: CheckoutRequest): Promise<Receipt> {
    const { tenantId, userId } = this.tenantContext.require();
    const check = await this.db.posGuestCheck.findUnique({
      where: { id: body.guestCheckId },
      select: {
        id: true,
        gross: true,
        bill: {
          select: { id: true, locationId: true, cancellation: { select: { billId: true } } },
        },
        shares: { select: { taxRate: true, gross: true } },
        receipts: { where: { kind: 'sale', cancelledBy: null }, select: { id: true } },
      },
    });
    if (!check) throw checkoutErrors.checkNotFound();
    await this.access.assert('pos.bills.print', { locationId: check.bill.locationId });
    if (check.bill.cancellation) throw checkoutErrors.checkCancelled();
    if (check.receipts.length > 0) throw checkoutErrors.checkPaid();
    const gross = new Decimal(check.gross.toFixed(2));
    const tip = new Decimal(body.tip ?? 0);
    const paid = body.payments.reduce((sum, p) => sum.plus(p.amount), new Decimal(0));
    const voucher = (body.vouchers ?? []).reduce((sum, v) => sum.plus(v.amount), new Decimal(0));
    // Vouchers pay for food and drink, not the tip (ADR 0095): the tip comes out of the money paid.
    if (!paid.plus(voucher).equals(gross.plus(tip)) || paid.lt(tip))
      throw checkoutErrors.paymentMismatch(gross.plus(tip).toFixed(2));
    const payments = body.payments.filter((p) => !new Decimal(p.amount).isZero());
    // What the guest handed over (ADR 0106): only for the change on the receipt; the cash payment stays as booked.
    const cash = payments
      .filter((p) => p.method === 'cash')
      .reduce((sum, p) => sum.plus(p.amount), new Decimal(0));
    const cashGiven = body.cashGiven === undefined ? null : new Decimal(body.cashGiven);
    if (cashGiven && (cash.isZero() || cashGiven.lt(cash))) throw checkoutErrors.cashGivenTooLow();

    const perRate =
      check.shares.length > 0
        ? check.shares.map((s) => ({ taxRate: s.taxRate.toFixed(2), gross: s.gross.toFixed(2) }))
        : await this.billRates(check.bill.id);

    const receiptId = randomUUID();
    const training = body.training === true;
    const booked = await this.db.$transaction(async (tx) => {
      // One payment of a check at a time; a storno may have opened it again (ADR 0091).
      await lock(tx, check.id);
      const open = await tx.posReceipt.count({
        where: { guestCheckId: check.id, kind: 'sale', cancelledBy: null },
      });
      if (open > 0) throw checkoutErrors.checkPaid();
      const uses = await prepareVoucherUses(tx, tenantId, body.vouchers ?? [], new Date());
      const schema = (): ReceiptSchema => ({
        receipt: {
          receipt_type: training ? 'TRAINING' : 'RECEIPT',
          amounts_per_vat_rate: vatAmounts(perRate, tip.minus(voucher).toFixed(2)),
          amounts_per_payment_type: mergePayments(payments),
        },
      });
      // The TSE transaction first (its source is the receipt's id), then the receipt pointing at it.
      const fiscal = await this.signer.recordIfSwitchedOn(tx, {
        tenantId,
        locationId: check.bill.locationId,
        kind: 'receipt',
        sourceId: receiptId,
        schema,
      });
      const { number } = await this.numbering.next('pos.receipt', tx);
      await tx.posReceipt.create({
        data: {
          id: receiptId,
          tenantId,
          locationId: check.bill.locationId,
          unitId: fiscal?.unitId ?? null,
          guestCheckId: check.id,
          number,
          gross: gross.toFixed(2),
          grossPerRate: Object.fromEntries(perRate.map((r) => [r.taxRate, r.gross])),
          fiscalTransactionId: fiscal?.id ?? null,
          training,
          tip: tip.toFixed(2),
          voucher: voucher.toFixed(2),
          cashGiven: cashGiven?.toFixed(2) ?? null,
          createdByUserId: userId,
        },
      });
      await bookVoucherUses(tx, tenantId, receiptId, uses, -1);
      await tx.posPayment.createMany({
        data: payments.map((p) => ({
          tenantId,
          receiptId,
          method: p.method,
          amount: new Decimal(p.amount).toFixed(2),
        })),
      });
      await this.audit.record(tx, {
        action: 'pos.receipt.created',
        actor: auditActor.user(userId),
        entityId: receiptId,
        after: snapshot('pos_receipt', {
          id: receiptId,
          number,
          guestCheckId: check.id,
          gross: gross.toFixed(2),
          paymentCount: payments.length,
          training,
          tip: tip.toFixed(2),
          voucher: voucher.toFixed(2),
          ...(cashGiven && { cashGiven: cashGiven.toFixed(2) }),
        }),
      });
      if (!fiscal) return this.booked(tx, receiptId, null);
      // A safety net in the same transaction: if signing below never happens (the process stops in between), this
      // signs the receipt later. Already signed by then, it does nothing.
      await this.outbox.add(
        tx,
        { type: 'fiscal.transaction.retry', payload: { fiscalTransactionId: fiscal.id } },
        { availableAt: new Date(Date.now() + SAFETY_RETRY_MS) },
      );
      return this.booked(tx, receiptId, fiscal.id);
    });
    return this.tillSigner.finish(booked, check.bill.locationId, () =>
      this.read(this.db, receiptId),
    );
  }

  /**
   * Storno of a whole receipt (ADR 0091): a new receipt with every amount negated, signed as CANCELLATION, pointing
   * at the original. The guest check can then be paid again.
   */
  async cancel(id: string, body: CancelReceiptRequest): Promise<Receipt> {
    const { tenantId, userId } = this.tenantContext.require();
    const original = await this.db.posReceipt.findUnique({
      where: { id },
      select: {
        id: true,
        kind: true,
        locationId: true,
        guestCheckId: true,
        gross: true,
        grossPerRate: true,
        training: true,
        tip: true,
        voucher: true,
        cancelledBy: { select: { id: true } },
      },
    });
    if (!original) throw checkoutErrors.receiptNotFound();
    await this.access.assert('pos.bills.cancel', { locationId: original.locationId });
    if (original.kind !== 'sale' && original.kind !== 'voucher_sale')
      throw checkoutErrors.cannotCancel();
    if (original.cancelledBy) throw checkoutErrors.receiptCancelled();
    if (original.kind === 'voucher_sale') return this.cancelVoucherSale(original.id, body);

    const tip = neg(original.tip.toFixed(2));
    const stornoId = randomUUID();
    const booked = await this.db.$transaction(async (tx) => {
      await lock(tx, original.id);
      const done = await tx.posReceipt.count({ where: { cancelsReceiptId: original.id } });
      if (done > 0) throw checkoutErrors.receiptCancelled();
      // A storno takes back what partial refunds left (ADR 0093), and the whole tip.
      const left = await remainder(tx, original.id);
      const perRate = [...left.perRate]
        .filter(([, g]) => !g.isZero())
        .map(([taxRate, g]) => ({ taxRate, gross: g.negated().toFixed(2) }));
      const payments = [...left.payments]
        .filter(([, a]) => !a.isZero())
        .map(([method, a]) => ({ method, amount: a.negated().toFixed(2) }));
      if (!left.tip.isZero()) payments.push({ method: left.tipMethod, amount: tip });
      if (perRate.length === 0) throw checkoutErrors.cannotCancel();
      const gross = perRate.reduce((s, r) => s.plus(r.gross), new Decimal(0)).toFixed(2);
      // The vouchers it was paid with get their amounts back (ADR 0095).
      const giveBack = await spentOn(tx, original.id);
      const voucher = neg(original.voucher.toFixed(2));
      const schema = (): ReceiptSchema => ({
        receipt: {
          receipt_type: 'CANCELLATION',
          amounts_per_vat_rate: vatAmounts(perRate, new Decimal(tip).minus(voucher).toFixed(2)),
          amounts_per_payment_type: mergePayments(payments),
        },
      });
      const fiscal = await this.signer.recordIfSwitchedOn(tx, {
        tenantId,
        locationId: original.locationId,
        kind: 'receipt',
        sourceId: stornoId,
        schema,
      });
      const { number } = await this.numbering.next('pos.receipt', tx);
      await tx.posReceipt.create({
        data: {
          id: stornoId,
          tenantId,
          locationId: original.locationId,
          unitId: fiscal?.unitId ?? null,
          guestCheckId: original.guestCheckId,
          number,
          gross,
          grossPerRate: Object.fromEntries(perRate.map((r) => [r.taxRate, r.gross])),
          fiscalTransactionId: fiscal?.id ?? null,
          kind: 'cancellation',
          cancelsReceiptId: original.id,
          training: original.training,
          tip,
          voucher,
          reason: body.reason,
          createdByUserId: userId,
        },
      });
      await bookVoucherUses(tx, tenantId, stornoId, giveBack, 1);
      await tx.posPayment.createMany({
        data: mergeByMethod(payments).map((p) => ({ tenantId, receiptId: stornoId, ...p })),
      });
      await this.audit.record(tx, {
        action: 'pos.receipt.cancelled',
        actor: auditActor.user(userId),
        entityId: stornoId,
        after: snapshot('pos_receipt', {
          id: stornoId,
          number,
          guestCheckId: original.guestCheckId,
          gross,
          paymentCount: payments.length,
          cancelsReceiptId: original.id,
          reason: body.reason,
        }),
      });
      if (!fiscal) return this.booked(tx, stornoId, null);
      await this.outbox.add(
        tx,
        { type: 'fiscal.transaction.retry', payload: { fiscalTransactionId: fiscal.id } },
        { availableAt: new Date(Date.now() + SAFETY_RETRY_MS) },
      );
      return this.booked(tx, stornoId, fiscal.id);
    });
    return this.tillSigner.finish(booked, original.locationId, () => this.read(this.db, stornoId));
  }

  /**
   * Storno of a voucher sale (ADR 0095), only while nothing of the voucher is spent: the money back, the voucher's
   * balance to zero, signed as a CANCELLATION with a negative not-taxable line.
   */
  private async cancelVoucherSale(id: string, body: CancelReceiptRequest): Promise<Receipt> {
    const { tenantId, userId } = this.tenantContext.require();
    const stornoId = randomUUID();
    const booked = await this.db.$transaction(async (tx) => {
      const original = await tx.posReceipt.findUniqueOrThrow({
        where: { id },
        select: {
          id: true,
          locationId: true,
          gross: true,
          training: true,
          payments: { select: { method: true, amount: true } },
          soldVoucher: { select: { id: true, amount: true } },
        },
      });
      const voucher = original.soldVoucher!;
      await lock(tx, original.id);
      await voucherLock(tx, voucher.id);
      const done = await tx.posReceipt.count({ where: { cancelsReceiptId: original.id } });
      if (done > 0) throw checkoutErrors.receiptCancelled();
      if (!(await voucherBalance(tx, voucher.id)).equals(voucher.amount.toFixed(2)))
        throw voucherErrors.used();
      const gross = neg(original.gross.toFixed(2));
      const payments = original.payments.map((p) => ({
        method: p.method,
        amount: neg(p.amount.toFixed(2)),
      }));
      const fiscal = await this.signer.record(tx, {
        tenantId,
        locationId: original.locationId,
        kind: 'receipt',
        sourceId: stornoId,
        schema: {
          receipt: {
            receipt_type: 'CANCELLATION',
            amounts_per_vat_rate: vatAmounts([], gross),
            amounts_per_payment_type: mergePayments(payments),
          },
        },
      });
      if (!fiscal) throw fiscalErrors.notReady();
      const { number } = await this.numbering.next('pos.receipt', tx);
      await tx.posReceipt.create({
        data: {
          id: stornoId,
          tenantId,
          locationId: original.locationId,
          unitId: fiscal.unitId,
          number,
          gross,
          grossPerRate: {},
          fiscalTransactionId: fiscal.id,
          kind: 'cancellation',
          cancelsReceiptId: original.id,
          training: original.training,
          reason: body.reason,
          createdByUserId: userId,
        },
      });
      await tx.posVoucherEntry.create({
        data: { tenantId, voucherId: voucher.id, receiptId: stornoId, amount: gross },
      });
      await tx.posPayment.createMany({
        data: mergeByMethod(payments).map((p) => ({ tenantId, receiptId: stornoId, ...p })),
      });
      await this.audit.record(tx, {
        action: 'pos.receipt.cancelled',
        actor: auditActor.user(userId),
        entityId: stornoId,
        after: snapshot('pos_receipt', {
          id: stornoId,
          number,
          gross,
          paymentCount: payments.length,
          cancelsReceiptId: original.id,
          reason: body.reason,
        }),
      });
      await this.outbox.add(
        tx,
        { type: 'fiscal.transaction.retry', payload: { fiscalTransactionId: fiscal.id } },
        { availableAt: new Date(Date.now() + SAFETY_RETRY_MS) },
      );
      return this.booked(tx, stornoId, fiscal.id);
    });
    return this.tillSigner.finish(booked, booked.answer.locationId, () =>
      this.read(this.db, stornoId),
    );
  }

  /**
   * The end of a booking's transaction (ADR 0113): its receipt, not signed yet, becomes the stored answer of this
   * request, so repeating the request can never book again.
   */
  async booked(
    tx: TenantTransactionClient,
    receiptId: string,
    fiscalTransactionId: string | null,
  ): Promise<Booked<Receipt>> {
    const answer = await this.read(tx, receiptId);
    await this.idempotency.completeInTransaction(tx, answer, { provisional: true });
    return { answer, fiscalTransactionId };
  }

  /** A location's latest receipts, newest first: to reprint or cancel one (ADR 0091). */
  async list(locationId: string): Promise<ReceiptSummary[]> {
    await this.access.assert('pos.bills.print', { locationId });
    const rows = await this.db.posReceipt.findMany({
      where: { locationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
      select: {
        id: true,
        number: true,
        kind: true,
        training: true,
        gross: true,
        createdAt: true,
        guestCheck: { select: { number: true } },
        cancelledBy: { select: { number: true } },
        refundedBy: { select: { gross: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      kind: r.kind,
      training: r.training,
      guestCheckNumber: r.guestCheck?.number ?? null,
      gross: r.gross.toFixed(2),
      createdAt: r.createdAt.toISOString(),
      cancelledBy: r.cancelledBy?.number ?? null,
      refunded: r.refundedBy
        .reduce((s, x) => s.minus(x.gross.toFixed(2)), new Decimal(0))
        .toFixed(2),
    }));
  }

  async get(id: string): Promise<Receipt> {
    const row = await this.db.posReceipt.findUnique({
      where: { id },
      select: { locationId: true },
    });
    if (!row) throw checkoutErrors.receiptNotFound();
    await this.access.assert('pos.bills.print', { locationId: row.locationId });
    return this.read(this.db, id);
  }

  /** The receipt as printed; also the digital receipt link's page (ADR 0093). */
  async read(db: TenantPrismaClient | TenantTransactionClient, id: string): Promise<Receipt> {
    const r = await (db as TenantTransactionClient).posReceipt.findUniqueOrThrow({
      where: { id },
      select: {
        id: true,
        number: true,
        locationId: true,
        createdAt: true,
        gross: true,
        grossPerRate: true,
        guestCheck: { select: { number: true, billId: true, shareIndex: true } },
        payments: { select: { method: true, amount: true }, orderBy: { id: 'asc' } },
        fiscalTransaction: true,
        organization: { select: { name: true } },
        kind: true,
        training: true,
        reason: true,
        cancels: { select: { number: true } },
        cancelledBy: { select: { number: true } },
        refunds: { select: { number: true } },
        refundedBy: { select: { number: true }, orderBy: { id: 'asc' } },
        tip: true,
        cashGiven: true,
        soldVoucher: { select: { code: true, expiresAt: true } },
        voucherEntries: {
          select: { id: true, voucherId: true, amount: true, voucher: { select: { code: true } } },
          orderBy: { id: 'asc' },
        },
      },
    });
    const location = await (db as TenantTransactionClient).location.findUniqueOrThrow({
      where: { id: r.locationId },
      select: { name: true, address: true },
    });
    // A refund pays back amounts, not items; a split check's share has no items of its own.
    const items =
      r.guestCheck === null || r.kind === 'refund' || r.guestCheck.shareIndex > 0
        ? []
        : await (db as TenantTransactionClient).posBillItem.findMany({
            where: { billId: r.guestCheck.billId },
            select: { productName: true, quantity: true, unitPrice: true, discountAmount: true },
            orderBy: { id: 'asc' },
          });
    const perRate = Object.entries(r.grossPerRate as Record<string, string>).sort(
      ([a], [b]) => Number(a) - Number(b),
    );
    // Vouchers spent (or given back) on a sale or its storno, each with what was left right after.
    const spent = r.guestCheck === null ? [] : r.voucherEntries;
    const vouchers = await Promise.all(
      spent.map(async (e) => {
        const upTo = await (db as TenantTransactionClient).posVoucherEntry.aggregate({
          where: { voucherId: e.voucherId, id: { lte: e.id } },
          _sum: { amount: true },
        });
        return {
          code: e.voucher.code,
          amount: e.amount.negated().toFixed(2),
          balanceAfter: (upTo._sum.amount ?? e.amount).toFixed(2),
        };
      }),
    );
    const t = r.fiscalTransaction;
    // A storno lists the items it takes back, negated, with their discounts.
    const sign = r.kind === 'cancellation' ? -1 : 1;
    return {
      id: r.id,
      number: r.number,
      guestCheckNumber: r.guestCheck?.number ?? null,
      locationId: r.locationId,
      kind: r.kind,
      training: r.training,
      cancels: r.cancels?.number ?? null,
      reason: r.reason,
      cancelledBy: r.cancelledBy?.number ?? null,
      refunds: r.refunds?.number ?? null,
      refundedBy: r.refundedBy.map((x) => x.number),
      tip: r.tip.toFixed(2),
      voucherSale: r.soldVoucher && {
        code: r.soldVoucher.code,
        expiresAt: r.soldVoucher.expiresAt.toISOString(),
      },
      vouchers,
      operatorName: r.organization.name,
      locationName: location.name,
      operatorAddress: location.address,
      timeZone: await this.settings.get(
        'timezone',
        { locationId: r.locationId },
        db as TenantTransactionClient,
      ),
      createdAt: r.createdAt.toISOString(),
      gross: r.gross.toFixed(2),
      byTaxRate: perRate.map(([taxRate, rateGross]) => {
        const g = new Decimal(rateGross);
        const net = g
          .dividedBy(new Decimal(taxRate).dividedBy(100).plus(1))
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        return { taxRate, gross: g.toFixed(2), net: net.toFixed(2), tax: g.minus(net).toFixed(2) };
      }),
      items: items.map((i) => ({
        name: i.productName,
        quantity: sign * i.quantity,
        unitPrice: i.unitPrice.toFixed(2),
        total: i.unitPrice.times(sign * i.quantity).toFixed(2),
        discount: i.discountAmount.isZero() ? '0.00' : i.discountAmount.times(sign).toFixed(2),
      })),
      payments: r.payments.map((p) => ({ method: p.method, amount: p.amount.toFixed(2) })),
      cashGiven: r.cashGiven?.toFixed(2) ?? null,
      change:
        r.cashGiven &&
        r.payments
          .filter((p) => p.method === 'cash')
          .reduce((left, p) => left.minus(p.amount.toString()), new Decimal(r.cashGiven.toString()))
          .toFixed(2),
      tse:
        t?.state === 'signed'
          ? {
              transactionNumber: t.number!,
              timeStart: t.timeStart!.toISOString(),
              timeEnd: t.timeEnd!.toISOString(),
              signatureCounter: t.signatureCounter!.toString(),
              signatureValue: t.signatureValue!,
              signatureAlgorithm: t.signatureAlgorithm,
              tssSerial: t.tssSerial!,
              clientSerial: t.clientSerial ?? '',
              timestampFormat: t.timestampFormat,
              publicKey: t.publicKey,
              qrCodeData: t.qrCodeData,
            }
          : null,
      // Without a TSE (ADR 0096) nothing failed: it is a plain bill.
      tseFailed: t !== null && t.state !== 'signed',
    };
  }

  /** Per-rate gross of a whole bill: its items with their discounts, as the guest check computed them. */
  private async billRates(billId: string) {
    const items = await this.db.posBillItem.findMany({
      where: { billId },
      select: { unitPrice: true, taxRate: true, quantity: true, discountAmount: true },
    });
    // Gross per rate: price × portions plus the (negative) discount, as the guest check adds it up.
    const byRate = new Map<string, Decimal>();
    for (const i of items) {
      const rate = new Decimal(i.taxRate.toFixed(2)).toFixed(2);
      const line = new Decimal(i.unitPrice.toFixed(2))
        .times(i.quantity)
        .plus(i.discountAmount.toFixed(2));
      byRate.set(rate, (byRate.get(rate) ?? new Decimal(0)).plus(line));
    }
    return [...byRate]
      .filter(([, gross]) => !gross.isZero())
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([taxRate, gross]) => ({
        taxRate,
        gross: gross.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      }));
  }
}

/** Serialises payments of one check (or stornos and refunds of one receipt) for the rest of the transaction. */
export async function lock(tx: TenantTransactionClient, key: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))::text`;
}

/**
 * What is left of a sale after its partial refunds (ADR 0093): gross per rate and amount per method without the tip,
 * which only a storno takes back (on the method it was paid with: cash first).
 */
export async function remainder(tx: TenantTransactionClient, saleId: string) {
  const rows = await tx.posReceipt.findMany({
    where: { OR: [{ id: saleId }, { refundsReceiptId: saleId }] },
    select: {
      tip: true,
      grossPerRate: true,
      payments: { select: { method: true, amount: true } },
    },
  });
  const perRate = new Map<string, Decimal>();
  const payments = new Map<'cash' | 'card', Decimal>();
  for (const row of rows) {
    for (const [rate, g] of Object.entries(row.grossPerRate as Record<string, string>))
      perRate.set(rate, (perRate.get(rate) ?? new Decimal(0)).plus(g));
    for (const p of row.payments)
      payments.set(p.method, (payments.get(p.method) ?? new Decimal(0)).plus(p.amount.toFixed(2)));
  }
  const tip = rows.reduce((s, r) => s.plus(r.tip.toFixed(2)), new Decimal(0));
  const method = tipMethod(payments.get('cash') ?? 0, tip);
  if (!tip.isZero()) payments.set(method, payments.get(method)!.minus(tip));
  return {
    perRate: new Map([...perRate].sort(([a], [b]) => Number(a) - Number(b))),
    payments,
    tip,
    tipMethod: method,
  };
}

/**
 * Gross per SIGN DE VAT rate, plus the not-taxable amount (NULL; VERIFY with the tax advisor): a tip, minus what
 * vouchers paid, or a voucher sold (ADR 0093, 0095).
 */
export function vatAmounts(perRate: readonly { taxRate: string; gross: string }[], tip: string) {
  const byName = new Map<VatRate, Decimal>();
  for (const r of perRate) {
    const name = vatRateName(r.taxRate);
    byName.set(name, (byName.get(name) ?? new Decimal(0)).plus(r.gross));
  }
  if (!new Decimal(tip).isZero())
    byName.set('NULL', (byName.get('NULL') ?? new Decimal(0)).plus(tip));
  return [...byName].map(([vat_rate, amount]) => ({ vat_rate, amount: amount.toFixed(2) }));
}

function mergeByMethod(payments: readonly { method: 'cash' | 'card'; amount: string }[]) {
  const byMethod = new Map<'cash' | 'card', Decimal>();
  for (const p of payments)
    byMethod.set(p.method, (byMethod.get(p.method) ?? new Decimal(0)).plus(p.amount));
  return [...byMethod]
    .filter(([, a]) => !a.isZero())
    .map(([method, a]) => ({ method, amount: a.toFixed(2) }));
}

export function mergePayments(payments: readonly { method: 'cash' | 'card'; amount: string }[]) {
  const byType = new Map<PaymentType, Decimal>();
  for (const p of payments) {
    const type = PAYMENT_TYPE[p.method];
    byType.set(type, (byType.get(type) ?? new Decimal(0)).plus(p.amount));
  }
  return [...byType].map(([payment_type, amount]) => ({
    payment_type,
    amount: amount.toFixed(2),
    currency_code: 'EUR',
  }));
}
