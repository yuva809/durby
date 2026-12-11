import { randomUUID } from 'node:crypto';
import { request as playwrightRequest } from '@playwright/test';
import { API, json, type Session, signInApi, switchTo } from './parties';

/**
 * E2E areas: a spec that publishes a floor plan does it in an area of its own, named `E2E …`, and removes the area
 * after it, passed or failed, so no plan of a test is left on Service or the host map. Removing moves the area's
 * tables out of it (archived; tables are never deleted, ADR 0073) and deletes the area; its plan goes with it, since
 * plans are shown only for areas that exist. The global setup removes any an interrupted run left.
 */

export const isE2eArea = (name: string): boolean => name.startsWith('E2E ');

interface Area {
  id: string;
  name: string;
}

interface Table {
  id: string;
  areaId: string | null;
  archivedAt: string | null;
}

type Auth = { authorization: string };

/** Runs `step` as the owner in `organization` (by name), then puts the owner's last-used organization back. */
async function asOwnerIn<T>(
  organization: string | null,
  step: (auth: Auth, session: Session) => Promise<T>,
): Promise<T[]> {
  const api = await playwrightRequest.newContext();
  try {
    const session = await signInApi(api);
    const results: T[] = [];
    for (const org of session.organizations) {
      if (organization !== null && org.name !== organization) continue;
      const token =
        org.id === session.activeOrganizationId
          ? session.accessToken
          : (await switchTo(api, session.accessToken, org.id)).accessToken;
      results.push(await step({ authorization: `Bearer ${token}` }, session));
    }
    const last = session.organizations.at(-1)?.id;
    if (session.activeOrganizationId && last && last !== session.activeOrganizationId)
      await switchTo(api, session.accessToken, session.activeOrganizationId);
    return results;
  } finally {
    await api.dispose();
  }
}

const write = (auth: Auth) => ({ ...auth, 'Idempotency-Key': randomUUID() });

/** A new area at the organization's first location, sorted last: `E2E <what> <time>`. */
export async function createE2eArea(
  organization: 'Demo Bistro' | 'Demo Café',
  what: string,
): Promise<string> {
  const name = `E2E ${what} ${Date.now() % 1_000_000}`;
  await asOwnerIn(organization, async (auth) => {
    const api = await playwrightRequest.newContext();
    try {
      const locations = (
        await json<{ data: { id: string }[] }>(api.get(`${API}/locations`, { headers: auth }))
      ).data;
      await json(
        api.post(`${API}/pos/areas`, {
          headers: write(auth),
          data: { locationId: locations[0]!.id, name, sortOrder: 1_000_000 },
        }),
      );
    } finally {
      await api.dispose();
    }
  });
  return name;
}

/** Removes the areas whose name `matches` (default: every `E2E ` area) everywhere the owner works. Returns how many. */
export async function removeE2eAreas(
  matches: (name: string) => boolean = isE2eArea,
): Promise<number> {
  const counts = await asOwnerIn(null, async (auth) => {
    const api = await playwrightRequest.newContext();
    let removed = 0;
    try {
      const locations = (
        await json<{ data: { id: string }[] }>(api.get(`${API}/locations`, { headers: auth }))
      ).data;
      for (const { id: locationId } of locations) {
        const areas = (
          await json<{ data: Area[] }>(
            api.get(`${API}/pos/areas?locationId=${locationId}`, { headers: auth }),
          )
        ).data.filter((a) => isE2eArea(a.name) && matches(a.name));
        if (areas.length === 0) continue;
        const tables = (
          await json<{ data: Table[] }>(
            api.get(`${API}/pos/tables?locationId=${locationId}&includeArchived=true`, {
              headers: auth,
            }),
          )
        ).data;
        for (const area of areas) {
          for (const table of tables.filter((t) => t.areaId === area.id)) {
            await json(
              api.patch(`${API}/pos/tables/${table.id}`, {
                headers: write(auth),
                data: { areaId: null, archived: true },
              }),
            );
          }
          const res = await api.delete(`${API}/pos/areas/${area.id}`, { headers: write(auth) });
          if (res.ok()) removed++;
          else console.warn(`e2e cleanup: deleting area ${area.name} answered ${res.status()}`);
        }
      }
    } finally {
      await api.dispose();
    }
    return removed;
  });
  return counts.reduce((a, b) => a + b, 0);
}
