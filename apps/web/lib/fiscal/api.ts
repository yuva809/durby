import {
  type CheckoutRequest,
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
