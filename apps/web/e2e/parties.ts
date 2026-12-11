import { randomUUID } from 'node:crypto';
import { type APIRequestContext, request as playwrightRequest } from '@playwright/test';
import { DEV_PASSWORD, DOMAINS } from './support';

/**
 * E2E parties (bookings and walk-ins the suite makes): every guest name starts with `E2E `, and every party a test makes
 * is finished or cancelled after it, passed or failed, so the next run finds the tables free. The global setup ends any
 * that are still open (an interrupted run) before the suite starts.
 */

export const API = process.env.E2E_API_URL ?? 'http://localhost:4000/api/v1';
/** Names from before the tag (2026-12-09 and earlier), still ended by the global setup. */
const LEGACY = /^(Smoke|Live|Restart|Map|Phone) \d{13}$|^Ada Lovelace$/;

/** A guest name for a party a test makes: tagged, unique. */
export const e2eGuest = (what: string): string => `E2E ${what} ${Date.now()}`;

export const isE2eGuest = (name: string | null): boolean =>
  name !== null && (name.startsWith('E2E ') || LEGACY.test(name));

const OPEN = ['requested', 'pending', 'booked', 'arrived', 'seated'] as const;

interface Booking {
  id: string;
  status: string;
  guest: { name: string | null };
}

/**
 * Ends the open parties whose guest name `matches`, at every location of every organization the owner works in,
 * from three days back to two weeks ahead: seated ones are finished, requests declined, the others cancelled.
 * Returns how many it ended.
 */
export async function endE2eParties(
  matches: (name: string | null) => boolean = isE2eGuest,
): Promise<number> {
  const api = await playwrightRequest.newContext();
  try {
    // The owner works in several organizations (seed-dev); a token sees only its active one.
    const session = await signInApi(api);
    const from = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const to = new Date(Date.now() + 14 * 86_400_000).toISOString();
    let ended = 0;
    for (const organization of session.organizations) {
      const token =
        organization.id === session.activeOrganizationId
          ? session.accessToken
          : (await switchTo(api, session.accessToken, organization.id)).accessToken;
      const auth = { authorization: `Bearer ${token}` };
      const locations = (
        await json<{ data: { id: string }[] }>(api.get(`${API}/locations`, { headers: auth }))
      ).data;
      for (const { id: locationId } of locations) {
        const query = new URLSearchParams({ locationId, from, to });
        const bookings = (
          await json<{ data: Booking[] }>(
            api.get(`${API}/reservations?${query}`, { headers: auth }),
          )
        ).data;
        for (const b of bookings) {
          if (!OPEN.includes(b.status as (typeof OPEN)[number]) || !matches(b.guest.name)) continue;
          const action =
            b.status === 'seated' ? 'finish' : b.status === 'requested' ? 'decline' : 'cancel';
          const res = await api.post(`${API}/reservations/${b.id}/${action}`, {
            headers: { ...auth, 'Idempotency-Key': randomUUID() },
            data: {},
          });
          if (res.ok()) ended++;
          else console.warn(`e2e cleanup: ${action} ${b.id} answered ${res.status()}`);
        }
      }
    }
    // Switching moves the owner's last-used organization: put it back, so the next sign-in lands where it did.
    const last = session.organizations.at(-1)?.id;
    if (session.activeOrganizationId && last && last !== session.activeOrganizationId)
      await switchTo(api, session.accessToken, session.activeOrganizationId);
    return ended;
  } finally {
    await api.dispose();
  }
}

export interface Session {
  accessToken: string;
  activeOrganizationId: string | null;
  organizations: { id: string; name: string }[];
}

/** The owner of seed-dev's organizations, through the api (the web's origin, as the browser would send it). */
export async function signInApi(api: APIRequestContext): Promise<Session> {
  const res = api.post(`${API}/auth/login`, {
    headers: { origin: DOMAINS.durby, 'Idempotency-Key': randomUUID() },
    data: { email: 'owner@durby.local', password: DEV_PASSWORD },
  });
  return json<Session>(res);
}

export function switchTo(
  api: APIRequestContext,
  token: string,
  organizationId: string,
): Promise<Session> {
  return json<Session>(
    api.post(`${API}/auth/switch-organization`, {
      headers: { origin: DOMAINS.durby, authorization: `Bearer ${token}` },
      data: { organizationId },
    }),
  );
}

export async function json<T>(
  pending: Promise<{ ok(): boolean; status(): number; json(): Promise<unknown> }>,
): Promise<T> {
  const res = await pending;
  if (!res.ok()) throw new Error(`e2e cleanup: the api answered ${res.status()}`);
  return (await res.json()) as T;
}

/**
 * For a spec file: names its parties and ends them after each test, passed or failed. `guest()` gives a tagged name.
 */
export function partiesOfEachTest(test: { afterEach(fn: () => Promise<void>): void }) {
  const made: string[] = [];
  test.afterEach(async () => {
    const names = made.splice(0);
    if (names.length > 0) await endE2eParties((name) => name !== null && names.includes(name));
  });
  return {
    guest(what: string): string {
      const name = e2eGuest(what);
      made.push(name);
      return name;
    },
  };
}
