import {
  type CreateCreditNoteRequest,
  type Invoice,
  type InvoiceListResponse,
  invoiceListResponseSchema,
  invoiceSchema,
  type InvoiceState,
  type PaymentState,
  type RecordPaymentRequest,
  type SaveInvoiceRequest,
} from '@durby/shared';
import { type Api, read, type Result, write } from '../api-call';
import { saveBlob } from '../csv';
import type { ActionKey } from '../idempotency';

/** Calls of the invoice pages (docs/modules/billing.md → Invoices, ADR 0102). */

const INVOICES = '/api/v1/billing/invoices';

export interface InvoiceFilter {
  state?: InvoiceState;
  payment?: PaymentState;
  search?: string;
}

export function loadInvoices(
  store: Api,
  filter: InvoiceFilter,
  cursor?: string,
): Promise<Result<InvoiceListResponse>> {
  const query = new URLSearchParams();
  if (filter.state) query.set('state', filter.state);
  if (filter.payment) query.set('payment', filter.payment);
  if (filter.search) query.set('search', filter.search);
  if (cursor) query.set('cursor', cursor);
  return read(store, query.size ? `${INVOICES}?${query}` : INVOICES, invoiceListResponseSchema);
}

export const loadInvoice = (store: Api, id: string): Promise<Result<Invoice>> =>
  read(store, `${INVOICES}/${id}`, invoiceSchema);

/** Without `id`: a new draft. */
export const saveInvoice = (
  store: Api,
  action: ActionKey,
  id: string | null,
  body: SaveInvoiceRequest,
) =>
  id === null
    ? write(store, action, INVOICES, 'POST', body, invoiceSchema)
    : write(store, action, `${INVOICES}/${id}`, 'PATCH', body, invoiceSchema);

export const deleteInvoice = (store: Api, action: ActionKey, id: string) =>
  write(store, action, `${INVOICES}/${id}`, 'DELETE');

export const issueInvoice = (store: Api, action: ActionKey, id: string) =>
  write(store, action, `${INVOICES}/${id}/issue`, 'POST', {}, invoiceSchema);

export const creditInvoice = (
  store: Api,
  action: ActionKey,
  id: string,
  body: CreateCreditNoteRequest,
) => write(store, action, `${INVOICES}/${id}/credit-notes`, 'POST', body, invoiceSchema);

export const recordPayment = (
  store: Api,
  action: ActionKey,
  id: string,
  body: RecordPaymentRequest,
) => write(store, action, `${INVOICES}/${id}/payments`, 'POST', body, invoiceSchema);

export const reversePayment = (
  store: Api,
  action: ActionKey,
  id: string,
  paymentId: string,
  reason: string,
) =>
  write(
    store,
    action,
    `${INVOICES}/${id}/payments/${paymentId}/reverse`,
    'POST',
    { reason },
    invoiceSchema,
  );

export const sendInvoice = (store: Api, action: ActionKey, id: string, email: string) =>
  write(store, action, `${INVOICES}/${id}/send`, 'POST', { email }, invoiceSchema);

/** Hands the viewer the PDF or the XRechnung; false when it can't be loaded. */
export async function downloadInvoice(
  store: Api,
  id: string,
  number: string,
  file: 'pdf' | 'xml' = 'pdf',
): Promise<boolean> {
  try {
    const res = await store.apiFetch(`${INVOICES}/${id}/${file}`, { cache: 'no-store' });
    if (!res.ok) return false;
    saveBlob(`${number}.${file}`, await res.blob());
    return true;
  } catch {
    return false;
  }
}
