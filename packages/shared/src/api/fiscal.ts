import { z } from 'zod';

/**
 * Fiscal (docs/modules/fiscal.md, ADR 0090): checkout of a guest check into a TSE-signed receipt.
 * Amounts are decimal strings with 2 places (CLAUDE.md rule 6).
 */

export const POS_PAYMENT_METHODS = ['cash', 'card'] as const;
export type PosPaymentMethod = (typeof POS_PAYMENT_METHODS)[number];

const money = z.string().regex(/^\d{1,8}(\.\d{1,2})?$/, 'Invalid amount');

/** A voucher code as printed (GS-XXXX-XXXX); typed in, so case and dashes don't matter. */
export const voucherCodeSchema = z.string().trim().min(8).max(20);
const voucherUseSchema = z.strictObject({
  code: voucherCodeSchema,
  amount: money.refine((v) => Number(v) > 0, 'Invalid amount'),
});

export const checkoutRequestSchema = z
  .strictObject({
    guestCheckId: z.uuid(),
    /** What the guest paid with; with the vouchers together exactly the check's total (plus the tip). */
    payments: z
      .array(z.strictObject({ method: z.enum(POS_PAYMENT_METHODS), amount: money }))
      .max(4),
    /** A training booking (ADR 0091): signed as TRAINING and printed as such, not a sale. */
    training: z.boolean().optional(),
    /** The guest's tip on top (ADR 0093): the payments then add up to the total plus the tip. */
    tip: money.optional(),
    /** Multi-purpose vouchers spent on this check (ADR 0095). */
    vouchers: z.array(voucherUseSchema).max(3).optional(),
    /** Cash the guest handed over, at least the cash payment (ADR 0106): printed with the change, not booked. */
    cashGiven: money.refine((v) => Number(v) > 0, 'Invalid amount').optional(),
  })
  .refine((v) => v.payments.length + (v.vouchers?.length ?? 0) > 0, {
    message: 'No payment',
    path: ['payments'],
  });

export const FISCAL_REASON_MAX_LENGTH = 200;
const reason = z.string().trim().min(1).max(FISCAL_REASON_MAX_LENGTH);

/** Storno of a whole receipt (ADR 0091). */
export const cancelReceiptRequestSchema = z.strictObject({ reason });

/** A partial refund of a sale (ADR 0093): gross per VAT rate paid back with one method. */
export const refundReceiptRequestSchema = z.strictObject({
  amounts: z
    .array(
      z.strictObject({
        taxRate: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/, 'Invalid rate'),
        gross: money.refine((v) => Number(v) > 0, 'Invalid amount'),
      }),
    )
    .min(1)
    .max(4)
    .refine((a) => new Set(a.map((r) => Number(r.taxRate))).size === a.length, 'Duplicate rate'),
  method: z.enum(POS_PAYMENT_METHODS),
  reason,
});

/** A digital receipt link (ADR 0093): `token` is shown once, the page reads it from the URL fragment. */
/** Sell a multi-purpose voucher (ADR 0095): not taxable when sold. */
export const sellVoucherRequestSchema = z.strictObject({
  locationId: z.uuid(),
  amount: money.refine((v) => Number(v) > 0 && Number(v) <= 10_000, 'Invalid amount'),
  payments: z
    .array(z.strictObject({ method: z.enum(POS_PAYMENT_METHODS), amount: money }))
    .min(1)
    .max(4),
  training: z.boolean().optional(),
});
export const voucherSchema = z.object({
  code: z.string(),
  amount: z.string(),
  balance: z.string(),
  expiresAt: z.iso.datetime(),
  /** Not expired and something left. */
  usable: z.boolean(),
});

export const receiptLinkSchema = z.object({ token: z.string(), expiresAt: z.iso.datetime() });
/** Send the digital receipt by email (ADR 0093). The address is only used for this one mail, never stored. */
export const emailReceiptRequestSchema = z.strictObject({
  email: z.email().max(254),
  /** The mail's language (the guest's); the default locale when left out. */
  locale: z.string().min(2).max(10).optional(),
});
export const emailReceiptResponseSchema = z.object({
  /** `pending`: still sending after the wait (it may still arrive). */
  outcome: z.enum(['sent', 'failed', 'pending']),
  expiresAt: z.iso.datetime(),
});

export const POS_CASH_DIRECTIONS = ['in', 'out'] as const;
export type PosCashDirection = (typeof POS_CASH_DIRECTIONS)[number];
/** Cash put into or taken out of the till (ADR 0091). */
export const cashMovementRequestSchema = z.strictObject({
  locationId: z.uuid(),
  direction: z.enum(POS_CASH_DIRECTIONS),
  amount: money.refine((v) => Number(v) > 0, 'Invalid amount'),
  reason,
});
export const cashMovementSchema = z.object({
  id: z.uuid(),
  locationId: z.uuid(),
  direction: z.enum(POS_CASH_DIRECTIONS),
  amount: z.string(),
  reason: z.string(),
  createdAt: z.iso.datetime(),
  tseFailed: z.boolean(),
  transactionNumber: z.int().nullable(),
});

