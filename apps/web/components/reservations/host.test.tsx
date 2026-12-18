// @vitest-environment jsdom
import type { ReservationsFloorResponse } from '@durby/shared';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import {
  T,
  NOW,
  id,
  MAIN,
  signedInAs,
  booking,
  WEBER,
  KLEIN,
  SCHMIDT,
  ALI,
  DAY,
  FLOOR,
  api,
  BASE,
  refused,
  rowOf,
  tileOf,
} from '../../test/host-fixtures';
import { HOST_REFRESH_MS, HostPage } from './host-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

// jsdom has no ResizeObserver (Radix Checkbox) nor pointer capture (Radix DropdownMenu).
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Object.assign(Element.prototype, {
  hasPointerCapture: () => false,
  scrollIntoView: () => undefined,
});

beforeEach(() => {
  resetMocks();
  vi.useFakeTimers({ now: new Date(NOW), toFake: ['Date'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('/host access', () => {
  it('needs reservations.bookings.read', () => {
    signedInAs('cashier');
    render(<HostPage />);
    expect(screen.getByTestId('no-access')).toBeTruthy();
  });

  it('shows a waiter the day without write buttons only when they lack the manage key', async () => {
    mockState.session = sessionFixture({
      activePermissions: ['reservations.bookings.read'],
      activeFeatures: ['reservations'],
    });
    api(BASE);
    render(<HostPage />);
    await rowOf('Weber');
    expect(screen.queryByTestId('host-new-booking')).toBeNull();
    expect(screen.queryByTestId('row-arrive')).toBeNull();
  });
});

describe('today (live)', () => {
  beforeEach(() => signedInAs('host'));

  it('loads the floor now and the day of its date, with counts, rows and table states', async () => {
    const { reads } = api(BASE);
    render(<HostPage />);
    const weber = await rowOf('Weber');
    expect(reads).toContain(`/api/v1/reservations/floor?locationId=${MAIN.id}`);
    expect(reads).toContain(`/api/v1/reservations?locationId=${MAIN.id}&date=2027-03-06`);
    // Covers of blocking bookings (2 + 2 + 2 + 2), booked (3), seated (1).
    expect(screen.getByTestId('host-counts').textContent).toBe('Covers 8 · Booked 3 · Seated 1');
    expect(within(weber).getByText('19:30')).toBeTruthy();
    expect(within(weber).getByText('T2')).toBeTruthy();
    expect(within(weber).getByTestId('row-status').textContent).toBe('Booked');
    // Not started yet: no no-show.
    expect(within(weber).queryByTestId('row-no-show')).toBeNull();
    expect(within(await rowOf('Schmidt')).getByTestId('row-no-show')).toBeTruthy();
    expect(screen.getAllByTestId('host-table').map((x) => x.dataset.state)).toEqual([
      'occupied',
      'reserved_soon',
      'occupied',
      'occupied',
      'free',
    ]);
    // A walk-in on the till: since when, minutes seated and its turn; no waiter on the tile, no amounts.
    expect(within(tileOf('T1')).getByTestId('tile-current').textContent).toBe(
      'Walk-in · since 18:203 p.40 minExpected until 20:20',
    );
    // Past its turn: the Overrun badge says it once.
    expect(within(tileOf('T4')).queryByTestId('tile-turn')).toBeNull();
    expect(within(tileOf('T4')).getByTestId('tile-overrun')).toBeTruthy();
    expect(within(tileOf('T4')).getByTestId('tile-minutes').textContent).toBe('120 min');
    expect(tileOf('T1').textContent).not.toContain('Anna');
    expect(within(tileOf('T2')).getByTestId('tile-next').textContent).toBe(
      'Next 19:30 · Weber · 2 p.',
    );
    expect(within(tileOf('T4')).getByTestId('tile-overrun')).toBeTruthy();
    expect(within(tileOf('W5')).getByText('Walk-ins only')).toBeTruthy();
    expect(screen.queryByTestId('host-plan-note')).toBeNull();
  });

  it('lists requests and bookings to confirm, accepts, and lets the host choose tables when needed', async () => {
    const REQUEST = booking(7, 'Grosse', {
      status: 'requested',
      source: 'online',
      partySize: 8,
      tableIds: [],
      createdAt: T('18:20'),
    });
    const PENDING = booking(8, 'Klar', {
      status: 'pending',
      source: 'online',
      createdAt: T('18:50'),
    });
    let accepts = 0;
    const { writes } = api({
      ...BASE,
      'GET /api/v1/reservations': () => Response.json({ data: [...DAY, REQUEST, PENDING] }),
      [`POST /api/v1/reservations/${REQUEST.id}/accept`]: () =>
        ++accepts === 1
          ? refused('reservations.table_unavailable')
          : Response.json({ ...REQUEST, status: 'booked', tableIds: [id(11)] }),
      [`POST /api/v1/reservations/${PENDING.id}/confirm`]: () =>
        Response.json({ ...PENDING, status: 'booked' }),
    });
    render(<HostPage />);
    const panel = await screen.findByTestId('requests-panel');
    const rows = within(panel).getAllByTestId('request-row');
    // Oldest first, with its age.
    expect(rows.map((r) => r.dataset.guest)).toEqual(['Grosse', 'Klar']);
    expect(within(rows[0]!).getByTestId('request-age').textContent).toBe('40 min ago');
    expect(screen.getByTestId('host-counts').textContent).toContain('Requests 2');
    expect(within(await rowOf('Grosse')).getByText('No table yet')).toBeTruthy();

    await userEvent.click(within(rows[1]!).getByTestId('request-answer'));
    await waitFor(() =>
      expect(writes.map((w) => w.path)).toContain(`/api/v1/reservations/${PENDING.id}/confirm`),
    );
    // The engine's tables are gone: choose others.
    await userEvent.click(within(rows[0]!).getByTestId('request-answer'));
    const dialog = await screen.findByTestId('tables-dialog');
    await userEvent.click(within(dialog).getByLabelText('T1 (4 seats)'));
    await userEvent.click(within(dialog).getByTestId('tables-dialog-submit'));
    await waitFor(() =>
      expect(writes.at(-1)).toMatchObject({
        path: `/api/v1/reservations/${REQUEST.id}/accept`,
        body: { tableIds: [id(11)] },
      }),
    );
  });

  it('marks bookings made online', async () => {
    api({
      ...BASE,
      'GET /api/v1/reservations': () =>
        Response.json({ data: [{ ...WEBER, source: 'online' }, SCHMIDT] }),
    });
    render(<HostPage />);
    expect(within(await rowOf('Weber')).getByTestId('row-online').textContent).toBe('Online');
    expect(within(await rowOf('Schmidt')).queryByTestId('row-online')).toBeNull();
  });

  it('marks the auto-seated booking and undoes it while the window lasts', async () => {
    const { writes } = api({
      ...BASE,
      [`POST /api/v1/reservations/${KLEIN.id}/undo`]: () =>
        Response.json({
          ...KLEIN,
          status: 'booked',
          lastChange: {
            ...KLEIN.lastChange,
            id: id(83),
            fromStatus: 'seated',
            toStatus: 'booked',
            undoesId: id(82),
          },
        }),
    });
    render(<HostPage />);
    const klein = await rowOf('Klein');
    expect(within(klein).getByTestId('till-badge').textContent).toBe('Auto-seated from till');
    // Changed at 18:58: 3 minutes left at 19:00.
    const undo = within(klein).getByTestId('row-undo');
    expect(undo.textContent).toBe('Undo (3 min)');
    // A user's change gets no badge and no row undo.
    expect(within(await rowOf('Weber')).queryByTestId('till-badge')).toBeNull();
    await userEvent.click(undo);
    await waitFor(() =>
      expect(writes).toEqual([
        expect.objectContaining({
          path: `/api/v1/reservations/${KLEIN.id}/undo`,
          body: { changeId: id(82) },
        }),
      ]),
    );
  });

  it('flags a booking whose table was archived and moves it with Change tables', async () => {
    const { writes } = api({
      ...BASE,
      [`PATCH /api/v1/reservations/${ALI.id}`]: (_, body) =>
        Response.json({ ...ALI, ...(body as object), tablesNotInService: [] }),
    });
    render(<HostPage />);
    const ali = await rowOf('Ali');
    expect(within(ali).getByTestId('row-flag').textContent).toBe(
      'Table not in service, move booking',
    );
    expect(within(ali).getByText('Table not in service')).toBeTruthy(); // its table's name is gone
    await userEvent.click(within(ali).getByTestId('row-change-tables'));
    const dialog = await screen.findByTestId('tables-dialog');
    // Walk-in-only tables aren't offered for a booking.
    expect(within(dialog).queryByText('W5 (4 seats)')).toBeNull();
    await userEvent.click(within(dialog).getByText('T2 (4 seats)'));
    await userEvent.click(within(dialog).getByTestId('tables-dialog-submit'));
    await waitFor(() =>
      expect(writes).toEqual([
        expect.objectContaining({
          method: 'PATCH',
          path: `/api/v1/reservations/${ALI.id}`,
          body: { tableIds: [id(12)] },
        }),
      ]),
    );
  });

  it('flags the booking due on a table that is still occupied', async () => {
    api(BASE);
    render(<HostPage />);
    const schmidt = await rowOf('Schmidt');
    expect(within(schmidt).getByTestId('row-flag').textContent).toBe('Table still occupied');
    expect(within(schmidt).getByTestId('row-change-tables')).toBeTruthy();
    expect(within(tileOf('T4')).getByText('Table still occupied')).toBeTruthy();
  });

  it('seats at other tables when its own table was archived since (409)', async () => {
    const { writes } = api({
      ...BASE,
      [`POST /api/v1/reservations/${WEBER.id}/seat`]: (_, body) =>
        (body as { tableIds?: string[] }).tableIds
          ? Response.json({ ...WEBER, status: 'seated', tableIds: [id(15)] })
          : refused('reservations.table_not_in_service'),
    });
    render(<HostPage />);
    await userEvent.click(within(await rowOf('Weber')).getByTestId('row-seat'));
    const dialog = await screen.findByTestId('tables-dialog');
    expect(within(dialog).getByRole('heading').textContent).toBe('Seat Weber at');
    await userEvent.click(within(dialog).getByText('T3 (4 seats)'));
    await userEvent.click(within(dialog).getByTestId('tables-dialog-submit'));
    await waitFor(() => expect(writes.at(-1)?.body).toEqual({ tableIds: [id(12), id(13)] }));
  });

  it('arrives a guest, shows the undo bar and undoes from it', async () => {
    const arrived = {
      ...WEBER,
      status: 'arrived' as const,
      lastChangeId: id(84),
      lastChange: {
        ...WEBER.lastChange,
        id: id(84),
        fromStatus: 'booked' as const,
        toStatus: 'arrived' as const,
        createdAt: NOW,
      },
    };
    const { writes, reads } = api({
      ...BASE,
      [`POST /api/v1/reservations/${WEBER.id}/arrive`]: () => Response.json(arrived),
      [`POST /api/v1/reservations/${WEBER.id}/undo`]: () =>
        Response.json({
          ...WEBER,
          lastChange: { ...arrived.lastChange, id: id(85), undoesId: id(84) },
        }),
    });
    render(<HostPage />);
    const weber = await rowOf('Weber');
    const before = reads.length;
    await userEvent.click(within(weber).getByTestId('row-arrive'));
    const bar = await screen.findByTestId('undo-bar');
    expect(bar.textContent).toContain('Weber: Arrived');
    await waitFor(() => expect(reads.length).toBeGreaterThan(before)); // reloaded after the action
    await userEvent.click(within(bar).getByTestId('undo-bar-undo'));
    await waitFor(() =>
      expect(writes.at(-1)).toMatchObject({
        path: `/api/v1/reservations/${WEBER.id}/undo`,
        body: { changeId: id(84) },
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('undo-bar')).toBeNull());
  });

  it('cancels only after confirming', async () => {
    const { writes } = api({
      ...BASE,
      [`POST /api/v1/reservations/${WEBER.id}/cancel`]: () =>
        Response.json({ ...WEBER, status: 'cancelled' }),
    });
    render(<HostPage />);
    await userEvent.click(within(await rowOf('Weber')).getByTestId('row-cancel'));
    expect(writes).toEqual([]);
    expect(await screen.findByText('Cancel the booking of Weber?')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel booking' }));
    await waitFor(() =>
      expect(writes.map((w) => w.path)).toEqual([`/api/v1/reservations/${WEBER.id}/cancel`]),
    );
  });

  it('books by phone; pacing refused → Book anyway sends force', async () => {
    let calls = 0;
    const { writes } = api({
      ...BASE,
      'POST /api/v1/reservations': () =>
        ++calls === 1
          ? refused('reservations.pacing_exceeded')
          : Response.json({ ...WEBER, id: id(49) }, { status: 201 }),
    });
    render(<HostPage />);
    await userEvent.click(await screen.findByTestId('host-new-booking'));
    const dialog = await screen.findByTestId('booking-dialog');
    // Today: the next quarter hour.
    expect(within(dialog).getByLabelText<HTMLInputElement>('Time').value).toBe('19:00');
    await userEvent.clear(within(dialog).getByLabelText('Time'));
    await userEvent.type(within(dialog).getByLabelText('Time'), '20:15');
    await userEvent.clear(within(dialog).getByLabelText('Party size'));
    await userEvent.type(within(dialog).getByLabelText('Party size'), '4');
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Müller');
    await userEvent.type(within(dialog).getByLabelText('Phone'), '030 1234567');
    await userEvent.type(within(dialog).getByLabelText("Guest's note"), 'Window seat');
    await userEvent.click(within(dialog).getByTestId('booking-dialog-submit'));
    expect((await within(dialog).findByRole('alert')).textContent).toBeTruthy();
    await within(dialog).findByTestId('booking-force');
    expect(writes[0]).toMatchObject({
      path: '/api/v1/reservations',
      body: {
        locationId: MAIN.id,
        startsAt: T('20:15'),
        partySize: 4,
        guest: { name: 'Müller', phone: '030 1234567' },
        guestNote: 'Window seat',
      },
    });
    expect(writes[0]!.body).not.toHaveProperty('tableIds');
    expect(writes[0]!.body).not.toHaveProperty('force');
    await userEvent.click(within(dialog).getByTestId('booking-force'));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toMatchObject({ force: true, startsAt: T('20:15') });
    // Another request: another Idempotency-Key.
    expect(writes[1]!.key).not.toBe(writes[0]!.key);
    await waitFor(() => expect(screen.queryByTestId('booking-dialog')).toBeNull());
  });

  it('shows other refusals without Book anyway', async () => {
    api({ ...BASE, 'POST /api/v1/reservations': () => refused('reservations.table_unavailable') });
    render(<HostPage />);
    await userEvent.click(await screen.findByTestId('host-new-booking'));
    const dialog = await screen.findByTestId('booking-dialog');
    await userEvent.click(within(dialog).getByTestId('booking-dialog-submit'));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).queryByTestId('booking-force')).toBeNull();
  });

  it('seats a walk-in from a free table; a collision offers Seat until the next booking', async () => {
    let calls = 0;
    const { writes } = api({
      ...BASE,
      'POST /api/v1/reservations/walk-ins': () =>
        ++calls === 1
          ? refused('reservations.table_unavailable')
          : Response.json({ ...WEBER, source: 'walk_in', status: 'seated' }, { status: 201 }),
    });
    render(<HostPage />);
    await rowOf('Weber');
    await userEvent.click(within(tileOf('T2')).getByRole('button'));
    await userEvent.click(await screen.findByTestId('tile-walk-in'));
    const dialog = await screen.findByTestId('walk-in-dialog');
    await userEvent.click(within(dialog).getByTestId('walk-in-dialog-submit'));
    expect(writes[0]?.body).toEqual({ locationId: MAIN.id, partySize: 2, tableIds: [id(12)] });
    const until = await within(dialog).findByTestId('walk-in-until');
    expect(until.textContent).toBe('Seat until 19:30');
    await userEvent.click(until);
    await waitFor(() => expect(writes[1]?.body).toMatchObject({ endsAt: T('19:30') }));
  });

  it('hides every Walk-in button from a role the location set up without it', async () => {
    api({
      ...BASE,
      'GET /api/v1/reservations/floor': () => Response.json({ ...FLOOR, walkInAllowed: false }),
    });
    render(<HostPage />);
    await rowOf('Weber');
    expect(screen.queryByTestId('host-new-walk-in')).toBeNull();
    expect(screen.getByTestId('host-new-booking')).toBeTruthy();
    // T2's menu still seats its next booking, but offers no walk-in.
    await userEvent.click(within(tileOf('T2')).getByRole('button'));
    expect(await screen.findByTestId('tile-seat-next')).toBeTruthy();
    expect(screen.queryByTestId('tile-walk-in')).toBeNull();
  });

  it('marks a table that waits for Cleaned after the last guests', async () => {
    api({
      ...BASE,
      'GET /api/v1/reservations/floor': () =>
        Response.json({
          ...FLOOR,
          data: FLOOR.data.map((x) => (x.name === 'T2' ? { ...x, needsCleaning: true } : x)),
        }),
    });
    render(<HostPage />);
    await rowOf('Weber');
    expect(within(tileOf('T2')).getByTestId('host-needs-cleaning').textContent).toBe(
      'Needs cleaning',
    );
    expect(within(tileOf('T4')).queryByTestId('host-needs-cleaning')).toBeNull();
  });

  it('seats the next booking from its table', async () => {
    const { writes } = api({
      ...BASE,
      [`POST /api/v1/reservations/${WEBER.id}/seat`]: () =>
        Response.json({ ...WEBER, status: 'seated' }),
    });
    render(<HostPage />);
    await rowOf('Weber');
    await userEvent.click(within(tileOf('T2')).getByRole('button'));
    await userEvent.click(await screen.findByTestId('tile-seat-next'));
    await waitFor(() =>
      expect(writes.map((w) => w.path)).toEqual([`/api/v1/reservations/${WEBER.id}/seat`]),
    );
  });

  it('refreshes every 30 s while visible', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: new Date(NOW), shouldAdvanceTime: true });
    const { reads } = api(BASE);
    render(<HostPage />);
    await rowOf('Weber');
    const floors = () => reads.filter((r) => r.includes('/floor')).length;
    const before = floors();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOST_REFRESH_MS);
    });
    await waitFor(() => expect(floors()).toBe(before + 1));
  });

  it("reloads on the reservations stream's hints, without waiting for the 30 s poll", async () => {
    let push: (text: string) => void = () => undefined;
    const stream = () => {
      const body = new ReadableStream<Uint8Array>({
        start: (c) => {
          push = (text) => c.enqueue(new TextEncoder().encode(text));
        },
      });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    };
    const { reads } = api({ ...BASE, 'GET /api/v1/reservations/stream': stream });
    render(<HostPage />);
    await rowOf('Weber');
    expect(reads).toContain(`/api/v1/reservations/stream?locationId=${MAIN.id}`);
    const floors = () => reads.filter((r) => r.includes('/floor')).length;
    await waitFor(() => expect(floors()).toBeGreaterThan(0));
    push('event: ready\ndata: {"heartbeatMs":15000,"expiresAt":"2027-03-06T18:10:00.000Z"}\n\n');
    // `ready` reloads once (changes while connecting), then each hint does.
    await waitFor(() => expect(floors()).toBe(2));
    push(`event: changed\ndata: {"topic":"reservations","ids":["${WEBER.id}"]}\n\n`);
    await waitFor(() => expect(floors()).toBe(3));
  });
});

