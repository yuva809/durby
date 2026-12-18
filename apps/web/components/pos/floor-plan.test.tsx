// @vitest-environment jsdom
import { type SystemRole, systemRolePermissions } from '@durby/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { TablesPage } from '../tables/tables-page';
import { FloorPage } from './floor-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

/** The published floor plan on Service and Tables (ADR 0073). */
const id = (n: number) => `0190a000-0000-7000-8000-00000000d${String(n).padStart(3, '0')}`;
const HERE = id(1);
const ROOM = id(2);
const TERRACE = id(3);
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

const order = (tableId: string, readyCount = 0) => ({
  id: id(90),
  number: 'ORD-2026-000001',
  tableId,
  tableName: 'T1',
  locationId: HERE,
  status: 'open',
  openedAt: minutesAgo(42),
  closedAt: null,
  covers: null,
  itemCount: 3,
  gross: '13.80',
  readyCount,
  unbilled: '13.80',
  unpaidChecks: 0,
});
const floorTable = (n: number, name: string, area: string | null, extra: object = {}) => ({
  id: id(10 + n),
  locationId: HERE,
  name,
  seats: 4,
  area,
  shape: 'square',
  color: 'neutral',
  order: null,
  seatedAt: null,
  lastOrderAt: null,
  ...extra,
});
const spot = (n: number, tableId: string) => ({
  key: `t-${n}`,
  x: n * 100,
  y: 100,
  width: 80,
  height: 80,
  tableId,
  create: null,
});
const LAYOUT = {
  room: { width: 1000, height: 600 },
  tables: [spot(1, id(11)), spot(2, id(12)), spot(3, id(15)), spot(4, id(99))],
  pieces: [{ key: 'bar-1', kind: 'bar', x: 0, y: 500, width: 300, height: 60 }],
};
const PLAN = { areaId: ROOM, areaName: 'Room', version: 2, layout: LAYOUT };

const FLOOR = [
  floorTable(1, 'T1', 'Room', { order: order(id(11), 2), seatedAt: minutesAgo(42) }),
  floorTable(2, 'T2', 'Room'),
  // In the area, not on the plan.
  floorTable(3, 'T3', 'Room'),
  floorTable(4, 'G1', 'Terrace'),
  // On the plan, but moved to the terrace since.
  floorTable(5, 'G2', 'Terrace'),
];

let answers: Record<string, () => Response>;
const asked: string[] = [];

