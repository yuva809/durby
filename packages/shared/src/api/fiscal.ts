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
});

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

export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;
export type FiscalUnit = z.infer<typeof fiscalUnitSchema>;
export type Receipt = z.infer<typeof receiptSchema>;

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
] as const;
export type FiscalErrorCode = (typeof FISCAL_ERROR_CODES)[number];
