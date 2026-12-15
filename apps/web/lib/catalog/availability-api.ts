import {
  type AvailabilityItem,
  availabilityResponseSchema,
  type SetAvailabilityRequest,
  setAvailabilityResponseSchema,
} from '@durby/shared';
import { type Api, list, read, type Result, write } from '../api-call';
import type { ActionKey } from '../idempotency';

/** Sold out and allergens for the staff (docs/modules/catalog.md → Sold out, ADR 0097). */

const PATH = '/api/v1/catalog/availability';

export const loadAvailability = (
  store: Api,
  locationId: string,
): Promise<Result<AvailabilityItem[]>> =>
  read(
    store,
    `${PATH}?${new URLSearchParams({ locationId }).toString()}`,
    list(availabilityResponseSchema),
  );

export const setAvailability = (store: Api, action: ActionKey, body: SetAvailabilityRequest) =>
  write(store, action, PATH, 'POST', body, setAvailabilityResponseSchema);
