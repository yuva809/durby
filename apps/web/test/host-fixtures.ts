import {
  type Reservation,
  type ReservationsFloorResponse,
  type ReservationsFloorTable,
  type SystemRole,
  systemRolePermissions,
} from '@durby/shared';
import { screen } from '@testing-library/react';
import { mockState } from './mocks';
import { sessionFixture } from './session-fixture';

/** Fixtures of the /host tests (host.test.tsx, host-map.test.tsx): one Saturday evening in Berlin. */

/** Saturday 2027-03-06, 19:00 in Berlin (CET). */
export const T = (hhmm: string, date = '2027-03-06') =>
  new Date(`${date}T${hhmm}:00+01:00`).toISOString();
export const NOW = T('19:00');

export const id = (n: number) => `0190a000-0000-7000-8000-0000000008${String(n).padStart(2, '0')}`;
export const MAIN = { id: id(1), name: 'Main street', brandId: id(90) };

export function signedInAs(role: SystemRole) {
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions(role)],
    activeFeatures: ['pos', 'reservations'],
  });
}

export function table(n: number, name: string, over: Partial<ReservationsFloorTable> = {}) {
  return {
    id: id(10 + n),
    locationId: MAIN.id,
    name,
    seats: 4,
    areaId: null,
    area: null,
    shape: 'square',
    color: 'neutral',
    sortOrder: n,
    state: 'free',
    overrun: false,
    walkInOnly: false,
    needsCleaning: false,
    minParty: 1,
    maxParty: null,
    current: null,
    next: null,
    occupied: false,
    occupiedSince: null,
    covers: null,
    ...over,
  } satisfies ReservationsFloorTable;
}

export function booking(n: number, name: string, over: Partial<Reservation> = {}): Reservation {
  return {
    id: id(40 + n),
    number: `RES-2027-00000${n}`,
    locationId: MAIN.id,
    status: 'booked',
    source: 'staff',
    channel: null,
    partySize: 2,
    startsAt: T('19:30'),
    endsAt: T('21:00'),
    tableIds: [id(12)],
    guest: { id: id(60 + n), name, email: null, phone: null, locale: 'en', anonymisedAt: null },
    guestNote: null,
    staffNote: null,
    createdAt: T('12:00'),
    lastChangeId: id(70 + n),
    lastChange: {
      id: id(70 + n),
      fromStatus: null,
      toStatus: 'booked',
      undoesId: null,
      actorKind: 'user',
      sourceOrderId: null,
      createdAt: T('12:00'),
    },
    tablesNotInService: [],
    ...over,
  };
}

export const WEBER = booking(1, 'Weber'); // T2, 19:30
export const KLEIN = booking(2, 'Klein', {
  status: 'seated',
  startsAt: T('18:55'),
  endsAt: T('20:25'),
  tableIds: [id(13)],
  lastChangeId: id(82),
  lastChange: {
    id: id(82),
    fromStatus: 'booked',
    toStatus: 'seated',
    undoesId: null,
    actorKind: 'system',
    sourceOrderId: id(99),
    createdAt: T('18:58'),
  },
});
// Late (18:50), on T4 where a till order overruns.
export const SCHMIDT = booking(3, 'Schmidt', { startsAt: T('18:50'), tableIds: [id(14)] });
export const ALI = booking(4, 'Ali', {
  startsAt: T('21:00'),
  endsAt: T('22:30'),
  tableIds: [id(19)],
  tablesNotInService: [id(19)],
});
export const DAY = [KLEIN, SCHMIDT, WEBER, ALI];

export const FLOOR: ReservationsFloorResponse = {
  data: [
    table(1, 'T1', {
      state: 'occupied',
      occupied: true,
      occupiedSince: T('18:20'),
      covers: 3,
      current: {
        reservationId: null,
        partySize: 3,
        guestName: null,
        since: T('18:20'),
        until: T('20:20'),
        servedBy: 'Anna',
      },
    }),
    table(2, 'T2', {
      state: 'reserved_soon',
      next: {
        reservationId: WEBER.id,
        startsAt: WEBER.startsAt,
        partySize: 2,
        guestName: 'Weber',
        tableStillOccupied: false,
      },
    }),
    table(3, 'T3', {
      state: 'occupied',
      occupied: true,
      occupiedSince: T('18:55'),
      covers: 2,
      current: {
        reservationId: KLEIN.id,
        partySize: 2,
        guestName: 'Klein',
        since: T('18:55'),
        until: T('20:25'),
        servedBy: 'Ben',
      },
    }),
    table(4, 'T4', {
      state: 'occupied',
      overrun: true,
      occupied: true,
      current: {
        reservationId: null,
        partySize: 2,
        guestName: null,
        since: T('17:00'),
        until: T('19:30'),
        servedBy: null,
      },
      next: {
        reservationId: SCHMIDT.id,
        startsAt: SCHMIDT.startsAt,
        partySize: 2,
        guestName: 'Schmidt',
        tableStillOccupied: true,
      },
    }),
    table(5, 'W5', { walkInOnly: true }),
  ],
  at: NOW,
  date: '2027-03-06',
  live: true,
  timeZone: 'Europe/Berlin',
  horizonMinutes: 60,
  slotIntervalMinutes: 15,
  walkInAllowed: true,
  serviceWindows: [{ start: T('11:00'), end: T('23:00') }],
};

export type Answer = (query: URLSearchParams, body: unknown) => Response;

/** Answers by `METHOD path`; records reads and writes (with their Idempotency-Key). */
export function api(answers: Record<string, Answer>) {
  const writes: { method: string; path: string; body: unknown; key: string | null }[] = [];
  const reads: string[] = [];
  mockState.store.apiFetch.mockImplementation((input: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const [path = '', search = ''] = input.split('?');
    const body: unknown = init?.body ? JSON.parse(init.body as string) : null;
    if (method === 'GET') reads.push(input);
    else
      writes.push({
        method,
        path,
        body,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
    const answer = answers[`${method} ${path}`];
    return Promise.resolve(
      answer ? answer(new URLSearchParams(search), body) : Response.json({ data: [] }),
    );
  });
  return { writes, reads };
}

export const BASE: Record<string, Answer> = {
  'GET /api/v1/locations': () => Response.json({ data: [MAIN] }),
  'GET /api/v1/reservations/floor': () => Response.json(FLOOR),
  'GET /api/v1/reservations': () => Response.json({ data: DAY }),
  'GET /api/v1/reservations/waitlist': () =>
    Response.json({ holdMinutes: 10, readyText: { en: 'x', de: 'x' }, open: [], ended: [] }),
};
export const refused = (code: string, status = 409) =>
  Response.json({ code, message: code }, { status });

export const rowOf = async (guest: string) =>
  (await screen.findAllByTestId('timeline-row')).find((r) => r.dataset.guest === guest)!;
export const tileOf = (name: string) =>
  screen.getAllByTestId('host-table').find((r) => r.dataset.name === name)!;
