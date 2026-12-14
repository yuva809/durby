import { z } from 'zod';
import { BUSINESS_TEXT_MAX_LENGTH, businessCountrySchema, vatIdSchema } from '../business-ids';
import { EINVOICE_FORMATS } from '../einvoice';

/** /api/v1/billing (docs/modules/billing.md, ADR 0101): the businesses an organization writes invoices to. */

export const BILLING_NOTE_MAX_LENGTH = 500;
export const BILLING_PAYMENT_DAYS_DEFAULT = 14;
export const BILLING_PAYMENT_DAYS_MAX = 365;

const text = z.string().trim().min(1).max(BUSINESS_TEXT_MAX_LENGTH);

const required = { name: text, street: text, postalCode: text, city: text };
const optional = {
  /** Contact person. */
  contact: text.nullable(),
  vatId: vatIdSchema.nullable(),
  email: z.email().max(254).nullable(),
  phone: text.nullable(),
  /** What the customer wants on its invoices; the Leitweg-ID of a public body. */
  buyerReference: text.nullable(),
  note: z.string().trim().min(1).max(BILLING_NOTE_MAX_LENGTH).nullable(),
};
const paymentDays = z.int().min(0).max(BILLING_PAYMENT_DAYS_MAX);

export const billingCustomerSchema = z.object({
  id: z.uuid(),
  /** Series billing.customer. */
  number: z.string(),
  name: z.string(),
  contact: z.string().nullable(),
  street: z.string(),
  postalCode: z.string(),
  city: z.string(),
  country: z.string(),
  vatId: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  buyerReference: z.string().nullable(),
  paymentDays: z.number(),
  note: z.string().nullable(),
  einvoiceFormat: z.enum(EINVOICE_FORMATS),
  archivedAt: z.iso.datetime().nullable(),
});

export const createBillingCustomerRequestSchema = z.strictObject({
  ...required,
  ...z.object(optional).partial().shape,
  country: businessCountrySchema.default('DE'),
  paymentDays: paymentDays.default(BILLING_PAYMENT_DAYS_DEFAULT),
  einvoiceFormat: z.enum(EINVOICE_FORMATS).default('zugferd'),
});

export const updateBillingCustomerRequestSchema = z
  .strictObject({
    ...required,
    ...optional,
    country: businessCountrySchema,
    paymentDays,
    einvoiceFormat: z.enum(EINVOICE_FORMATS),
    /** Archive or restore; also needs `billing.customers.delete`. */
    archived: z.boolean(),
  })
  .partial();

export const listBillingCustomersQuerySchema = z.object({
  includeArchived: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

export const billingCustomerListResponseSchema = z.object({ data: z.array(billingCustomerSchema) });

export const BILLING_ERROR_CODES = [
  'billing.customer_not_found',
  'billing.invoice_not_found',
  'billing.invoice_not_draft',
  'billing.invoice_not_issued',
  'billing.invoice_incomplete',
  'billing.credit_exceeds',
  'billing.invoice_not_payable',
  'billing.payment_too_large',
  'billing.payment_not_found',
  'billing.payment_reversed',
] as const;

export type BillingErrorCode = (typeof BILLING_ERROR_CODES)[number];
export type BillingCustomer = z.infer<typeof billingCustomerSchema>;
export type BillingCustomerListResponse = z.infer<typeof billingCustomerListResponseSchema>;
export type CreateBillingCustomerRequest = z.infer<typeof createBillingCustomerRequestSchema>;
export type UpdateBillingCustomerRequest = z.infer<typeof updateBillingCustomerRequestSchema>;
export type ListBillingCustomersQuery = z.infer<typeof listBillingCustomersQuerySchema>;
