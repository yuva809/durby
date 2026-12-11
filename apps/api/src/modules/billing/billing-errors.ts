import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../../platform/http';

/** Error codes of the billing module (docs/modules/billing.md, BILLING_ERROR_CODES). */
export const billingErrors = {
  customerNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'billing.customer_not_found', 'Customer not found.'),
};
