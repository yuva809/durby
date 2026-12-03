import { z } from 'zod';

/**
 * Fiscal (docs/modules/fiscal.md, ADR 0090): checkout of a guest check into a TSE-signed receipt.
 * Amounts are decimal strings with 2 places (CLAUDE.md rule 6).
 */

export const POS_PAYMENT_METHODS = ['cash', 'card'] as const;
export type PosPaymentMethod = (typeof POS_PAYMENT_METHODS)[number];

const money = z.string().regex(/^\d{1,8}(\.\d{1,2})?$/, 'Invalid amount');

export const checkoutRequestSchema = z.strictObject({
  guestCheckId: z.uuid(),
  /** What the guest paid with; together exactly the check's total. */
  payments: z
    .array(z.strictObject({ method: z.enum(POS_PAYMENT_METHODS), amount: money }))
    .min(1)
    .max(4),
  /** A training booking (ADR 0091): signed as TRAINING and printed as such, not a sale. */
  training: z.boolean().optional(),
});

export const FISCAL_REASON_MAX_LENGTH = 200;
const reason = z.string().trim().min(1).max(FISCAL_REASON_MAX_LENGTH);

/** Storno of a whole receipt (ADR 0091). */
export const cancelReceiptRequestSchema = z.strictObject({ reason });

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

/** A receipt in the list (ADR 0091): to reprint or cancel it. */
export const receiptSummarySchema = z.object({
  id: z.uuid(),
  number: z.string(),
  kind: z.enum(['sale', 'cancellation']),
  training: z.boolean(),
  guestCheckNumber: z.string(),
  gross: z.string(),
  createdAt: z.iso.datetime(),
  cancelledBy: z.string().nullable(),
});
export const receiptListResponseSchema = z.object({ data: z.array(receiptSummarySchema) });

export const fiscalUnitSchema = z.object({
  locationId: z.uuid(),
  state: z.enum(['pending', 'ready', 'failed', 'retired']),
  tssSerial: z.string().nullable(),
  clientSerial: z.string(),
  lastError: z.string().nullable(),
  readyAt: z.iso.datetime().nullable(),
});
export const fiscalUnitListResponseSchema = z.object({ data: z.array(fiscalUnitSchema) });

export const receiptSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  guestCheckNumber: z.string(),
  locationId: z.uuid(),
  /** A sale, or the storno of `cancels` (ADR 0091). */
  kind: z.enum(['sale', 'cancellation']),
  training: z.boolean(),
  /** For a storno: the number of the receipt it cancels, and why. */
  cancels: z.string().nullable(),
  reason: z.string().nullable(),
  /** For a sale: the number of its storno, if any. */
  cancelledBy: z.string().nullable(),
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
    z.object({ name: z.string(), quantity: z.int(), unitPrice: z.string(), total: z.string() }),
  ),
  payments: z.array(z.object({ method: z.enum(POS_PAYMENT_METHODS), amount: z.string() })),
  /** The §6 KassenSichV fields; null while the TSE has not signed (then `tseFailed`). */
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
  receiptCount: z.int(),
  stornoCount: z.int(),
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
  'fiscal.receipt_not_found',
  'fiscal.receipt_cancelled',
  'fiscal.cannot_cancel',
  'fiscal.transaction_not_found',
  'fiscal.closing_unsigned',
  'fiscal.closing_empty',
  'fiscal.closing_not_found',
  'fiscal.export_not_found',
  'fiscal.export_not_ready',
] as const;
export type FiscalErrorCode = (typeof FISCAL_ERROR_CODES)[number];
