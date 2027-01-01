import {
  type ExpiryOptions,
  expiryOptionsSchema,
  SET_EXPIRY_MAX_LINES,
  type SetStockExpiryRequest,
  setStockExpiryResponseSchema,
  type StockLot,
  stockLotListResponseSchema,
  TRACK_LOTS_MAX_ITEMS,
  type TrackLotsResponse,
  trackLotsResponseSchema,
  type UndatedStock,
  undatedStockListResponseSchema,
} from '@durby/shared';
import { type Api, list, read, type Result, write } from '../api-call';
import type { ActionKey } from '../idempotency';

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

/** The organization's best-before settings (ADR 0110). */
export const loadExpiryOptions = (store: Api): Promise<Result<ExpiryOptions>> =>
  read(store, '/api/v1/inventory/expiry-options', expiryOptionsSchema);

/** Stock without a best-before date. */
export const loadUndated = (store: Api): Promise<Result<UndatedStock[]>> =>
  read(store, '/api/v1/inventory/stock/undated', list(undatedStockListResponseSchema));

const withoutWarehouse = (line: ExpiryLine): SetStockExpiryRequest['lines'][number] => {
  const { warehouseId, ...rest } = line;
  void warehouseId;
  return rest;
};

export type ExpiryLine = SetStockExpiryRequest['lines'][number] & { warehouseId: string };

/**
 * Dates for stock, a request per warehouse and 100 lines. It stops at the first refusal; what was saved before it stays.
 */
export async function setExpiry(
  store: Api,
  action: ActionKey,
  lines: readonly ExpiryLine[],
  /** After each request: what it saved, so a retry sends only the rest (with the failed request's own key). */
  onSaved: (lines: readonly ExpiryLine[]) => void = () => {},
): Promise<Result<{ updated: number }>> {
  const byWarehouse = new Map<string, ExpiryLine[]>();
  for (const line of lines) {
    byWarehouse.set(line.warehouseId, [...(byWarehouse.get(line.warehouseId) ?? []), line]);
  }
  let updated = 0;
  for (const [warehouseId, own] of byWarehouse) {
    for (let i = 0; i < own.length; i += SET_EXPIRY_MAX_LINES) {
      const part = own.slice(i, i + SET_EXPIRY_MAX_LINES);
      const result = await write(
        store,
        action,
        '/api/v1/inventory/stock/expiry',
        'POST',
        { warehouseId, lines: part.map(withoutWarehouse) },
        setStockExpiryResponseSchema,
      );
      if (!result.ok) return result;
      updated += result.data?.updated ?? 0;
      onSaved(part);
    }
  }
  return { ok: true, data: { updated } };
}

/** Lot tracking on or off for many items, 100 at a time; repeating it changes nothing more. */
export async function trackLots(
  store: Api,
  action: ActionKey,
  itemIds: readonly string[],
  tracksLots: boolean,
): Promise<Result<TrackLotsResponse>> {
  const total = { changed: 0, kept: 0 };
  for (let i = 0; i < itemIds.length; i += TRACK_LOTS_MAX_ITEMS) {
    const result = await write(
      store,
      action,
      '/api/v1/inventory/items/track-lots',
      'POST',
      { itemIds: itemIds.slice(i, i + TRACK_LOTS_MAX_ITEMS), tracksLots },
      trackLotsResponseSchema,
    );
    if (!result.ok) return result;
    total.changed += result.data?.changed ?? 0;
    total.kept += result.data?.kept ?? 0;
  }
  return { ok: true, data: total };
}
