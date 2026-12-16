import { type StockLot, stockLotListResponseSchema } from '@durby/shared';
import { type Api, list, read, type Result } from '../api-call';

/** Lots in stock, earliest best-before first (docs/modules/inventory.md → Lots, ADR 0089). */
export const loadLots = (
  store: Api,
  query: { expiringWithinDays?: number; warehouseId?: string } = {},
): Promise<Result<StockLot[]>> => {
  const params = new URLSearchParams();
  if (query.expiringWithinDays !== undefined)
    params.set('expiringWithinDays', String(query.expiringWithinDays));
  if (query.warehouseId) params.set('warehouseId', query.warehouseId);
  const search = params.toString();
  return read(
    store,
    `/api/v1/inventory/lots${search ? `?${search}` : ''}`,
    list(stockLotListResponseSchema),
  );
};
