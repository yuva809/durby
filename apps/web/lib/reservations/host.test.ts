import type { Reservation, ReservationsFloorTable } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import {
  actionsFor,
  bookingChanges,
  clockTime,
  dayCounts,
  freeSlots,
  instantAt,
  localDate,
  minutesSeated,
  seatUntil,
  stillOccupied,
  tillBadge,
  timeOptions,
  undoable,
  undoMinutesLeft,
  walkInFacts,
} from './host';

const BERLIN = 'Europe/Berlin';
const T = (hhmm: string, date = '2027-03-06') => `${date}T${hhmm}:00+01:00`;
const ms = (hhmm: string, date?: string) => Date.parse(T(hhmm, date));
const id = (n: number) => `0190a000-0000-7000-8000-0000000009${String(n).padStart(2, '0')}`;

function booking(over: Partial<Reservation> = {}): Reservation {
  return {
    id: id(1),
    number: 'RES-2027-000001',
    locationId: id(2),
    status: 'booked',
    source: 'staff',
    channel: null,
    partySize: 2,
    startsAt: new Date(T('19:00')).toISOString(),
    endsAt: new Date(T('20:30')).toISOString(),
    tableIds: [id(3)],
    guest: { id: id(4), name: 'Weber', email: null, phone: null, locale: 'en', anonymisedAt: null },
    guestNote: null,
    staffNote: null,
    createdAt: new Date(T('12:00')).toISOString(),
    lastChangeId: id(5),
    lastChange: {
      id: id(5),
      fromStatus: null,
      toStatus: 'booked',
      undoesId: null,
      actorKind: 'user',
      sourceOrderId: null,
      createdAt: new Date(T('12:00')).toISOString(),
    },
    tablesNotInService: [],
    ...over,
  };
}

const changed = (b: Reservation, over: Partial<Reservation['lastChange']>): Reservation => ({
  ...b,
  lastChange: { ...b.lastChange, ...over },
});

describe('actionsFor', () => {
  it('offers no-show only once the booking has started', () => {
    expect(actionsFor(booking(), ms('18:59'))).toEqual(['arrive', 'seat', 'cancel']);
    expect(actionsFor(booking(), ms('19:00'))).toEqual(['arrive', 'seat', 'no-show', 'cancel']);
    const arrived = booking({ status: 'arrived' });
    expect(actionsFor(arrived, ms('18:50'))).toEqual(['seat', 'cancel']);
    expect(actionsFor(arrived, ms('19:05'))).toEqual(['seat', 'no-show', 'cancel']);
  });

  it('offers Arrive and Seat only once a booked party is within the floor horizon', () => {
    const horizon = 60;
    expect(actionsFor(booking(), ms('17:59'), horizon)).toEqual(['cancel']);
    expect(actionsFor(booking(), ms('18:00'), horizon)).toEqual(['arrive', 'seat', 'cancel']);
    // Already here: Seat whenever.
    expect(actionsFor(booking({ status: 'arrived' }), ms('17:00'), horizon)).toEqual([
      'seat',
      'cancel',
    ]);
  });

  it('finishes seated parties, cancels pending ones, and offers nothing once done', () => {
    expect(actionsFor(booking({ status: 'seated' }), ms('19:30'))).toEqual(['finish']);
    expect(actionsFor(booking({ status: 'pending' }), ms('19:30'))).toEqual(['cancel']);
    for (const status of ['finished', 'cancelled', 'no_show', 'requested'] as const) {
      expect(actionsFor(booking({ status }), ms('19:30'))).toEqual([]);
    }
  });
});

describe('undo', () => {
  const seated = changed(booking({ status: 'seated' }), {
    fromStatus: 'booked',
    toStatus: 'seated',
    createdAt: new Date(T('19:00')).toISOString(),
  });

  it('is offered for 5 minutes after a change that is neither the creation nor an undo', () => {
    expect(undoable(seated, ms('19:04') + 59_000)).toBe(true);
    expect(undoable(seated, ms('19:05') + 1_000)).toBe(false);
    expect(undoable(booking(), ms('12:01'))).toBe(false); // the creation
    expect(undoable(changed(seated, { undoesId: id(9) }), ms('19:01'))).toBe(false);
  });

  it('counts the minutes left, at least one', () => {
    expect(undoMinutesLeft(seated, ms('19:00') + 10_000)).toBe(5);
    expect(undoMinutesLeft(seated, ms('19:04') + 50_000)).toBe(1);
    // A browser clock behind the database's: never more than the window.
    expect(undoMinutesLeft(seated, ms('18:59') + 30_000)).toBe(5);
  });
});