/** A TSE transaction not signed yet (ADR 0091 outage view). */
export const fiscalTransactionIssueSchema = z.object({
  id: z.uuid(),
  locationId: z.uuid(),
  kind: z.enum(['order', 'receipt', 'cash_movement']),
  state: z.enum(['pending', 'failed']),
  attempts: z.int(),
  lastError: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export const fiscalTransactionIssueListResponseSchema = z.object({
  data: z.array(fiscalTransactionIssueSchema),
});

export const RECEIPT_KINDS = ['sale', 'cancellation', 'refund', 'voucher_sale'] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

/** A receipt in the list (ADR 0091): to reprint or cancel it. */
export const receiptSummarySchema = z.object({
  id: z.uuid(),
  number: z.string(),
  kind: z.enum(RECEIPT_KINDS),
  training: z.boolean(),
  /** None for a voucher sale (ADR 0095). */
  guestCheckNumber: z.string().nullable(),
  gross: z.string(),
  createdAt: z.iso.datetime(),
  cancelledBy: z.string().nullable(),
  /** What partial refunds paid back so far (ADR 0093), as a positive amount. */
  refunded: z.string(),
});
export const receiptListResponseSchema = z.object({ data: z.array(receiptSummarySchema) });

export const fiscalUnitSchema = z.object({
  locationId: z.uuid(),
  state: z.enum(['pending', 'ready', 'failed', 'retired']),
  tssSerial: z.string().nullable(),
  clientSerial: z.string(),
  lastError: z.string().nullable(),
  readyAt: z.iso.datetime().nullable(),
  /** For the ELSTER registration (ADR 0093). */
  locationName: z.string(),
  address: z.string().nullable(),
});
export const fiscalUnitListResponseSchema = z.object({ data: z.array(fiscalUnitSchema) });

export const receiptSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  /** None for a voucher sale (ADR 0095). */
  guestCheckNumber: z.string().nullable(),
  locationId: z.uuid(),
  /** A sale, the storno of `cancels` (ADR 0091), or a partial refund of `refunds` (ADR 0093). */
  kind: z.enum(RECEIPT_KINDS),
  training: z.boolean(),
  /** For a storno: the number of the receipt it cancels, and why. */
  cancels: z.string().nullable(),
  reason: z.string().nullable(),
  /** For a sale: the number of its storno, if any. */
  cancelledBy: z.string().nullable(),
  /** For a refund: the number of the sale it pays back. */
  refunds: z.string().nullable(),
  /** For a sale: the numbers of its partial refunds. */
  refundedBy: z.array(z.string()),
  /** The tip on top of `gross` (ADR 0093); the payments add up to gross plus tip. */
  tip: z.string(),
  /** A voucher sale (ADR 0095): the voucher it sold. */
  voucherSale: z.object({ code: z.string(), expiresAt: z.iso.datetime() }).nullable(),
  /** Vouchers spent on this receipt (negative on a storno) and what was left on each afterwards. */
  vouchers: z.array(z.object({ code: z.string(), amount: z.string(), balanceAfter: z.string() })),
  /** §6 KassenSichV: who sells, and where. */
  operatorName: z.string(),
  locationName: z.string(),
  operatorAddress: z.string().nullable(),
  /** The location's time zone (setting `timezone`, e.g. Europe/Berlin): every time on the receipt is shown in it. */
  timeZone: z.string(),
  createdAt: z.iso.datetime(),
  gross: z.string(),
  byTaxRate: z.array(
    z.object({ taxRate: z.string(), gross: z.string(), net: z.string(), tax: z.string() }),
  ),
  items: z.array(
    z.object({
      name: z.string(),
      quantity: z.int(),
      unitPrice: z.string(),
      /** Full price, before the discount. */
      total: z.string(),
      /**
       * The item's discount (ADR 0036 §5): negative on a sale, positive on its storno, 0.00 without one. Total plus
       * discount is what the guest pays for the item. Missing from an api of the previous release.
       */
      discount: z.string().default('0.00'),
    }),
  ),
  payments: z.array(z.object({ method: z.enum(POS_PAYMENT_METHODS), amount: z.string() })),
  /** Cash handed over and the change given back (ADR 0106); null when not entered. Not booked. */
  cashGiven: z.string().nullable(),
  change: z.string().nullable(),
  /** The §6 KassenSichV fields; null while the TSE has not signed (then `tseFailed`), and on a plain
   * bill of a location without a TSE (ADR 0096). */
  tse: z
    .object({
      transactionNumber: z.int(),
      timeStart: z.iso.datetime(),
      timeEnd: z.iso.datetime(),
      signatureCounter: z.string(),
      signatureValue: z.string(),
      signatureAlgorithm: z.string().nullable(),
      tssSerial: z.string(),
      clientSerial: z.string(),
      timestampFormat: z.string().nullable(),
      publicKey: z.string().nullable(),
      qrCodeData: z.string().nullable(),
    })
    .nullable(),
  /** The TSE could not sign (yet): printed as "TSE ausgefallen"; signed later in the background. */
  tseFailed: z.boolean(),
});

