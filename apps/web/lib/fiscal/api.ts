import {
  type CancelReceiptRequest,
  cashMovementSchema,
  type CashMovementRequest,
  type CheckoutRequest,
  type FiscalTransactionIssue,
  fiscalTransactionIssueListResponseSchema,
  receiptListResponseSchema,
  type ReceiptSummary,
  type FiscalUnit,
  fiscalUnitListResponseSchema,
  fiscalUnitSchema,
  type Receipt,
  receiptSchema,
} from '@durby/shared';
import { type Api, list, read, type Result, write } from '../api-call';
import type { ActionKey } from '../idempotency';

/** Fiscal (docs/modules/fiscal.md, ADR 0090): each location's TSE, and checkout into signed receipts. */

const BASE = '/api/v1/fiscal';

export const loadFiscalUnits = (store: Api): Promise<Result<FiscalUnit[]>> =>
  read(store, `${BASE}/units`, list(fiscalUnitListResponseSchema));

/** Starts or continues the location's TSE setup (safe to repeat). */
export const enableFiscal = (store: Api, action: ActionKey, locationId: string) =>
  write(store, action, `${BASE}/units`, 'POST', { locationId }, fiscalUnitSchema);

export const checkout = (store: Api, action: ActionKey, body: CheckoutRequest) =>
  write(store, action, `${BASE}/checkout`, 'POST', body, receiptSchema);

export const loadReceipt = (store: Api, id: string): Promise<Result<Receipt>> =>
  read(store, `${BASE}/receipts/${id}`, receiptSchema);

/** A location's latest receipts, newest first (ADR 0091). */
export const loadReceipts = (store: Api, locationId: string): Promise<Result<ReceiptSummary[]>> =>
  read(
    store,
    `${BASE}/receipts?locationId=${encodeURIComponent(locationId)}`,
    list(receiptListResponseSchema),
  );

/** Storno of a whole receipt: answers the signed cancellation receipt. */
export const cancelReceipt = (
  store: Api,
  action: ActionKey,
  id: string,
  body: CancelReceiptRequest,
) => write(store, action, `${BASE}/receipts/${id}/cancel`, 'POST', body, receiptSchema);

export const moveCash = (store: Api, action: ActionKey, body: CashMovementRequest) =>
  write(store, action, `${BASE}/cash-movements`, 'POST', body, cashMovementSchema);

/** TSE transactions fiskaly has not signed yet. */
export const loadFiscalIssues = (store: Api): Promise<Result<FiscalTransactionIssue[]>> =>
  read(store, `${BASE}/transactions`, list(fiscalTransactionIssueListResponseSchema));

export const retryFiscal = (store: Api, action: ActionKey, id: string) =>
  write(store, action, `${BASE}/transactions/${id}/retry`, 'POST', {});
