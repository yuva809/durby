// @vitest-environment jsdom
import type { LivePlan, ReservationsFloorResponse } from '@durby/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Answer,
  api,
  BASE,
  DAY,
  FLOOR,
  id,
  KLEIN,
  NOW,
  rowOf,
  signedInAs,
  T,
  table,
  WEBER,
} from '../../test/host-fixtures';
import { mockState, resetMocks } from '../../test/mocks';
import { HostPage } from './host-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

Object.assign(Element.prototype, {
  hasPointerCapture: () => false,
  scrollIntoView: () => undefined,
});

/**
 * The host map (docs/modules/reservations.md → Host map): the published plan with each table in its booking state, the
 * table panel, the time view, the party fit and the Plan / List switch.
 */

const ROOM = id(95);
const TERRACE = id(96);
const GONE = id(19); // a table taken out of service: on the plan, not on the floor

const inRoom = { areaId: ROOM, area: 'Dining room' };
const MAP_FLOOR: ReservationsFloorResponse = {
  ...FLOOR,
  data: [
    ...FLOOR.data.map((x) => ({ ...x, ...inRoom })),
    table(6, 'P6', { areaId: TERRACE, area: 'Terrace' }),
  ],
};

const box = (n: number, tableId: string) => ({
  key: `t-${n}`,
  x: 40 + n * 180,
  y: 100,
  width: 80,
  height: 80,
  tableId,
  create: null,
});
const PLAN: LivePlan = {
  areaId: ROOM,
  areaName: 'Dining room',
  version: 3,
  layout: {
    room: { width: 1000, height: 600 },
    tables: [
      box(0, id(11)),
      box(1, id(12)),
      box(2, id(13)),
      box(3, id(14)),
      box(4, id(15)),
      { ...box(0, GONE), key: 't-gone', y: 400 },
    ],
    pieces: [],
  },
};

const MAP: Record<string, Answer> = {
  ...BASE,
  'GET /api/v1/reservations/floor': (q) =>
    Response.json(q.get('at') ? { ...MAP_FLOOR, at: q.get('at') } : MAP_FLOOR),
  'GET /api/v1/reservations/floor/plans': () => Response.json({ data: [PLAN] }),
};

let size = { width: 1200, height: 1000 };
const observers: (() => void)[] = [];

beforeEach(() => {
  resetMocks();
  mockState.pathname = '/host';
  vi.useFakeTimers({ now: new Date(NOW), toFake: ['Date'] });
  size = { width: 1200, height: 1000 };
  observers.length = 0;
  Object.defineProperty(window, 'innerHeight', { value: size.height, configurable: true });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ left: 0, top: 0, x: 0, y: 0, width: size.width, height: 300 }) as DOMRect,
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly notify: () => void) {}
      observe() {
        observers.push(this.notify);
      }
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mapTable = (name: string) =>
  screen.getAllByTestId('host-map-table').find((x) => x.dataset.name === name)!;
const panel = () => screen.getByTestId('host-panel');

async function openMap(answers: Record<string, Answer> = MAP) {
  signedInAs('host');
  const calls = api(answers);
  render(<HostPage />);
  await screen.findByTestId('host-plan');
  await rowOf('Weber');
  return calls;
}