describe('tillBadge', () => {
  it('marks bookings the till seated or finished, while they stay so', () => {
    const order = id(8);
    const auto = changed(booking({ status: 'seated' }), {
      actorKind: 'system',
      sourceOrderId: order,
      toStatus: 'seated',
    });
    expect(tillBadge(auto)).toBe('autoSeated');
    expect(
      tillBadge(
        changed(booking({ status: 'finished' }), {
          actorKind: 'system',
          sourceOrderId: order,
          toStatus: 'finished',
        }),
      ),
    ).toBe('finishedAtTill');
    expect(tillBadge(changed(booking({ status: 'seated' }), { toStatus: 'seated' }))).toBeNull();
    expect(tillBadge(changed(auto, { sourceOrderId: null }))).toBeNull();
  });
});

describe('dayCounts', () => {
  it('counts covers of blocking bookings, booked and seated', () => {
    const list = [
      booking({ partySize: 2 }),
      booking({ status: 'pending', partySize: 3 }),
      booking({ status: 'arrived', partySize: 4 }),
      booking({ status: 'seated', partySize: 5 }),
      booking({ status: 'cancelled', partySize: 6 }),
      booking({ status: 'finished', partySize: 7 }),
    ];
    expect(dayCounts(list)).toEqual({ covers: 14, booked: 2, seated: 1 });
  });
});

const floorTable = (n: number, next: ReservationsFloorTable['next']): ReservationsFloorTable => ({
  id: id(20 + n),
  locationId: id(2),
  name: `T${n}`,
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
  next,
  occupied: false,
  occupiedSince: null,
  covers: null,
});
const next = (hhmm: string, still = false) => ({
  reservationId: id(30),
  startsAt: new Date(T(hhmm)).toISOString(),
  partySize: 2,
  guestName: 'Next',
  tableStillOccupied: still,
});

describe('floor helpers', () => {
  it('lists the bookings due on a table that is still occupied', () => {
    expect([...stillOccupied([floorTable(1, next('19:00', true)), floorTable(2, null)])]).toEqual([
      id(30),
    ]);
  });

  it('seats a walk-in until the earliest next booking of its tables, if 15 min or more away', () => {
    const tables = [
      floorTable(1, next('20:00')),
      floorTable(2, next('19:30')),
      floorTable(3, null),
    ];
    const now = ms('19:00');
    expect(seatUntil([id(21), id(22)], tables, now)).toBe(new Date(T('19:30')).toISOString());
    expect(seatUntil([id(23)], tables, now)).toBeNull();
    expect(seatUntil([id(22)], tables, ms('19:16'))).toBeNull(); // 14 minutes left
  });
});

describe('time at the location', () => {
  it('formats and builds local times in the location zone', () => {
    expect(clockTime(T('19:05'), BERLIN)).toBe('19:05');
    expect(clockTime('2027-03-06T18:05:00Z', 'Europe/London')).toBe('18:05');
    expect(localDate(ms('00:30', '2027-03-07'), BERLIN)).toBe('2027-03-07');
    expect(instantAt('2027-03-06', '19:30', BERLIN)).toBe(new Date(T('19:30')).toISOString());
    // Spring forward: 02:30 doesn't exist in Berlin on 2027-03-28.
    expect(instantAt('2027-03-28', '02:30', BERLIN)).toBeNull();
  });

  it('offers every 15 minutes through the service windows, in order', () => {
    const windows = [
      { start: new Date(T('18:00')).toISOString(), end: new Date(T('18:45')).toISOString() },
      { start: new Date(T('12:00')).toISOString(), end: new Date(T('12:30')).toISOString() },
    ];
    expect(timeOptions(windows, BERLIN).map((o) => o.label)).toEqual([
      '12:00',
      '12:15',
      '18:00',
      '18:15',
      '18:30',
    ]);
    expect(timeOptions([], BERLIN)).toEqual([]);
  });
});