/** A day's closing (Kassenabschluss, ADR 0092) of a location's till. */
export const closingRequestSchema = z.strictObject({ locationId: z.uuid() });

const amountsByRate = z.array(z.object({ taxRate: z.string(), gross: z.string() }));
/** What the Z-Bon prints. Amounts are decimal strings; training bookings are counted but not summed. */
export const closingTotalsSchema = z.object({
  gross: z.string(),
  byTaxRate: amountsByRate,
  cash: z.string(),
  card: z.string(),
  cashIn: z.string(),
  cashOut: z.string(),
  stornoGross: z.string(),
  refundGross: z.string(),
  tips: z.string(),
  /** Multi-purpose vouchers (ADR 0095): sold and spent, both outside revenue. */
  vouchersSold: z.string(),
  vouchersRedeemed: z.string(),
  voucherSaleCount: z.int(),
  receiptCount: z.int(),
  stornoCount: z.int(),
  refundCount: z.int(),
  trainingCount: z.int(),
  firstReceipt: z.string().nullable(),
  lastReceipt: z.string().nullable(),
  from: z.iso.datetime().nullable(),
  to: z.iso.datetime(),
});
export const closingSchema = z.object({
  id: z.uuid(),
  locationId: z.uuid(),
  number: z.int(),
  businessDate: z.iso.date(),
  state: z.enum(['pending', 'uploaded', 'failed']),
  lastError: z.string().nullable(),
  totals: closingTotalsSchema,
  operatorName: z.string(),
  locationName: z.string(),
  operatorAddress: z.string().nullable(),
  tssSerial: z.string().nullable(),
  clientSerial: z.string(),
  timeZone: z.string(),
  createdAt: z.iso.datetime(),
});
export const closingListResponseSchema = z.object({ data: z.array(closingSchema) });

/** A DSFinV-K export for the tax office (ADR 0092): business dates, both included. */
export const exportRequestSchema = z
  .strictObject({ locationId: z.uuid(), from: z.iso.date(), to: z.iso.date() })
  .refine((v) => v.from <= v.to, { message: 'from after to', path: ['to'] });
export const fiscalExportSchema = z.object({
  id: z.uuid(),
  locationId: z.uuid(),
  from: z.iso.date(),
  to: z.iso.date(),
  state: z.enum(['pending', 'ready', 'failed']),
  lastError: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export const fiscalExportListResponseSchema = z.object({ data: z.array(fiscalExportSchema) });

export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;
export type ClosingRequest = z.infer<typeof closingRequestSchema>;
export type ClosingTotals = z.infer<typeof closingTotalsSchema>;
export type Closing = z.infer<typeof closingSchema>;
export type ExportRequest = z.infer<typeof exportRequestSchema>;
export type FiscalExport = z.infer<typeof fiscalExportSchema>;
export type FiscalUnit = z.infer<typeof fiscalUnitSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type CancelReceiptRequest = z.infer<typeof cancelReceiptRequestSchema>;
export type RefundReceiptRequest = z.infer<typeof refundReceiptRequestSchema>;
export type ReceiptLink = z.infer<typeof receiptLinkSchema>;
export type SellVoucherRequest = z.infer<typeof sellVoucherRequestSchema>;
export type Voucher = z.infer<typeof voucherSchema>;
export type EmailReceiptRequest = z.infer<typeof emailReceiptRequestSchema>;
export type EmailReceiptResponse = z.infer<typeof emailReceiptResponseSchema>;
export type CashMovementRequest = z.infer<typeof cashMovementRequestSchema>;
export type CashMovement = z.infer<typeof cashMovementSchema>;
export type FiscalTransactionIssue = z.infer<typeof fiscalTransactionIssueSchema>;
export type ReceiptSummary = z.infer<typeof receiptSummarySchema>;

export const FISCAL_ERROR_CODES = [
  'fiscal.not_configured',
  'fiscal.location_not_found',
  'fiscal.address_missing',
  'fiscal.not_ready',
  'fiscal.check_not_found',
  'fiscal.check_paid',
  'fiscal.check_cancelled',
  'fiscal.payment_mismatch',
  'fiscal.cash_given_too_low',
  'fiscal.receipt_not_found',
  'fiscal.receipt_cancelled',
  'fiscal.cannot_cancel',
  'fiscal.transaction_not_found',
  'fiscal.closing_unsigned',
  'fiscal.closing_empty',
  'fiscal.closing_not_found',
  'fiscal.export_not_found',
  'fiscal.export_not_ready',
  'fiscal.cannot_refund',
  'fiscal.refund_too_large',
  'fiscal.receipt_link_not_found',
  'fiscal.voucher_not_found',
  'fiscal.voucher_expired',
  'fiscal.voucher_insufficient',
  'fiscal.voucher_used',
  'fiscal.vat_rate_unsupported',
] as const;
export type FiscalErrorCode = (typeof FISCAL_ERROR_CODES)[number];