describe('another day (plan)', () => {
  beforeEach(() => signedInAs('host'));

  const SUNDAY: ReservationsFloorResponse = {
    ...FLOOR,
    data: FLOOR.data.map((x) => ({
      ...x,
      state: 'free',
      current: null,
      next: null,
      overrun: false,
      occupied: false,
    })),
    at: T('11:00', '2027-03-07'),
    date: '2027-03-07',
    live: false,
    serviceWindows: [{ start: T('11:00', '2027-03-07'), end: T('12:00', '2027-03-07') }],
  };

  it('shows bookings only, from the first service window, with a time selector and no floor actions', async () => {
    const { reads } = api({
      ...BASE,
      'GET /api/v1/reservations/floor': (q) =>
        Response.json(
          q.has('date') || q.has('at') ? { ...SUNDAY, at: q.get('at') ?? SUNDAY.at } : FLOOR,
        ),
      'GET /api/v1/reservations': (q) =>
        Response.json({
          data:
            q.get('date') === '2027-03-07'
              ? [booking(5, 'Sunday', { startsAt: T('11:30', '2027-03-07') })]
              : DAY,
        }),
    });
    render(<HostPage />);
    await rowOf('Weber');
    await userEvent.click(screen.getByRole('button', { name: 'Next day' }));
    const sunday = await rowOf('Sunday');
    expect(reads).toContain(`/api/v1/reservations/floor?locationId=${MAIN.id}&date=2027-03-07`);
    expect(reads).toContain(`/api/v1/reservations?locationId=${MAIN.id}&date=2027-03-07`);
    expect(screen.getByTestId('host-plan-note')).toBeTruthy();
    expect(screen.getByText('Floor at 11:00')).toBeTruthy();
    const time = screen.getByTestId<HTMLSelectElement>('host-time');
    expect([...time.options].map((o) => o.text)).toEqual(['11:00', '11:15', '11:30', '11:45']);
    // A plan: no walk-ins, no seating, no arrival; cancelling stays possible.
    expect(screen.queryByTestId('host-new-walk-in')).toBeNull();
    expect(screen.getByTestId('host-new-booking')).toBeTruthy();
    expect(within(sunday).queryByTestId('row-arrive')).toBeNull();
    expect(within(sunday).queryByTestId('row-seat')).toBeNull();
    expect(within(sunday).getByTestId('row-cancel')).toBeTruthy();
    expect(within(tileOf('T2')).queryByRole('button')).toBeNull();

    await userEvent.selectOptions(time, T('11:30', '2027-03-07'));
    await waitFor(() =>
      expect(reads).toContain(
        `/api/v1/reservations/floor?${new URLSearchParams({ locationId: MAIN.id, at: T('11:30', '2027-03-07') })}`,
      ),
    );
    // A booking made from the plan starts at the chosen day and time.
    await userEvent.click(screen.getByTestId('host-new-booking'));
    const dialog = await screen.findByTestId('booking-dialog');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Date').value).toBe('2027-03-07');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Time').value).toBe('11:30');

    // Back to today: live again.
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Today' }));
    await rowOf('Weber');
    expect(screen.queryByTestId('host-plan-note')).toBeNull();
  });
});
