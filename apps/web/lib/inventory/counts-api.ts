import {
  type PutStockCountLineRequest,
  type StartStockCountRequest,
  type StockCount,
  stockCountListResponseSchema,
  stockCountSchema,
  type StockCountSummary,
} from '@durby/shared';
import { type Api, list, read, type Result, write } from '../api-call';
import type { ActionKey } from '../idempotency';

/** Stock counts (docs/modules/inventory.md → Stock counts). */

const BASE = '/api/v1/inventory/counts';

export const loadCounts = (store: Api): Promise<Result<StockCountSummary[]>> =>
  read(store, BASE, list(stockCountListResponseSchema));

export const loadCount = (store: Api, id: string): Promise<Result<StockCount>> =>
  read(store, `${BASE}/${id}`, stockCountSchema);

export const startCount = (store: Api, action: ActionKey, body: StartStockCountRequest) =>
  write(store, action, BASE, 'POST', body, stockCountSchema);

export const putCountLine = (
  store: Api,
  action: ActionKey,
  id: string,
  itemId: string,
  body: PutStockCountLineRequest,
) => write(store, action, `${BASE}/${id}/lines/${itemId}`, 'PUT', body, stockCountSchema);

export const decideCount = (
  store: Api,
  action: ActionKey,
  id: string,
  step: 'submit' | 'approve' | 'cancel',
) => write(store, action, `${BASE}/${id}/${step}`, 'POST', undefined, stockCountSchema);
