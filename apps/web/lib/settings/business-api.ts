import {
  type BusinessProfile,
  businessProfileSchema,
  type UpdateBusinessProfileRequest,
} from '@durby/shared';
import { type Api, read, type Result, write } from '../api-call';
import type { ActionKey } from '../idempotency';

/** What invoices say about the organization (docs/modules/billing.md → Business details, ADR 0101). */

const PATH = '/api/v1/organization/business-profile';

export const loadBusinessProfile = (store: Api): Promise<Result<BusinessProfile>> =>
  read(store, PATH, businessProfileSchema);

export const saveBusinessProfile = (
  store: Api,
  action: ActionKey,
  body: UpdateBusinessProfileRequest,
) => write(store, action, PATH, 'PATCH', body, businessProfileSchema);
