import { z } from 'zod';
import { EINVOICE_MISSING } from '../einvoice';
import { PAYMENT_STATES } from '../invoice-payments';

/** /api/v1/billing/invoices (docs/modules/billing.md → Invoices, ADR 0102). Amounts are net decimal strings. */

export const INVOICE_MAX_LINES = 100;
export const INVOICE_TEXT_MAX_LENGTH = 300;
export const INVOICE_NOTE_MAX_LENGTH = 1000;
export const INVOICE_LIST_MAX = 100;

export const INVOICE_LANGUAGES = ['de', 'en'] as const;
export type InvoiceLanguage = (typeof INVOICE_LANGUAGES)[number];

/** What a line counts. */
export const INVOICE_UNITS = ['piece', 'person', 'hour', 'day', 'kg', 'litre', 'flat'] as const;
export type InvoiceUnit = (typeof INVOICE_UNITS)[number];

export const INVOICE_TAX_RATES = ['19.00', '7.00', '0.00'] as const;
export type InvoiceTaxRate = (typeof INVOICE_TAX_RATES)[number];

/** What the list filters by; `cancelled`: credited in full. */
export const INVOICE_STATES = ['draft', 'issued', 'cancelled'] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];

export const INVOICE_KINDS = ['invoice', 'credit_note'] as const;

/** Up to 99,999.999, not 0. */
export const invoiceQuantitySchema = z
  .string()
  .regex(/^\d{1,5}(\.\d{1,3})?$/)
  .refine((value) => Number(value) > 0);
/** Net, up to 999,999.99. */
export const invoicePriceSchema = z.string().regex(/^\d{1,6}(\.\d{1,2})?$/);

export const invoiceLineInputSchema = z.strictObject({
  description: z.string().trim().min(1).max(INVOICE_TEXT_MAX_LENGTH),
  quantity: invoiceQuantitySchema,
  unit: z.enum(INVOICE_UNITS),
  unitPrice: invoicePriceSchema,
  taxRate: z.enum(INVOICE_TAX_RATES),
});

const day = z.iso.date();
const note = z.string().trim().min(1).max(INVOICE_NOTE_MAX_LENGTH);

/** POST and PATCH: the whole draft. */
export const saveInvoiceRequestSchema = z
  .strictObject({
    customerId: z.uuid(),
    language: z.enum(INVOICE_LANGUAGES),
    /** The day of the service, or the first of several. */
    serviceFrom: day.nullable(),
    /** The last day; null: one day. */
    serviceTo: day.nullable(),
    note: note.nullable(),
    lines: z.array(invoiceLineInputSchema).max(INVOICE_MAX_LINES),
  })
  .refine(
    ({ serviceFrom, serviceTo }) =>
      serviceTo === null || (serviceFrom !== null && serviceTo >= serviceFrom),
    { path: ['serviceTo'] },
  );

export const createCreditNoteRequestSchema = z.strictObject({
  /** Why; printed. */
  reason: note,
  /** null: everything not credited yet. */
  lines: z
    .array(z.strictObject({ lineId: z.uuid(), quantity: invoiceQuantitySchema }))
    .min(1)
    .max(INVOICE_MAX_LINES)
    .refine((lines) => new Set(lines.map((l) => l.lineId)).size === lines.length)
    .nullable(),
});

export const sendInvoiceRequestSchema = z.strictObject({ email: z.email().max(254) });

/** Up to 9,999,999.99, not 0. */
export const paymentAmountSchema = z
  .string()
  .regex(/^\d{1,7}(\.\d{1,2})?$/)
  .refine((value) => Number(value) > 0);

export const recordPaymentRequestSchema = z.strictObject({
  amount: paymentAmountSchema,
  /** The day the money came. */
  paidOn: day,
  note: z.string().trim().min(1).max(INVOICE_TEXT_MAX_LENGTH).nullable(),
});

export const reversePaymentRequestSchema = z.strictObject({
  reason: z.string().trim().min(1).max(INVOICE_TEXT_MAX_LENGTH),
});