describe('freeSlots', () => {
  it('keeps bookable slots with the tables the engine would give', () => {
    const start = (hhmm: string) => new Date(T(hhmm)).toISOString();
    expect(
      freeSlots([
        { start: start('18:00'), end: start('19:30'), status: 'full', reason: 'no_table' },
        {
          start: start('18:15'),
          end: start('19:45'),
          status: 'available',
          allocation: { kind: 'table', tableId: id(3) },
        },
        {
          start: start('18:30'),
          end: start('20:00'),
          status: 'available',
          allocation: { kind: 'combination', combinationId: id(9), tableIds: [id(6), id(7)] },
        },
      ]),
    ).toEqual([
      { start: start('18:15'), tableIds: [id(3)] },
      { start: start('18:30'), tableIds: [id(6), id(7)] },
    ]);
  });
});

describe('bookingChanges', () => {
  const b = booking({
    guest: {
      id: id(4),
      name: 'Weber',
      email: 'w@example.test',
      phone: '+49301234567',
      locale: 'en',
      anonymisedAt: null,
    },
    guestNote: 'Window',
  });
  const same = {
    startsAt: T('19:00'),
    partySize: 2,
    tableIds: [id(3)],
    name: 'Weber',
    phone: '+49301234567',
    email: 'W@example.test',
    guestNote: 'Window',
    staffNote: '',
  };

  it('sends nothing when nothing changed', () => {
    expect(bookingChanges(b, same)).toBeNull();
  });

  it('sends only what changed; a cleared note is null, a cleared guest field is not sent', () => {
    expect(
      bookingChanges(b, {
        ...same,
        startsAt: T('19:30'),
        partySize: 4,
        tableIds: [id(7), id(6)],
        name: 'Weber-Klein',
        phone: '',
        guestNote: '',
        staffNote: 'VIP',
      }),
    ).toEqual({
      startsAt: T('19:30'),
      partySize: 4,
      tableIds: [id(6), id(7)],
      guest: { name: 'Weber-Klein' },
      guestNote: null,
      staffNote: 'VIP',
    });
  });
});

describe('a walk-in on the till (minutesSeated, walkInFacts)', () => {
  const t = (key: string, params?: Record<string, string>): string =>
    `${key}${params ? ` ${JSON.stringify(params)}` : ''}`;
  const since = '2027-03-06T17:20:00.000Z'; // 18:20 in Berlin
  const now = Date.parse('2027-03-06T18:01:30.000Z'); // 41 min 30 s later
  const walkIn = (
    over: Partial<NonNullable<ReservationsFloorTable['current']>> = {},
    overrun = false,
  ) => ({
    overrun,
    current: {
      reservationId: null,
      partySize: null,
      guestName: null,
      since,
      until: '2027-03-06T19:20:00.000Z',
      servedBy: null,
      ...over,
    },
  });

  it('counts whole minutes, never below zero', () => {
    expect(minutesSeated(since, now)).toBe(41);
    expect(minutesSeated(since, Date.parse(since) - 60_000)).toBe(0);
  });

  it('says since when, how long and when its turn ends, in the location time zone', () => {
    expect(walkInFacts(walkIn(), now, 'Europe/Berlin', t)).toEqual({
      since: 'reservations.host.walkInSince {"time":"18:20"}',
      minutes: 'reservations.host.minutesSeated {"minutes":"41"}',
      turn: 'reservations.host.turnUntil {"time":"20:20"}',
    });
  });

  it('says running over past its turn, and nothing for a booking', () => {
    expect(walkInFacts(walkIn({}, true), now, 'Europe/Berlin', t)?.turn).toBe(
      'reservations.host.state.overrun',
    );
    expect(
      walkInFacts(
        walkIn({ reservationId: '0190a000-0000-7000-8000-000000000001' }),
        now,
        'Europe/Berlin',
        t,
      ),
    ).toBeNull();
    expect(walkInFacts({ overrun: false, current: null }, now, 'Europe/Berlin', t)).toBeNull();
  });
});
