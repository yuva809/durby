import { z } from 'zod';

/** An invoice should be emailed (docs/modules/billing.md → Email). Consumer: the worker sends it; who and what are in the rows. */
export const billingInvoiceSendRequestedV1 = z.strictObject({ sendId: z.uuid() });
