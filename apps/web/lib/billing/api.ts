import {
  type BillingCustomer,
  billingCustomerListResponseSchema,
  billingCustomerSchema,
  type CreateBillingCustomerRequest,
  type UpdateBillingCustomerRequest,
} from '@durby/shared';
import { type Api, list, read, type Result, write } from '../api-call';
import type { ActionKey } from '../idempotency';

/** Calls of the billing pages (docs/modules/billing.md → Web, ADR 0101). */

const CUSTOMERS = '/api/v1/billing/customers';

export const loadBillingCustomers = (
  store: Api,
  includeArchived: boolean,
): Promise<Result<BillingCustomer[]>> =>
  read(
    store,
    `${CUSTOMERS}${includeArchived ? '?includeArchived=true' : ''}`,
    list(billingCustomerListResponseSchema),
  );

export const createBillingCustomer = (
  store: Api,
  action: ActionKey,
  body: CreateBillingCustomerRequest,
) => write(store, action, CUSTOMERS, 'POST', body, billingCustomerSchema);

export const updateBillingCustomer = (
  store: Api,
  action: ActionKey,
  id: string,
  body: UpdateBillingCustomerRequest,
) => write(store, action, `${CUSTOMERS}/${id}`, 'PATCH', body, billingCustomerSchema);

/** Every word of the search in the name, number, city or contact person. */
export function matchesCustomer(customer: BillingCustomer, search: string): boolean {
  const text = [customer.name, customer.number, customer.city, customer.contact]
    .join(' ')
    .toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}