describe('the host map', () => {
  it('reads a version 2 plan with rotation (C0: drawn as before until C draws it)', async () => {
    const v2 = { ...PLAN, layout: { ...PLAN.layout, schemaVersion: 2 as const } };
    v2.layout.tables = v2.layout.tables.map((t, i) => (i === 0 ? { ...t, rotation: 45 } : t));
    await openMap({
      ...MAP,
      'GET /api/v1/reservations/floor/plans': () => Response.json({ data: [v2] }),
    });
    expect(screen.getAllByTestId('host-map-table').length).toBeGreaterThan(0);
  });

  it('draws each table in its booking state with an icon, a legend, and the tables off the plan', async () => {
    await openMap();
    const looks = Object.fromEntries(
      screen
        .getAllByTestId('host-map-table')
        .map((x): [string, string] => [x.dataset.name ?? 'unavailable', x.dataset.look ?? '']),
    );
    expect(looks).toEqual({
      T1: 'seated',
      T2: 'soon',
      T3: 'seated',
      T4: 'overrun',
      W5: 'free',
      unavailable: 'unavailable',
      P6: 'free',
    });
    // Seated: as many chairs taken as the party (T1: 3 of its 4), in the state's colour; T2 is not seated yet.
    const filled = (name: string) =>
      [...within(mapTable(name)).getByTestId('table-chairs').querySelectorAll('rect')].filter(
        (c) => c.getAttribute('data-filled') === 'true',
      ).length;
    expect(filled('T1')).toBe(3);
    expect(filled('T2')).toBe(0);
    // Colour is never the only signal: every table carries its state's icon, the label says it in words.
    for (const name of ['T1', 'T2', 'T3', 'T4', 'W5']) {
      expect(mapTable(name).querySelector('svg')).toBeTruthy();
    }
    expect(mapTable('T4').getAttribute('aria-label')).toContain('Running over');
    // A till order: occupied, never amounts or items.
    const till = mapTable('T1').getAttribute('aria-label')!;
    expect(till).toBe('T1: Occupied, Walk-in · since 18:20, 40 min, Expected until 20:20, 3 p.');
    expect(till).not.toMatch(/€|\d+[.,]\d\d/);
    // A walk-in past its turn says so; the waiter's name stays in the panel.
    expect(mapTable('T4').getAttribute('aria-label')).toBe(
      'T4: Running over, Walk-in · since 17:00, 120 min, Running over, 2 p.',
    );
    expect(till).not.toContain('Anna');
    // Full detail on the map: "Walk-in", since when, minutes seated and the party.
    expect(mapTable('T1').dataset.detail).toBe('full');
    expect(within(mapTable('T1')).getByTestId('host-map-guest').textContent).toBe('Walk-in');
    expect(mapTable('T1').textContent).toContain('since 18:20 · 40 min · 3 p.');
    // Room enough on a desktop: guest, time and party.
    expect(mapTable('T3').dataset.detail).toBe('full');
    expect(within(mapTable('T3')).getByTestId('host-map-guest').textContent).toBe('Klein');

    const legend = within(screen.getByTestId('host-legend'));
    expect(legend.getAllByRole('listitem').map((x) => x.textContent)).toEqual([
      'Free',
      'Reserved soon',
      'Due now',
      'Arriving',
      'Occupied',
      'Running over',
      'Unavailable',
    ]);
    // Two areas: the dining room's plan, the terrace (no plan) as tiles.
    expect(screen.getAllByTestId('host-map-area')).toHaveLength(2);
    expect(screen.getAllByTestId('host-plan-viewport')).toHaveLength(1);
  });

  it('shows small tables on a phone with their name, state colour and icon only', async () => {
    size = { width: 390, height: 800 };
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    await openMap();
    // 80 units at 0.39 px a unit: 31 px, under 56.
    expect(mapTable('T3').dataset.detail).toBe('compact');
    expect(within(mapTable('T3')).queryByTestId('table-chairs')).toBeNull();
    expect(mapTable('T3').textContent).toBe('T3');
    expect(within(mapTable('T3')).queryByTestId('host-map-guest')).toBeNull();
  });

  it('switches to the list in the address and shows the tiles there', async () => {
    await openMap();
    await userEvent.click(
      within(screen.getByTestId('host-view')).getByRole('button', { name: 'List' }),
    );
    expect(mockState.router.replace).toHaveBeenCalledWith('/host?view=list', { scroll: false });

    cleanup();
    mockState.search = 'view=list';
    api(MAP);
    render(<HostPage />);
    await rowOf('Weber');
    expect(screen.getAllByTestId('host-table')).toHaveLength(MAP_FLOOR.data.length);
    expect(screen.queryByTestId('host-map')).toBeNull();
  });

  it('opens a table: the booking on it with its actions at Now', async () => {
    const { writes } = await openMap();
    await userEvent.click(mapTable('T3'));
    const sheet = within(panel());
    expect(sheet.getByText('Table T3')).toBeTruthy();
    expect(sheet.getByTestId('panel-state').textContent).toBe('Occupied');
    const card = within(sheet.getByTestId('panel-current')).getByTestId('panel-booking');
    expect(card.dataset.guest).toBe('Klein');
    expect(card.textContent).toContain('18:55–20:25');
    expect(sheet.queryByTestId('panel-viewing')).toBeNull();
    await userEvent.click(sheet.getByTestId('panel-finish'));
    await waitFor(() =>
      expect(writes.map((w) => w.path)).toContain(`/api/v1/reservations/${KLEIN.id}/finish`),
    );
  });

  it('names the waiter of a booked table with an open order in the panel only', async () => {
    await openMap();
    expect(mapTable('T3').getAttribute('aria-label')).not.toContain('Ben');
    await userEvent.click(mapTable('T3'));
    expect(within(panel()).getByTestId('panel-served-by').textContent).toBe('Served by Ben');
    await userEvent.keyboard('{Escape}');
    // No open order (T2, a booking due soon): no waiter line.
    await userEvent.click(mapTable('T2'));
    expect(within(panel()).queryByTestId('panel-served-by')).toBeNull();
  });

  it('opens a till table without order data, and a free one with Seat walk-in', async () => {
    await openMap();
    await userEvent.click(mapTable('T1'));
    const till = within(panel());
    expect(till.getByTestId('panel-current').textContent).toBe(
      'At the tableWalk-in · since 18:203 p.40 minExpected until 20:20Served by Anna',
    );
    expect(till.getByTestId('panel-current').textContent).not.toMatch(/€|\d+[.,]\d\d/);
    expect(till.queryByTestId('panel-booking')).toBeNull();
    await userEvent.keyboard('{Escape}');

    await userEvent.click(mapTable('P6'));
    expect(within(panel()).getByText('No booking on this table.')).toBeTruthy();
    await userEvent.click(within(panel()).getByTestId('panel-walk-in'));
    expect(await screen.findByRole('dialog', { name: /walk-in/i })).toBeTruthy();
  });

  it('turns off live actions away from Now and says so', async () => {
    const { reads } = await openMap();
    const viewport = screen.getByTestId('host-plan-viewport');
    const slider = screen.getByTestId<HTMLInputElement>('host-time-slider');
    // Every 15 minutes from 19:15 to 22:45 in Berlin: 21:30 is the tenth.
    fireEvent.change(slider, { target: { value: '9' } });
    expect(screen.getByTestId('host-time-label').textContent).toBe('21:30');
    expect(mockState.router.replace).toHaveBeenLastCalledWith(
      `/host?at=${encodeURIComponent(T('21:30'))}`,
      { scroll: false },
    );
    await waitFor(() =>
      expect(reads).toContain(
        `/api/v1/reservations/floor?${new URLSearchParams({ locationId: id(1), at: T('21:30') })}`,
      ),
    );
    await screen.findByText('Floor at 21:30');
    // The map stayed while the new moment loaded: same viewport, same slider.
    expect(screen.getByTestId('host-plan-viewport')).toBe(viewport);
    expect(screen.getByTestId('host-time-slider')).toBe(slider);

    await userEvent.click(mapTable('T3'));
    const sheet = within(panel());
    expect(sheet.getByTestId('panel-viewing').textContent).toBe(
      'Viewing 21:30 — actions available at Now',
    );
    for (const action of ['arrive', 'seat', 'finish', 'no-show', 'cancel', 'move', 'walk-in']) {
      expect(sheet.queryByTestId(`panel-${action}`)).toBeNull();
    }
    await userEvent.keyboard('{Escape}');
    await userEvent.click(mapTable('P6'));
    expect(within(panel()).queryByTestId('panel-walk-in')).toBeNull();
    await userEvent.keyboard('{Escape}');

    // Back to Now: the actions return.
    await userEvent.click(screen.getByTestId('host-now'));
    expect(mockState.router.replace).toHaveBeenLastCalledWith('/host', { scroll: false });
    await screen.findByText('Floor now');
    await userEvent.click(mapTable('T3'));
    expect(within(panel()).getByTestId('panel-finish')).toBeTruthy();
  });

  it('starts from ?at= in the address', async () => {
    mockState.search = `at=${encodeURIComponent(T('21:30'))}`;
    const { reads } = await openMap();
    expect(reads).toContain(
      `/api/v1/reservations/floor?${new URLSearchParams({ locationId: id(1), at: T('21:30') })}`,
    );
    expect(screen.getByTestId('host-time-label').textContent).toBe('21:30');
  });

  it("highlights the tables a booking's party fits for its whole turn", async () => {
    await openMap();
    await userEvent.click(within(await rowOf('Weber')).getByTestId('row-fit'));
    expect(screen.getByTestId('host-fit').textContent).toContain(
      'Tables for Weber (2) from 19:30 to 21:00: 2 fit',
    );
    const fits = Object.fromEntries(
      ['T1', 'T2', 'T3', 'T4', 'W5', 'P6'].map((name) => [name, mapTable(name).dataset.fit]),
    );
    // T1's till order runs to 20:20, Klein holds T3 to 20:25, Schmidt is due on T4, W5 takes walk-ins only; P6 is free
    // but on the terrace, as a tile.
    expect(fits).toEqual({ T1: 'no', T2: 'best', T3: 'no', T4: 'no', W5: 'no', P6: 'best' });
    expect(mapTable('T2').getAttribute('aria-label')).toContain('best fit');
    await userEvent.click(screen.getByTestId('host-fit-clear'));
    expect(screen.queryByTestId('host-fit')).toBeNull();
    expect(mapTable('T2').dataset.fit).toBe('');
  });

  it('keeps the zoom when the floor reloads after an action', async () => {
    const { reads } = await openMap({
      ...MAP,
      [`POST /api/v1/reservations/${KLEIN.id}/finish`]: () =>
        Response.json({ ...KLEIN, status: 'finished' }),
    });
    const viewport = screen.getByTestId('host-plan-viewport');
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    const zoomed = viewport.dataset.scale;
    expect(zoomed).not.toBe('1.00');
    const before = reads.filter((r) => r.startsWith('/api/v1/reservations/floor?')).length;
    await userEvent.click(mapTable('T3'));
    await userEvent.click(within(panel()).getByTestId('panel-finish'));
    await waitFor(() =>
      expect(
        reads.filter((r) => r.startsWith('/api/v1/reservations/floor?')).length,
      ).toBeGreaterThan(before),
    );
    act(() => observers.forEach((notify) => notify()));
    expect(screen.getByTestId('host-plan-viewport').dataset.scale).toBe(zoomed);
  });

  it('keeps the tile list when no plan is published', async () => {
    signedInAs('host');
    api(BASE);
    render(<HostPage />);
    await rowOf('Weber');
    expect(screen.queryByTestId('host-view')).toBeNull();
    expect(screen.queryByTestId('host-map')).toBeNull();
    expect(screen.getAllByTestId('host-table').length).toBeGreaterThan(0);
    expect(DAY).toContain(WEBER);
  });
});

