import type { LivePlan, Reservation, ReservationsFloorTable } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import {
  hostSections,
  joinedWith,
  laterSteps,
  lookOf,
  momentFromAddress,
  nearestStep,
  partyFit,
  planBox,
} from './host-map';

const T = (hhmm: string, date = '2027-03-06') => new Date(`${date}T${hhmm}:00+01:00`).toISOString();
const ms = (hhmm: string, date?: string) => Date.parse(T(hhmm, date));
const id = (n: number) => `0190a000-0000-7000-8000-0000000009${String(n).padStart(2, '0')}`;

function booking(n: number, over: Partial<Reservation> = {}): Reservation {
  return {
    id: id(n),
    number: `RES-2027-0000${n}`,
    locationId: id(99),
    status: 'booked',
    source: 'staff',
    channel: null,
    partySize: 4,
    startsAt: T('19:00'),
    endsAt: T('20:30'),
    tableIds: [],
    guest: {
      id: id(80 + n),
      name: `Guest ${n}`,
      email: null,
      phone: null,
      locale: 'en',
      anonymisedAt: null,
    },
    guestNote: null,
    staffNote: null,
    createdAt: T('12:00'),
    lastChangeId: id(60 + n),
    lastChange: {
      id: id(60 + n),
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

function table(n: number, over: Partial<ReservationsFloorTable> = {}): ReservationsFloorTable {
  return {
    id: id(20 + n),
    locationId: id(99),
    name: `T${n}`,
    seats: 4,
    areaId: id(50),
    area: 'Dining room',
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
  };
}

const NOW = ms('18:00');

describe('lookOf', () => {
  it('gives every floor state its own look, running over before seated', () => {
    expect(lookOf(table(1))).toBe('free');
    expect(lookOf(table(1, { state: 'reserved_soon' }))).toBe('soon');
    expect(lookOf(table(1, { state: 'reserved' }))).toBe('due');
    expect(lookOf(table(1, { state: 'arriving' }))).toBe('arriving');
    expect(lookOf(table(1, { state: 'occupied' }))).toBe('seated');
    expect(lookOf(table(1, { state: 'occupied', overrun: true }))).toBe('overrun');
    expect(lookOf(undefined)).toBe('unavailable');
  });
});

describe('partyFit', () => {
  const fit = (
    selected: Reservation,
    tables: ReservationsFloorTable[],
    bookings: Reservation[] = [],
    live = true,
  ) => partyFit({ booking: selected, tables, bookings: [selected, ...bookings], now: NOW, live });
  const party = booking(1, { partySize: 4, startsAt: T('19:00'), endsAt: T('20:30') });

  it('needs enough seats and leaves out walk-in-only tables', () => {
    const r = fit(party, [
      table(1, { seats: 2 }),
      table(2, { seats: 4 }),
      table(3, { seats: 6 }),
      table(4, { seats: 4, walkInOnly: true }),
    ]);
    expect([...r.fits]).toEqual([id(22), id(23)]);
    expect([...r.best]).toEqual([id(22)]);
  });

  it('uses the covers range: min to max, max absent the seats; best is the least capacity', () => {
    const r = fit(party, [
      // Min 5: too few for it.
      table(1, { seats: 6, minParty: 5 }),
      // Max 3 on 4 seats: held back for small parties.
      table(2, { seats: 4, maxParty: 3 }),
      // Max 4 on 2 seats: squeezed in (allowed, with a warning in the designer).
      table(3, { seats: 2, maxParty: 4 }),
      table(4, { seats: 6, minParty: 4 }),
      table(5, { seats: 4 }),
    ]);
    expect([...r.fits]).toEqual([id(23), id(24), id(25)]);
    expect([...r.best]).toEqual([id(23), id(25)]);
  });

  it('is not a fit when another booking on the table overlaps the turn', () => {
    // 20:00 starts before 20:30, the party's planned end.
    const other = booking(2, { startsAt: T('20:00'), endsAt: T('21:30'), tableIds: [id(21)] });
    expect(fit(party, [table(1)], [other]).fits.has(id(21))).toBe(false);
    // The floor at 18:00 shows the table free: the whole turn counts, not the moment shown.
    expect(fit(party, [table(1, { state: 'free' })], [other]).fits.size).toBe(0);
  });

  it('fits when the other booking ends exactly at the start, or starts exactly at the planned end', () => {
    const before = booking(2, { startsAt: T('17:30'), endsAt: T('19:00'), tableIds: [id(21)] });
    const after = booking(3, { startsAt: T('20:30'), endsAt: T('22:00'), tableIds: [id(21)] });
    expect(fit(party, [table(1)], [before, after]).fits.has(id(21))).toBe(true);
  });

  it('ignores bookings that hold no table any more and the booking itself', () => {
    const cancelled = booking(2, { status: 'cancelled', tableIds: [id(21)] });
    const finished = booking(3, { status: 'finished', tableIds: [id(21)] });
    const own = { ...party, tableIds: [id(21)] };
    expect(fit(own, [table(1)], [cancelled, finished]).fits.has(id(21))).toBe(true);
  });

  it('keeps a seated party on its table past its end while live', () => {
    const seated = booking(2, {
      status: 'seated',
      startsAt: T('16:30'),
      endsAt: T('17:30'),
      tableIds: [id(21)],
    });
    const now19 = { ...party, startsAt: T('18:30') };
    // Live at 18:00 the party is still there: it holds the table until at least now, and 18:30 is later, so it fits.
    expect(fit(now19, [table(1)], [seated]).fits.has(id(21))).toBe(true);
    const sooner = { ...party, startsAt: T('17:45') };
    expect(fit(sooner, [table(1)], [seated]).fits.has(id(21))).toBe(false);
  });

  it('counts a till order until its expected end, or for good when none is known', () => {
    const till = (until: string | null) =>
      table(1, {
        state: 'occupied',
        current: {
          reservationId: null,
          partySize: 2,
          guestName: null,
          since: T('17:30'),
          until,
          servedBy: null,
        },
      });
    expect(fit(party, [till(T('19:00'))]).fits.has(id(21))).toBe(true);
    expect(fit(party, [till(T('19:15'))]).fits.has(id(21))).toBe(false);
    expect(fit(party, [till(null)]).fits.has(id(21))).toBe(false);
  });

  it('finds no best table when nothing fits', () => {
    const r = fit(booking(1, { partySize: 9 }), [table(1)]);
    expect(r.fits.size).toBe(0);
    expect(r.best.size).toBe(0);
  });
});

describe('sections and plan boxes', () => {
  const plan = (areaId: string, tableIds: (string | null)[]): LivePlan => ({
    areaId,
    areaName: areaId === id(50) ? 'Dining room' : 'Terrace',
    version: 1,
    layout: {
      room: { width: 1000, height: 600 },
      tables: tableIds.map((tableId, i) => ({
        key: `t-${i}`,
        x: i * 100,
        y: 0,
        width: 80,
        height: 80,
        tableId,
        create: null,
      })),
      pieces: [],
    },
  });

  it('gives each area a section, lists tables not on its plan and keeps a plan whose tables are all gone', () => {
    const tables = [table(1), table(2), table(3, { areaId: null, area: null })];
    const sections = hostSections(tables, [plan(id(50), [id(21)]), plan(id(51), [id(29)])]);
    expect(
      sections.map((s) => [s.key, s.name, s.plan?.areaId ?? null, s.listed.map((x) => x.name)]),
    ).toEqual([
      [id(50), 'Dining room', id(50), ['T2']],
      ['', null, null, ['T3']],
      [id(51), 'Terrace', id(51), []],
    ]);
  });

  it('draws a table in service here, marks one out of service unavailable and skips one that moved', () => {
    const byId = new Map([table(1), table(2, { areaId: id(51) })].map((x) => [x.id, x]));
    const [here, moved, gone, empty] = plan(id(50), [id(21), id(22), id(29), null]).layout.tables;
    expect(planBox(here!, id(50), byId)).toMatchObject({ name: 'T1' });
    expect(planBox(moved!, id(50), byId)).toBeNull();
    expect(planBox(gone!, id(50), byId)).toBe('unavailable');
    expect(planBox(empty!, id(50), byId)).toBeNull();
  });
});

describe('joinedWith', () => {
  it("names the other tables of the table's booking", () => {
    const joined = booking(1, { tableIds: [id(21), id(22)] });
    const current = {
      reservationId: id(1),
      partySize: 6,
      guestName: 'Guest 1',
      since: T('19:00'),
      until: T('20:30'),
      servedBy: null,
    };
    const tables = [table(1, { current }), table(2, { current }), table(3)];
    expect(joinedWith(tables[0]!, tables, [joined])).toEqual(['T2']);
    // Without the day's list (another day's booking): the tables the floor shows it on.
    expect(joinedWith(tables[1]!, tables, [])).toEqual(['T1']);
    expect(joinedWith(tables[2]!, tables, [joined])).toEqual([]);
  });
});

describe('time view', () => {
  it("steps through the rest of today's windows in the location's time zone", () => {
    const windows = [{ start: T('17:00'), end: T('20:00') }];
    const steps = laterSteps(windows, ms('18:10'), 30, 'Europe/Berlin');
    expect(steps.map((s) => s.label)).toEqual(['18:30', '19:00', '19:30']);
    expect(steps[0]!.at).toBe('2027-03-06T17:30:00.000Z');
    // The same instants read in New York's time, whatever the browser's zone is.
    expect(laterSteps(windows, ms('18:10'), 30, 'America/New_York').map((s) => s.label)).toEqual([
      '12:30',
      '13:00',
      '13:30',
    ]);
  });

  it('runs on past midnight in a window that crosses it', () => {
    const windows = [{ start: T('18:00'), end: T('02:00', '2027-03-07') }];
    const steps = laterSteps(windows, ms('23:10'), 30, 'Europe/Berlin');
    expect(steps.map((s) => s.label)).toEqual(['23:30', '00:00', '00:30', '01:00', '01:30']);
    expect(steps.at(-1)!.at).toBe(T('01:30', '2027-03-07'));
  });

  it('follows the slot interval and joins overlapping windows once', () => {
    const windows = [
      { start: T('12:00'), end: T('13:00') },
      { start: T('12:30'), end: T('13:30') },
    ];
    expect(laterSteps(windows, ms('11:00'), 15, 'Europe/Berlin').map((s) => s.label)).toEqual([
      '12:00',
      '12:15',
      '12:30',
      '12:45',
      '13:00',
      '13:15',
    ]);
  });

  it('reads ?at= as an instant and finds the closest step', () => {
    expect(momentFromAddress('2027-03-06T21:30:00+01:00')).toBe('2027-03-06T20:30:00.000Z');
    expect(momentFromAddress('2027-03-06')).toBeNull();
    expect(momentFromAddress('soon')).toBeNull();
    expect(momentFromAddress(null)).toBeNull();
    const steps = laterSteps(
      [{ start: T('18:00'), end: T('20:00') }],
      ms('17:00'),
      30,
      'Europe/Berlin',
    );
    expect(nearestStep(steps, T('18:40'))).toBe(1);
    expect(nearestStep([], T('18:40'))).toBe(-1);
  });
});
