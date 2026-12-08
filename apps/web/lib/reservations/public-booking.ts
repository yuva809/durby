import {
  type Hold,
  holdSchema,
  type ManageBooking,
  manageBookingSchema,
  type PublicAvailability,
  publicAvailabilitySchema,
  type PublicBooking,
  type PublicBookingPage,
  publicBookingPageSchema,
  type PublicBookingRequest,
  publicBookingSchema,
  type PublicRequestRequest,
} from '@durby/shared';
import type { ApiErrorCode } from '../auth/errors';
import { retryOnceIfBusy } from '../api-call';
import { errorCode } from '../auth/session';

/**
 * The guest's booking page and manage link (docs/modules/reservations.md → R2.6): no session. The restaurant is
 * found from the slug on this domain; the manage token goes in the Authorization header, never in a URL.
 */

/** What the shared zod schemas offer, without a zod dependency here. */
interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

export type Result<T> = { ok: true; data: T } | { ok: false; code: ApiErrorCode | 'unknown' };

const BASE = '/api/v1/public/booking';

async function call<T>(
  schema: Schema<T>,
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown; token?: string },
  fetchImpl: typeof fetch,
): Promise<Result<T>> {
  try {
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.token) headers.authorization = `Bearer ${init.token}`;
    // A busy database answers 503 with Retry-After: ask once more, as the signed-in app does (ADR 0021). Every
    // public write is safe to repeat: a hold is replaced by its key, and a booking, request or cancel sent again
    // returns the same answer.
    const res = await retryOnceIfBusy(() =>
      fetchImpl(`${BASE}${path}`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        cache: 'no-store',
        credentials: 'omit',
      }),
    );
    if (!res.ok) return { ok: false, code: await errorCode(res) };
    const parsed = schema.safeParse(await res.json());
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: 'unknown' };
  } catch {
    return { ok: false, code: 'unknown' };
  }
}

const slugPath = (slug: string) => `/${encodeURIComponent(slug)}`;

export const loadBookingPage = (slug: string, f: typeof fetch = fetch) =>
  call<PublicBookingPage>(publicBookingPageSchema, slugPath(slug), {}, f);

export const loadAvailability = (
  slug: string,
  date: string,
  partySize: number,
  f: typeof fetch = fetch,
) =>
  call<PublicAvailability>(
    publicAvailabilitySchema,
    `${slugPath(slug)}/availability?date=${encodeURIComponent(date)}&partySize=${partySize}`,
    {},
    f,
  );

export const holdSlot = (
  slug: string,
  body: { startsAt: string; partySize: number; replaceHoldId?: string; website?: string },
  f: typeof fetch = fetch,
) => call<Hold>(holdSchema, `${slugPath(slug)}/holds`, { method: 'POST', body }, f);

export const bookHeld = (slug: string, body: PublicBookingRequest, f: typeof fetch = fetch) =>
  call<PublicBooking>(
    publicBookingSchema,
    `${slugPath(slug)}/reservations`,
    { method: 'POST', body },
    f,
  );

export const sendRequest = (slug: string, body: PublicRequestRequest, f: typeof fetch = fetch) =>
  call<PublicBooking>(
    publicBookingSchema,
    `${slugPath(slug)}/requests`,
    { method: 'POST', body },
    f,
  );

export const loadManaged = (token: string, f: typeof fetch = fetch) =>
  call<ManageBooking>(manageBookingSchema, '/manage', { token }, f);

export const cancelManaged = (token: string, f: typeof fetch = fetch) =>
  call<ManageBooking>(manageBookingSchema, '/manage/cancel', { method: 'POST', token }, f);

/** The manage link's path; the token stays in the fragment so it never reaches a server log. */
export const manageHref = (token: string) => `/b/manage#${token}`;