describe('after midnight, during a late service', () => {
  /** Sunday 00:30 in Berlin; the floor says Now is still Saturday's 18:00–02:00 service. */
  const LATE_FLOOR: ReservationsFloorResponse = {
    ...MAP_FLOOR,
    at: T('00:30', '2027-03-07'),
    date: '2027-03-06',
    live: true,
    serviceWindows: [{ start: T('18:00'), end: T('02:00', '2027-03-07') }],
  };

  it("stays on last night's service: steps to 01:45, and Next day is Sunday", async () => {
    vi.setSystemTime(new Date(T('00:30', '2027-03-07')));
    const { reads } = await openMap({
      ...MAP,
      'GET /api/v1/reservations/floor': (q) =>
        Response.json(
          q.get('date') ? { ...MAP_FLOOR, date: q.get('date'), live: false } : LATE_FLOOR,
        ),
    });
    expect(reads).toContain(`/api/v1/reservations?locationId=${id(1)}&date=2027-03-06`);
    const slider = screen.getByTestId<HTMLInputElement>('host-time-slider');
    // 00:45, 01:00, 01:15, 01:30, 01:45: the rest of the late window, in Berlin time.
    expect(slider.max).toBe('4');
    fireEvent.change(slider, { target: { value: '4' } });
    expect(screen.getByTestId('host-time-label').textContent).toBe('01:45');
    await userEvent.click(screen.getByTestId('host-now'));

    await userEvent.click(screen.getByRole('button', { name: 'Next day' }));
    await waitFor(() =>
      expect(reads).toContain(`/api/v1/reservations/floor?locationId=${id(1)}&date=2027-03-07`),
    );
  });
});