export const listInvoicesQuerySchema = z.object({
  state: z.enum(INVOICE_STATES).optional(),
  /** Issued invoices that are not cancelled, by payment state. */
  payment: z.enum(PAYMENT_STATES).optional(),
  /** In the number or the customer's name. */
  search: z.string().trim().max(100).optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(INVOICE_LIST_MAX).default(50),
});

export const invoiceVatSchema = z.object({
  taxRate: z.string(),
  net: z.string(),
  vat: z.string(),
});

const ref = z.object({ id: z.uuid(), number: z.string() });

export const invoiceSummarySchema = z.object({
  id: z.uuid(),
  kind: z.enum(INVOICE_KINDS),
  state: z.enum(INVOICE_STATES),
  /** null: a draft. */
  number: z.string().nullable(),
  customer: z.object({ id: z.uuid(), name: z.string() }),
  issueDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  currency: z.string(),
  gross: z.string(),
  creditedGross: z.string(),
  paidGross: z.string(),
  /** Gross less credit notes and payments, not below 0. */
  owed: z.string(),
  /** null: a draft, credit note or cancelled invoice. */
  paymentState: z.enum(PAYMENT_STATES).nullable(),
});

export const invoicePaymentSchema = z.object({
  id: z.uuid(),
  amount: z.string(),
  paidOn: z.string(),
  note: z.string().nullable(),
  createdAt: z.string(),
  /** null: still counts. */
  reversedAt: z.string().nullable(),
  reversalReason: z.string().nullable(),
});

export const invoiceLineSchema = z.object({
  id: z.uuid(),
  description: z.string(),
  quantity: z.string(),
  unit: z.enum(INVOICE_UNITS).catch('piece'),
  unitPrice: z.string(),
  taxRate: z.string(),
  net: z.string(),
  /** What credit notes took of it. */
  creditedQuantity: z.string(),
});

export const invoiceSchema = invoiceSummarySchema.extend({
  customer: z.object({ id: z.uuid(), name: z.string(), email: z.string().nullable() }),
  language: z.enum(INVOICE_LANGUAGES),
  serviceFrom: z.string().nullable(),
  serviceTo: z.string().nullable(),
  /** On a credit note: the reason. */
  note: z.string().nullable(),
  smallBusiness: z.boolean(),
  /** An XRechnung file exists (`:id/xml`). */
  xml: z.boolean(),
  net: z.string(),
  vat: z.string(),
  byRate: z.array(invoiceVatSchema),
  lines: z.array(invoiceLineSchema),
  /** The invoice a credit note corrects. */
  corrects: ref.nullable(),
  creditNotes: z.array(ref.extend({ issueDate: z.string(), gross: z.string() })),
  sends: z.array(
    z.object({ email: z.string(), requestedAt: z.string(), sentAt: z.string().nullable() }),
  ),
  /** Oldest first. */
  payments: z.array(invoicePaymentSchema),
});

export const invoiceListResponseSchema = z.object({
  data: z.array(invoiceSummarySchema),
  nextCursor: z.uuid().nullable(),
});

/** Why an invoice can't be issued yet (`billing.invoice_incomplete`, details.missing). */
export const INVOICE_MISSING = [
  'businessDetails',
  'serviceDate',
  'lines',
  ...EINVOICE_MISSING,
] as const;

export type InvoiceLineInput = z.infer<typeof invoiceLineInputSchema>;
export type SaveInvoiceRequest = z.infer<typeof saveInvoiceRequestSchema>;
export type CreateCreditNoteRequest = z.infer<typeof createCreditNoteRequestSchema>;
export type SendInvoiceRequest = z.infer<typeof sendInvoiceRequestSchema>;
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;
export type InvoiceSummary = z.infer<typeof invoiceSummarySchema>;
export type InvoiceLine = z.infer<typeof invoiceLineSchema>;
export type Invoice = z.infer<typeof invoiceSchema>;
export type InvoicePayment = z.infer<typeof invoicePaymentSchema>;
export type RecordPaymentRequest = z.infer<typeof recordPaymentRequestSchema>;
export type ReversePaymentRequest = z.infer<typeof reversePaymentRequestSchema>;
export type InvoiceListResponse = z.infer<typeof invoiceListResponseSchema>;
