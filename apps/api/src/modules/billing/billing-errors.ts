import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../../platform/http';

/** Error codes of the billing module (docs/modules/billing.md, BILLING_ERROR_CODES). */
export const billingErrors = {
  customerNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'billing.customer_not_found', 'Customer not found.'),
  invoiceNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'billing.invoice_not_found', 'Invoice not found.'),
  invoiceNotDraft: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'billing.invoice_not_draft',
      'An issued invoice cannot be changed.',
    ),
  invoiceNotIssued: () =>
    new ApiError(HttpStatus.CONFLICT, 'billing.invoice_not_issued', 'Not an issued invoice.'),
  /** `missing`: INVOICE_MISSING. */
  invoiceIncomplete: (missing: readonly string[]) =>
    new ApiError(
      HttpStatus.CONFLICT,
      'billing.invoice_incomplete',
      'The invoice is not complete.',
      {
        missing,
      },
    ),
  creditExceeds: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'billing.credit_exceeds',
      'More than is left of the invoice, or nothing.',
    ),
  invoiceNotPayable: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'billing.invoice_not_payable',
      'Only issued invoices take payments.',
    ),
  paymentTooLarge: () =>
    new ApiError(HttpStatus.CONFLICT, 'billing.payment_too_large', 'More than is owed.'),
  paymentNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'billing.payment_not_found', 'Payment not found.'),
  paymentReversed: () =>
    new ApiError(HttpStatus.CONFLICT, 'billing.payment_reversed', 'Already reversed.'),
};
