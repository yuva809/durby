import {
  type RequestsHintsResponse,
  requestsHintsResponseSchema,
  type RequestsOverviewResponse,
  requestsOverviewResponseSchema,
} from '@durby/shared';
import { type Api, read, type Result } from '../api-call';

/** The overview of branch orders (docs/modules/orders.md, ADR 0112). */
export function loadRequestsOverview(
  store: Api,
  filter: { from: string; to: string; locationId: string | null; itemId: string | null },
): Promise<Result<RequestsOverviewResponse>> {
  const search = new URLSearchParams({ from: filter.from, to: filter.to });
  if (filter.locationId) search.set('locationId', filter.locationId);
  if (filter.itemId) search.set('itemId', filter.itemId);
  return read(
    store,
    `/api/v1/stock-requests/overview?${search.toString()}`,
    requestsOverviewResponseSchema,
  );
}

/** What needs a look now (ADR 0113). */
export const loadRequestsHints = (store: Api): Promise<Result<RequestsHintsResponse>> =>
  read(store, '/api/v1/stock-requests/hints', requestsHintsResponseSchema);