beforeEach(() => {
  resetMocks();
  asked.length = 0;
  mockState.pathname = '/service';
  mockState.session = null;
  answers = {
    '/api/v1/locations': () =>
      Response.json({ data: [{ id: HERE, name: 'Main street', brandId: id(8) }] }),
    '/api/v1/settings': () =>
      Response.json({
        data: [
          { key: 'locale', value: 'en', source: 'default', dataBound: false },
          { key: 'currency', value: 'EUR', source: 'default', dataBound: true },
        ],
      }),
    '/api/v1/pos/floor': () => Response.json({ data: FLOOR }),
    '/api/v1/pos/floor/plans': () => Response.json({ data: [PLAN] }),
  };
  mockState.store.apiFetch.mockImplementation((input: string) => {
    const path = input.split('?')[0]!;
    asked.push(input);
    return Promise.resolve(answers[path]?.() ?? Response.json({ data: [] }));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const signedIn = (role: SystemRole = 'waiter') => {
  mockState.session = sessionFixture({
    activeFeatures: ['pos'],
    activePermissions: [...systemRolePermissions(role)],
  });
};
const screenWidth = (width: number) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
const names = (testId: string) => screen.queryAllByTestId(testId).map((e) => e.dataset.name);

describe('the floor plan on Service', () => {
  it('draws the tables of the area in place, and lists the others', async () => {
    signedIn();
    render(<FloorPage />);
    const plan = await screen.findByTestId('floor-plan');
    // G2 left the area and an unknown table is gone: neither is drawn.
    expect(names('floor-plan-table')).toEqual(['T1', 'T2']);
    expect(within(plan).getAllByTestId('plan-piece')).toHaveLength(1);
    const [t1, t2] = screen.getAllByTestId('floor-plan-table');
    expect(t1!.parentElement!.style.left).toBe('10%');
    expect(t1!.getAttribute('href')).toBe(`/service/${id(11)}`);
    expect(t1!.dataset.state).toBe('open');
    // Not measured (no layout here): full detail, minutes, bill and the ready bell.
    expect(t1!.dataset.detail).toBe('full');
    expect(t1!.textContent).toBe('T142 min€13.802');
    await waitFor(() =>
      expect(t1!.getAttribute('aria-label')).toBe(
        'T1: Open, €13.80, Seated 42 min, Ready to serve: 2',
      ),
    );
    expect(t2!.textContent).toBe('T24');
    expect(names('floor-table')).toEqual(['T3', 'G1', 'G2']);
    expect(screen.getByText('Not on the plan')).toBeTruthy();
    expect(
      screen.getAllByTestId('floor-area').map((a) => a.querySelector('h2')?.textContent),
    ).toEqual(['Room', 'Terrace']);
  });

  it('dims what the filter leaves out and keeps it in place', async () => {
    signedIn();
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dimmed = () =>
      screen.getAllByTestId('floor-plan-table').map((e) => e.className.includes('opacity-35'));
    expect(dimmed()).toEqual([false, true]);
    expect(names('floor-table')).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Free' }));
    expect(dimmed()).toEqual([true, false]);
    expect(names('floor-table')).toEqual(['T3', 'G1', 'G2']);
  });

  it('switches to the list and back through the address', async () => {
    signedIn();
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    await userEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(mockState.router.replace).toHaveBeenCalledWith('/service?view=list');
    cleanup();
    mockState.search = 'view=list';
    render(<FloorPage />);
    await screen.findByTestId('floor-view');
    expect(screen.queryByTestId('floor-plan')).toBeNull();
    expect(names('floor-table')).toEqual(['T1', 'T2', 'T3', 'G1', 'G2']);
    await userEvent.click(screen.getByRole('button', { name: 'Plan' }));
    expect(mockState.router.replace).toHaveBeenLastCalledWith('/service');
  });

  it('draws the plan on phones too, with the list as a switch', async () => {
    signedIn();
    screenWidth(390);
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    expect(names('floor-plan-table')).toEqual(['T1', 'T2']);
    expect(screen.getByTestId('floor-view')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(mockState.router.replace).toHaveBeenCalledWith('/service?view=list');
  });

  it('reads a version 2 plan with rotation (C0: drawn as before until C draws it)', async () => {
    signedIn();
    answers['/api/v1/pos/floor/plans'] = () =>
      Response.json({
        data: [
          {
            ...PLAN,
            layout: {
              ...LAYOUT,
              schemaVersion: 2,
              tables: LAYOUT.tables.map((t, i) => (i === 0 ? { ...t, rotation: 90 } : t)),
            },
          },
        ],
      });
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    expect(names('floor-plan-table')).toEqual(['T1', 'T2']);
    // Drawn at its angle, its label upright, its chairs around it.
    const [t1, t2] = screen.getAllByTestId('floor-plan-table');
    expect(within(t1!).getByTestId('table-body').style.transform).toBe('rotate(90deg)');
    expect(within(t1!).getByTestId('table-label').style.transform).toBe('');
    expect(within(t1!).getByTestId('table-chairs').dataset.count).toBe('4');
    expect(within(t2!).getByTestId('table-body').style.transform).toBe('');
  });

  it('is a list without plans, and when plans fail to load', async () => {
    signedIn();
    for (const answer of [
      () => Response.json({ data: [] }),
      () => Response.json({ code: 'x', message: 'x' }, { status: 500 }),
    ]) {
      answers['/api/v1/pos/floor/plans'] = answer;
      render(<FloorPage />);
      await screen.findAllByTestId('floor-table');
      expect(names('floor-table')).toHaveLength(5);
      expect(screen.queryByTestId('floor-view')).toBeNull();
      cleanup();
    }
  });
});

/**
 * Zoom and pan (ADR 0073 decision 11, amended 2026-12-08). jsdom has no layout: the viewport's width comes from a
 * stubbed getBoundingClientRect, the window's height from innerHeight, and a stubbed ResizeObserver tells the plan
 * when they change.
 */
describe('zooming the floor plan on Service', () => {
  let size = { width: 390, height: 800 };
  const observers: (() => void)[] = [];
  const resize = (width: number, height: number) => {
    size = { width, height };
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
    act(() => observers.forEach((notify) => notify()));
  };

  beforeEach(() => {
    size = { width: 390, height: 800 };
    observers.length = 0;
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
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
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.restoreAllMocks());

  const viewport = () => screen.getByTestId('floor-plan-viewport');
  const table = (name: string) =>
    screen.getAllByTestId('floor-plan-table').find((x) => x.dataset.name === name)!;
  const percent = (value: string) => Number.parseFloat(value);
  /** A target's left and right edge in room units (the room is 1000 wide). */
  const edges = (name: string) => {
    const style = table(name).parentElement!.style;
    const left = percent(style.left) * 10;
    return [left, left + percent(style.width) * 10];
  };

  it('starts with the whole room on a phone, with small tables in brief and 44 px tap targets', async () => {
    signedIn();
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    expect(viewport().dataset.scale).toBe('1.00');
    expect(viewport().style.touchAction).toBe('pan-y');
    // 1000 × 600 room at 390 px: 234 px high, 0.39 px a unit, an 80-unit table is 31 px.
    expect(viewport().style.height).toBe('234px');
    expect(table('T1').dataset.detail).toBe('compact');
    // A phone at fit stays clean: no chairs (Feature C).
    expect(within(table('T1')).queryByTestId('table-chairs')).toBeNull();
    // Name and ready bell only; the rest stays in its label.
    expect(table('T1').textContent).toBe('T12');
    expect(within(table('T1')).getByTestId('floor-plan-ready')).toBeTruthy();
    expect(table('T2').textContent).toBe('T2');
    // 44 px is 44 / 0.39 units: T1 grows to it but stops halfway to T2 (190), and T2 stops there too.
    const half = 44 / 0.39 / 2;
    const [l1, r1] = edges('T1');
    const [l2, r2] = edges('T2');
    expect(l1).toBeCloseTo(140 - half);
    expect(r1).toBeCloseTo(190);
    expect(l2).toBeCloseTo(190);
    expect(r2).toBeCloseTo(240 + half);
    // The drawn table keeps its size inside its target.
    const width = 190 - (140 - half);
    const shape = within(table('T1')).getByTestId('floor-plan-shape').style;
    expect(percent(shape.width)).toBeCloseTo((80 / width) * 100);
    expect(percent(shape.left)).toBeCloseTo(((100 - (140 - half)) / width) * 100);
  });

  it('on a phone: one area close up, open tables filled, one button for all tables', async () => {
    signedIn();
    screenWidth(390);
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    // Only the area in view is listed: G1 and G2 are on the terrace.
    expect(names('floor-table')).toEqual(['T3']);
    // T1 and T2, 80 units each, 20 apart: cropped to them, they are already as large as the strongest zoom allows.
    expect(table('T1').dataset.detail).toBe('full');
    expect(within(table('T1')).queryByTestId('table-chairs')).toBeNull();
    const body = (name: string) => within(table(name)).getByTestId('table-body').style;
    expect(body('T1').backgroundColor).toContain('color-mix');
    expect(body('T2').backgroundColor).toBe('var(--card)');
    expect(screen.queryByRole('button', { name: 'Zoom out' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(viewport().dataset.scale).toBe('1.50');
    await userEvent.click(screen.getByRole('button', { name: 'Show all tables' }));
    expect(viewport().dataset.scale).toBe('1.00');

    // Food ready in the room still shows while the terrace is in view.
    await userEvent.click(screen.getByRole('button', { name: 'Terrace' }));
    expect(names('floor-table')).toEqual(['G1', 'G2']);
    expect(screen.queryByTestId('floor-plan')).toBeNull();
    expect(screen.getByTestId('area-ready').textContent).toContain('Ready to serve: 2');
  });

  it('on a phone: opens the area in the address, or the first one when it is gone', async () => {
    signedIn();
    screenWidth(390);
    mockState.search = 'area=Terrace';
    render(<FloorPage />);
    await screen.findAllByTestId('floor-table');
    expect(names('floor-table')).toEqual(['G1', 'G2']);
    cleanup();
    mockState.search = 'area=Cellar';
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    expect(names('floor-plan-table')).toEqual(['T1', 'T2']);
  });

  it('draws tablets through the same zoomable plan', async () => {
    signedIn();
    size = { width: 1000, height: 800 };
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    expect(viewport().dataset.scale).toBe('1.00');
    // 80 units at 0.93 px (70 % of 800 / 600): 74 px, full detail.
    expect(table('T1').dataset.detail).toBe('full');
    expect(table('T1').textContent).toBe('T142 min€13.802');
  });

  it('zooms with the buttons, shows more as tables grow, and goes back to the whole room', async () => {
    signedIn();
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    const zoomIn = screen.getByRole<HTMLButtonElement>('button', { name: 'Zoom in' });
    const fit = screen.getByRole('button', { name: 'Show the whole room' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Zoom out' }).disabled).toBe(true);
    await userEvent.click(zoomIn);
    expect(viewport().dataset.scale).toBe('1.50');
    expect(viewport().style.touchAction).toBe('none');
    // 47 px: still brief.
    expect(table('T1').dataset.detail).toBe('compact');
    await userEvent.click(zoomIn);
    // 70 px: minutes and bill.
    expect(viewport().dataset.scale).toBe('2.25');
    expect(table('T1').dataset.detail).toBe('full');
    expect(table('T1').textContent).toContain('€13.80');
    // The strongest zoom puts the smallest table at about 96 px: 96 / 31.2.
    await userEvent.click(zoomIn);
    expect(viewport().dataset.scale).toBe('3.08');
    expect(zoomIn.disabled).toBe(true);
    await userEvent.click(fit);
    expect(viewport().dataset.scale).toBe('1.00');
    expect(viewport().style.touchAction).toBe('pan-y');
  });

  it('opens a table on a tap, not after a drag', async () => {
    signedIn();
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    const reached = vi.fn((event: Event) => event.preventDefault());
    document.addEventListener('click', reached);
    const link = table('T2');
    const at = { pointerId: 1, button: 0, pointerType: 'touch' };
    // A drag past 8 px.
    fireEvent.pointerDown(link, { ...at, clientX: 90, clientY: 50 });
    fireEvent.pointerMove(link, { ...at, clientX: 110, clientY: 52 });
    fireEvent.pointerUp(link, { ...at, clientX: 110, clientY: 52 });
    fireEvent.click(link, { detail: 1 });
    expect(reached).not.toHaveBeenCalled();
    // A tap, with a little wobble.
    fireEvent.pointerDown(link, { ...at, clientX: 90, clientY: 50 });
    fireEvent.pointerMove(link, { ...at, clientX: 94, clientY: 52 });
    fireEvent.pointerUp(link, { ...at, clientX: 94, clientY: 52 });
    fireEvent.click(link, { detail: 1 });
    expect(reached).toHaveBeenCalledTimes(1);
    // The keyboard always opens it.
    fireEvent.click(link, { detail: 0 });
    expect(reached).toHaveBeenCalledTimes(2);
    document.removeEventListener('click', reached);
    expect(table('T2').getAttribute('href')).toBe(`/service/${id(12)}`);
  });

  it('zooms on a double tap on the floor, never on a table', async () => {
    signedIn();
    render(<FloorPage />);
    const floor = await screen.findByTestId('floor-plan');
    const tap = (target: Element, x: number) => {
      const at = { pointerId: 1, button: 0, pointerType: 'touch', clientX: x, clientY: 150 };
      fireEvent.pointerDown(target, at);
      fireEvent.pointerUp(target, at);
    };
    tap(table('T2'), 90);
    tap(table('T2'), 90);
    expect(viewport().dataset.scale).toBe('1.00');
    tap(floor, 300);
    tap(floor, 300);
    expect(viewport().dataset.scale).toBe('2.00');
  });

  it('takes the first tap on a zoom button right after a pinch', async () => {
    signedIn();
    render(<FloorPage />);
    const floor = await screen.findByTestId('floor-plan');
    const finger = (pointerId: number, clientX: number) => ({
      pointerId,
      button: 0,
      pointerType: 'touch',
      clientX,
      clientY: 100,
    });
    // Two fingers spread from 40 px to 160 px apart: three times as large, capped at 3.08.
    fireEvent.pointerDown(floor, finger(1, 180));
    fireEvent.pointerDown(floor, finger(2, 220));
    fireEvent.pointerMove(floor, finger(1, 120));
    fireEvent.pointerMove(floor, finger(2, 280));
    fireEvent.pointerUp(floor, finger(1, 120));
    fireEvent.pointerUp(floor, finger(2, 280));
    expect(viewport().dataset.scale).toBe('3.08');
    await userEvent.click(screen.getByRole('button', { name: 'Show the whole room' }));
    expect(viewport().dataset.scale).toBe('1.00');
  });

  it('forgets a finger lifted outside the plan, so the next touch is not a pinch', async () => {
    signedIn();
    render(<FloorPage />);
    const floor = await screen.findByTestId('floor-plan');
    fireEvent.pointerDown(table('T2'), { pointerId: 7, button: 0, pointerType: 'touch' });
    fireEvent.pointerUp(document.body, { pointerId: 7, button: 0, pointerType: 'touch' });
    // Two single-finger taps on the floor: a double tap.
    const at = { pointerId: 8, button: 0, pointerType: 'touch', clientX: 300, clientY: 150 };
    fireEvent.pointerDown(floor, at);
    fireEvent.pointerUp(floor, at);
    fireEvent.pointerDown(floor, at);
    fireEvent.pointerUp(floor, at);
    expect(viewport().dataset.scale).toBe('2.00');
  });

  it('stays at fit when the phone turns, and keeps the zoom once zoomed', async () => {
    signedIn();
    render(<FloorPage />);
    await screen.findByTestId('floor-plan');
    // Landscape: 70 % of 390 is 273 px high.
    resize(800, 390);
    expect(viewport().dataset.scale).toBe('1.00');
    expect(viewport().style.height).toBe('273px');
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    resize(390, 800);
    expect(viewport().dataset.scale).toBe('1.50');
    expect(viewport().style.height).toBe('234px');
  });
});

describe('the floor plan on Tables', () => {
  const area = (areaId: string, name: string, livePlan?: boolean) => ({
    id: areaId,
    locationId: HERE,
    name,
    sortOrder: 0,
    tableCount: 1,
    ...(livePlan === undefined ? {} : { livePlan }),
  });
  const table = (n: number, name: string, areaId: string | null) => ({
    id: id(10 + n),
    locationId: HERE,
    name,
    seats: 4,
    areaId,
    area: null,
    shape: 'round',
    color: 'teal',
    sortOrder: 0,
    floorX: 100,
    floorY: 100,
    archivedAt: null,
    menuCode: `code${String(n).padStart(20, '0')}`,
  });
  const arranged = () => screen.getAllByTestId('table-card')[0]!.parentElement!.dataset.arranged;

  beforeEach(() => {
    answers['/api/v1/pos/tables'] = () =>
      Response.json({
        data: [table(1, 'T1', ROOM), table(4, 'G1', TERRACE), table(6, 'L1', null)],
      });
    answers['/api/v1/pos/areas'] = () =>
      // The terrace as an older api answers it: no plan.
      Response.json({ data: [area(ROOM, 'Room', true), area(TERRACE, 'Terrace')] });
    answers[`/api/v1/pos/areas/${ROOM}/floor-plan`] = () =>
      Response.json({
        area: { id: ROOM, locationId: HERE, name: 'Room' },
        latest: { version: 2, layout: LAYOUT },
        live: { version: 2, layout: LAYOUT },
        history: [],
      });
  });
  const tab = (name: RegExp) => userEvent.click(screen.getByRole('tab', { name }));

  it('shows the plan of the area with its state, and the tables to manage below', async () => {
    signedIn('owner');
    render(<TablesPage />);
    await screen.findAllByTestId('table-card');
    // Several rooms don't share a canvas: "All" is a grid.
    expect(arranged()).toBe('false');
    await tab(/Room/);
    const plan = await screen.findByTestId('area-plan');
    expect(
      within(plan)
        .getAllByTestId('plan-table')
        .map((e) => e.dataset.key),
    ).toEqual(['t-1']);
    expect(plan.textContent).toContain('Occupied');
    expect(names('table-card')).toEqual(['T1']);
    expect(arranged()).toBe('false');
    const link = screen.getByTestId('area-plan-link');
    expect([link.textContent, link.getAttribute('href')]).toEqual([
      'Edit plan',
      `/tables/plan/${ROOM}`,
    ]);
    // Without a plan: dragging as before, and the way to make one.
    await tab(/Terrace/);
    expect(screen.queryByTestId('area-plan')).toBeNull();
    expect(arranged()).toBe('true');
    expect(screen.getByTestId('area-plan-link').textContent).toBe('Create plan');
    await tab(/No area/);
    expect(arranged()).toBe('true');
  });

  it('keeps "All" as it was while no area has a plan', async () => {
    signedIn('owner');
    answers['/api/v1/pos/areas'] = () =>
      Response.json({ data: [area(ROOM, 'Room', false), area(TERRACE, 'Terrace')] });
    render(<TablesPage />);
    await screen.findAllByTestId('table-card');
    expect(arranged()).toBe('true');
  });

  it('lets others look, without the way to edit', async () => {
    signedIn('waiter');
    render(<TablesPage />);
    await screen.findAllByTestId('table-card');
    await tab(/Room/);
    expect(await screen.findByTestId('area-plan')).toBeTruthy();
    expect(screen.queryByTestId('area-plan-link')).toBeNull();
  });
});
