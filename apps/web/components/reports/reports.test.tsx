// @vitest-environment jsdom
import { type SystemRole, systemRolePermissions } from '@durby/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { ProfitReport } from './profit-report';
import { ReservationsReport } from './reservations-report';
import { CorrectionsReport } from './corrections-report';
import { SalesReport } from './sales-report';
import { TablesReport } from './tables-report';
import { TipsReport } from './tips-report';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

const HERE = '0190a000-0000-7000-8000-000000000701';
const THERE = '0190a000-0000-7000-8000-000000000702';
const id = (n: number) => `0190a000-0000-7000-8000-0000000008${String(n).padStart(2, '0')}`;

const ALL = ['reports', 'pos', 'reservations'];

const signedIn = (role: SystemRole = 'owner', activeFeatures: string[] = ALL) => {
  mockState.session = sessionFixture({
    activeFeatures,
    activePermissions: [...systemRolePermissions(role)],
  });
};

const figures = (gross: string, orders = 1) => ({
  gross,
  items: orders,
  orders,
  averageOrder: gross,
});

const SUMMARY = {
  currency: 'EUR',
  cards: [
    { key: 'today', figures: figures('40.00'), compare: figures('20.00'), changePercent: '100.0' },
    {
      key: 'yesterday',
      figures: figures('57.00'),
      compare: figures('60.00'),
      changePercent: '-5.0',
    },
    { key: 'week', figures: figures('97.00'), compare: figures('0.00', 0), changePercent: null },
  ],
  period: { ...figures('139.00', 3), secondRoundOrders: 2, secondRoundRate: '66.7' },
};

const ITEMS = Array.from({ length: 12 }, (_, i) => ({
  productId: id(i),
  name: i === 0 ? '=cmd' : `Dish ${i}`,
  categoryName: 'Food',
  quantity: 20 - i,
  gross: `${100 - i}.50`,
}));

const PLACES = {
  locale: 'en',
  currency: 'EUR',
  asOf: '2026-12-15T13:32:00.000Z',
  places: [
    { locationId: HERE, name: 'Mitte', today: '2026-12-15' },
    { locationId: THERE, name: 'Nord', today: '2026-12-15' },
  ],
};

const CORRECTION_SUMS = {
  unpaid: { count: 1, amount: '75.10' },
  item: { count: 1, amount: '13.80' },
  bill: { count: 0, amount: '0.00' },
  discount: { count: 1, amount: '4.00' },
  refund: { count: 0, amount: '0.00' },
};
const NO_CORRECTION = { count: 0, amount: '0.00' };
const CORRECTIONS = {
  currency: 'EUR',
  totals: CORRECTION_SUMS,
  people: [
    { userId: id(70), name: 'Ana', ...CORRECTION_SUMS, discount: NO_CORRECTION },
    {
      userId: id(71),
      name: null,
      ...CORRECTION_SUMS,
      unpaid: NO_CORRECTION,
      item: NO_CORRECTION,
    },
  ],
  entries: [
    ['unpaid', 'T5', 'ORD-1', null, '75.10', 'Entered twice', 70],
    ['item', 'T1', 'Soup', 2, '13.80', null, 70],
    ['discount', 'T1', null, null, '4.00', 'Regular guest', 71],
  ].map(([kind, table, subject, quantity, amount, reason, user], i) => ({
    id: id(80 + i),
    kind,
    date: '2026-12-14',
    time: `18:0${i}`,
    locationId: HERE,
    table,
    subject,
    quantity,
    amount,
    reason,
    userId: id(Number(user)),
    name: user === 70 ? 'Ana' : null,
  })),
};

const RESPONSES: Record<string, unknown> = {
  '/api/v1/reports/sales/summary': SUMMARY,
  '/api/v1/reports/sales/hours': {
    currency: 'EUR',
    data: Array.from({ length: 24 }, (_, hour) => ({
      hour,
      gross: hour === 12 ? '80.00' : hour === 19 ? '20.00' : '0.00',
      items: hour === 12 ? 8 : hour === 19 ? 2 : 0,
      orders: hour === 12 ? 4 : hour === 19 ? 1 : 0,
    })),
  },
  '/api/v1/reports/sales/items': { currency: 'EUR', data: ITEMS },
  '/api/v1/reports/sales/categories': {
    currency: 'EUR',
    data: [{ categoryId: id(50), name: 'Food', quantity: 5, gross: '35.00', share: '87.5' }],
  },
  '/api/v1/reports/tables': {
    orders: 3,
    averageMinutes: 65,
    tables: [{ tableId: id(1), locationId: HERE, name: 'T1', orders: 3, averageMinutes: 65 }],
    open: [
      {
        tableId: id(2),
        locationId: THERE,
        name: 'F2',
        openedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
        covers: null,
      },
    ],
  },
  '/api/v1/reports/reservations': {
    covers: 13,
    walkInCovers: 5,
    kept: 3,
    noShows: 1,
    noShowRate: '25.0',
    turnMinutes: null,
    turnTimes: [
      { min: 1, max: 2, bookings: 2, minutes: 75 },
      { min: 3, max: 4, bookings: 0, minutes: null },
      { min: 5, max: 6, bookings: 0, minutes: null },
      { min: 7, max: null, bookings: 1, minutes: 120 },
    ],
  },
  '/api/v1/reports/sales/places': PLACES,
  '/api/v1/reports/reservations/places': PLACES,
  '/api/v1/reports/profit/places': PLACES,
  '/api/v1/reports/tips/places': PLACES,
  '/api/v1/reports/corrections/places': PLACES,
  '/api/v1/reports/corrections': CORRECTIONS,
  '/api/v1/reports/tips': {
    currency: 'EUR',
    totals: { total: '5.50', cash: '3.50', card: '2.00', count: 3 },
    people: [
      { userId: id(70), name: 'Ana', total: '4.50', cash: '2.50', card: '2.00', count: 2 },
      { userId: id(71), name: null, total: '1.00', cash: '1.00', card: '0.00', count: 1 },
    ],
    days: [{ day: '2026-12-14', total: '5.50', cash: '3.50', card: '2.00', count: 3 }],
  },
  '/api/v1/reports/profit': {
    currency: 'EUR',
    targetCostPercent: 30,
    totals: {
      net: '40.02',
      costedNet: '20.02',
      uncostedNet: '20.00',
      cost: '6.00',
      profit: '14.02',
      costPercent: '30.0',
    },
    days: [
      {
        day: '2026-12-14',
        net: '6.00',
        costedNet: '6.00',
        uncostedNet: '0.00',
        cost: '1.50',
        profit: '4.50',
        costPercent: '25.0',
      },
    ],
    dishes: [
      ['Soup', '1.50', '9.52', '32.1', true],
      ['Cola', '0.50', '4.50', '25.0', false],
      [null, null, '0.00', null, false],
    ].map(([name, perPortion, profit, costPercent, aboveTarget], i) => ({
      productId: id(60 + i),
      name,
      quantity: 3,
      net: '10.00',
      costedNet: perPortion === null ? '0.00' : '10.00',
      uncostedNet: perPortion === null ? '10.00' : '0.00',
      cost: '1.00',
      profit,
      costPercent,
      costPerPortion: perPortion,
      aboveTarget,
    })),
  },
};

const requests: URL[] = [];
const reportRequests = () =>
  requests.filter(
    (u) => u.pathname.startsWith('/api/v1/reports') && !u.pathname.endsWith('/places'),
  );

beforeEach(() => {
  resetMocks();
  requests.length = 0;
  mockState.pathname = '/reports';
  mockState.store.apiFetch.mockImplementation((input: string) => {
    const url = new URL(input, 'http://web.test');
    requests.push(url);
    return Promise.resolve(Response.json(RESPONSES[url.pathname] ?? { data: [] }));
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('sales report', () => {
  it('shows the cards with their comparison, and the period', async () => {
    signedIn();
    render(<SalesReport />);
    const today = await screen.findByTestId('card-today');
    expect(today.textContent).toContain('€40.00');
    expect(screen.getByTestId('card-today-change').textContent).toBe('+100.0 % (then €20.00)');
    expect(screen.getByTestId('card-yesterday-change').textContent).toBe('-5.0 % (then €60.00)');
    expect(screen.getByTestId('card-week-change').textContent).toBe('No comparison yet');
    const rate = screen.getByTestId('figure-sales.secondRoundRate');
    expect(rate.textContent).toContain('66.7 %');
    expect(rate.textContent).toContain('2 of 3 orders');
    expect(document.body.textContent).toContain('not accounting revenue');
  });

  it('names the busiest hour, and any hour it is pointed at or focused', async () => {
    signedIn();
    render(<SalesReport />);
    const readout = await screen.findByTestId('hour-readout');
    expect(readout.textContent).toBe('€80.00 at 12:00, orders: 4, items: 8');
    fireEvent.focus(screen.getByTestId('hour-19'));
    expect(readout.textContent).toBe('€20.00 at 19:00, orders: 1, items: 2');
    fireEvent.mouseEnter(screen.getByTestId('hour-3'));
    expect(readout.textContent).toBe('€0.00 at 03:00, orders: 0, items: 0');
  });

  it('lists ten top and ten least sold items, and exports all of them safely', async () => {
    signedIn();
    render(<SalesReport />);
    const top = await screen.findByTestId('table-reports.items.top');
    const names = (table: HTMLElement) =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.querySelector('td')?.textContent);
    expect(names(top)).toHaveLength(10);
    expect(names(top)[1]).toBe('Dish 1');
    expect(names(screen.getByTestId('table-reports.items.least'))[0]).toBe('Dish 11');

    const blobs: Blob[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: (blob: Blob) => {
          blobs.push(blob);
          return 'blob:x';
        },
        revokeObjectURL: () => undefined,
      }),
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await userEvent.click(within(top).getByRole('button', { name: /Export CSV/ }));
    const rows = (await blobs[0]!.text()).trim().split('\r\n');
    expect(rows).toHaveLength(13);
    expect(rows[0]).toContain('Product,Category,Quantity,Sales');
    // Money is a plain decimal, and a name is never a formula.
    expect(rows[1]).toBe("'=cmd,Food,20,100.50");
  });

  it('asks for the period and location of the address, and changes the address', async () => {
    signedIn();
    mockState.search = `period=custom&from=2026-01-01&to=2026-01-31&location=${THERE}`;
    render(<SalesReport />);
    await screen.findByTestId('card-today');
    expect(Object.fromEntries(reportRequests()[0]!.searchParams)).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
      locationId: THERE,
    });
    // The locations the api offers for this tab, nothing guessed here.
    const places = within(screen.getByTestId('report-location')).getAllByRole('option');
    expect(places.map((o) => o.textContent)).toEqual(['All locations', 'Mitte', 'Nord']);
    await userEvent.selectOptions(screen.getByTestId('report-period'), 'today');
    expect(mockState.router.replace).toHaveBeenCalledWith(
      `/reports?period=today&from=2026-01-01&to=2026-01-31&location=${THERE}`,
    );
  });

  it('asks nothing with an unfinished period', async () => {
    signedIn();
    mockState.search = 'period=custom&from=2026-01-01';
    render(<SalesReport />);
    expect(await screen.findByTestId('report-period-invalid')).toBeTruthy();
    expect(reportRequests()).toEqual([]);
  });

  it('shows an error that can be retried', async () => {
    signedIn();
    mockState.store.apiFetch.mockImplementation((input: string) =>
      Promise.resolve(
        input.includes('/reports/') && !input.includes('/places')
          ? Response.json({ code: 'reports.location_not_found', message: 'x' }, { status: 404 })
          : Response.json(PLACES),
      ),
    );
    render(<SalesReport />);
    expect((await screen.findAllByText('Location not found.')).length).toBeGreaterThan(0);
  });
});

describe('reliability', () => {
  it('offers only the locations the api gives, and a stale one falls back to all', async () => {
    signedIn('manager');
    mockState.store.apiFetch.mockImplementation((input: string) => {
      const url = new URL(input, 'http://web.test');
      requests.push(url);
      return Promise.resolve(
        Response.json(
          url.pathname.endsWith('/places')
            ? { ...PLACES, places: [PLACES.places[0]] }
            : (RESPONSES[url.pathname] ?? { data: [] }),
        ),
      );
    });
    mockState.search = `location=${THERE}`;
    render(<SalesReport />);
    await screen.findByTestId('card-today');
    // One location: no picker, and the one not offered is not asked for.
    expect(screen.queryByTestId('report-location')).toBeNull();
    expect(reportRequests()[0]!.searchParams.get('locationId')).toBeNull();
  });

  it('takes "today" from the api, so the period follows the business day there', async () => {
    signedIn();
    mockState.store.apiFetch.mockImplementation((input: string) => {
      const url = new URL(input, 'http://web.test');
      requests.push(url);
      return Promise.resolve(
        Response.json(
          url.pathname.endsWith('/places')
            ? {
                ...PLACES,
                places: [
                  { ...PLACES.places[0], today: '2026-12-14' },
                  { ...PLACES.places[1], today: '2026-12-15' },
                ],
              }
            : (RESPONSES[url.pathname] ?? { data: [] }),
        ),
      );
    });
    mockState.search = `period=today&location=${HERE}`;
    render(<SalesReport />);
    await screen.findByTestId('card-today');
    expect(Object.fromEntries(reportRequests()[0]!.searchParams)).toEqual({
      from: '2026-12-14',
      to: '2026-12-14',
      locationId: HERE,
    });
  });

  it('refreshes every figure on request, and says when', async () => {
    signedIn();
    render(<SalesReport />);
    await screen.findByTestId('card-today');
    expect(screen.getByTestId('report-updated').textContent).toMatch(/^Updated /);
    const before = reportRequests().length;
    await userEvent.click(screen.getByTestId('report-refresh'));
    await screen.findByTestId('card-today');
    expect(reportRequests().length).toBe(before * 2);
  });

  it('shows no least-sold list that would repeat the top one', async () => {
    signedIn();
    const few = ITEMS.slice(0, 3);
    mockState.store.apiFetch.mockImplementation((input: string) => {
      const url = new URL(input, 'http://web.test');
      return Promise.resolve(
        Response.json(
          url.pathname === '/api/v1/reports/sales/items'
            ? { currency: 'EUR', data: few }
            : (RESPONSES[url.pathname] ?? { data: [] }),
        ),
      );
    });
    render(<SalesReport />);
    expect(await screen.findByTestId('items-all-listed')).toBeTruthy();
    expect(screen.queryByTestId('table-reports.items.least')).toBeNull();
  });

  it('names products and tables that are gone instead of dropping them', async () => {
    signedIn();
    mockState.store.apiFetch.mockImplementation((input: string) => {
      const url = new URL(input, 'http://web.test');
      return Promise.resolve(
        Response.json(
          url.pathname === '/api/v1/reports/sales/items'
            ? { currency: 'EUR', data: [{ ...ITEMS[1], name: null, categoryName: null }] }
            : (RESPONSES[url.pathname] ?? { data: [] }),
        ),
      );
    });
    render(<SalesReport />);
    const top = await screen.findByTestId('table-reports.items.top');
    expect(within(top).getAllByRole('row')[1]!.textContent).toContain('No longer on the menu');
  });

  it('says what is wrong with a custom period', async () => {
    signedIn();
    for (const [search, text] of [
      ['period=custom', 'Choose the first day.'],
      ['period=custom&from=2026-01-01', 'Choose the last day.'],
      ['period=custom&from=2026-02-01&to=2026-01-01', 'The first day is after the last day.'],
      ['period=custom&from=2024-01-01&to=2026-01-01', 'Choose at most 366 days.'],
    ] as const) {
      mockState.search = search;
      render(<SalesReport />);
      expect((await screen.findByTestId('report-period-invalid')).textContent).toBe(text);
      cleanup();
    }
    expect(reportRequests()).toEqual([]);
  });

  it('starts a custom period from the days shown so far', async () => {
    signedIn();
    mockState.search = 'period=last7';
    render(<SalesReport />);
    await screen.findByTestId('card-today');
    await userEvent.selectOptions(screen.getByTestId('report-period'), 'custom');
    expect(mockState.router.replace).toHaveBeenCalledWith(
      '/reports?period=custom&from=2026-12-09&to=2026-12-15',
    );
  });
});

describe('access', () => {
  it('shows nothing without the key or the module, and loads nothing', () => {
    signedIn('waiter');
    render(<SalesReport />);
    expect(screen.getByTestId('no-access')).toBeTruthy();
    cleanup();
    signedIn('owner', ['reports', 'inventory']);
    render(<SalesReport />);
    expect(screen.getByTestId('no-access')).toBeTruthy();
    cleanup();
    signedIn('owner', ['pos']);
    render(<TablesReport />);
    expect(screen.getByTestId('no-access')).toBeTruthy();
    expect(reportRequests()).toEqual([]);
  });

  it('goes to the first tab someone may open', () => {
    signedIn('owner', ['reports', 'reservations']);
    render(<SalesReport />);
    expect(mockState.router.replace).toHaveBeenCalledWith('/reports/reservations');
    expect(reportRequests()).toEqual([]);
  });

  it('keeps the filters in the tabs', async () => {
    signedIn();
    mockState.search = 'period=today';
    render(<SalesReport />);
    const tab = await screen.findByTestId('report-tables');
    expect(tab.getAttribute('href')).toBe('/reports/tables?period=today');
  });
});

describe('tables and reservations', () => {
  it('shows table times and open tables with their location', async () => {
    signedIn();
    mockState.pathname = '/reports/tables';
    render(<TablesReport />);
    expect((await screen.findByTestId('figure-tables.averageMinutes')).textContent).toContain(
      '1 h 5 min',
    );
    expect(screen.getByTestId('figure-tables.open').textContent).toContain('1');
    const open = screen.getByTestId('table-reports.tables.openTitle');
    expect(within(open).getAllByRole('row')[1]!.textContent).toBe('NordF220 min');
  });

  it('shows covers, no-shows and turn times; none where there is none', async () => {
    signedIn();
    mockState.pathname = '/reports/reservations';
    render(<ReservationsReport />);
    expect((await screen.findByTestId('figure-reservations.covers')).textContent).toContain('13');
    expect(screen.getByTestId('figure-reservations.noShowRate').textContent).toContain(
      '1 of 4 bookings',
    );
    expect(screen.getByTestId('figure-reservations.turnMinutes').textContent).toContain('None');
    const rows = within(screen.getByTestId('table-reports.reservations.turnTimes')).getAllByRole(
      'row',
    );
    expect(rows.slice(1).map((r) => r.textContent)).toEqual(['1–221 h 15 min', '7+12 h 0 min']);
  });
});

describe('profit report (ADR 0107)', () => {
  const dishRows = () =>
    within(screen.getByTestId('table-reports.profit.dishes'))
      .getAllByRole('row')
      .slice(1)
      .map((r) =>
        within(r)
          .getAllByRole('cell')
          .map((c) => c.textContent),
      );

  it('shows net sales against cost, marks dishes above target in words, and notes uncosted sales', async () => {
    signedIn('owner', [...ALL, 'inventory']);
    mockState.pathname = '/reports/profit';
    render(<ProfitReport />);
    expect(await screen.findByTestId('figure-profit.profit')).toBeTruthy();
    expect(screen.getByTestId('profit-uncosted').textContent).toContain('20.00');
    const rows = dishRows();
    expect(rows.map((r) => r[0])).toEqual(['Soup', 'Cola', 'No longer on the menu']);
    expect(rows[0]!.at(-1)).toBe('Above target food cost');
    expect(rows[1]!.at(-1)).toBe('');
    expect(rows[2]!.at(-1)).toBe('No recorded cost');
    expect(requests.some((u) => u.pathname === '/api/v1/reports/profit/places')).toBe(true);
  });

  it('sorts dishes by food cost, those without a cost last', async () => {
    signedIn('owner', [...ALL, 'inventory']);
    mockState.pathname = '/reports/profit';
    render(<ProfitReport />);
    await screen.findByTestId('table-reports.profit.dishes');
    fireEvent.change(screen.getByTestId('profit-sort'), { target: { value: 'costPercent' } });
    expect(dishRows().map((r) => r[0])).toEqual(['Soup', 'Cola', 'No longer on the menu']);
  });

  it('is a tab only with inventory and the profit permission', async () => {
    signedIn('owner', ALL);
    render(<SalesReport />);
    await screen.findByTestId('report-tables');
    expect(screen.queryByTestId('report-profit')).toBeNull();
    cleanup();
    signedIn('owner', [...ALL, 'inventory']);
    render(<SalesReport />);
    expect(await screen.findByTestId('report-profit')).toBeTruthy();
    cleanup();
    mockState.session = sessionFixture({
      activeFeatures: [...ALL, 'inventory'],
      activePermissions: [...systemRolePermissions('owner')].filter(
        (k) => k !== 'reports.profit.read',
      ),
    });
    render(<SalesReport />);
    await screen.findByTestId('report-tables');
    expect(screen.queryByTestId('report-profit')).toBeNull();
  });
});

describe('tip report (ADR 0108)', () => {
  const open = () => {
    mockState.pathname = '/reports/tips';
    render(<TipsReport />);
  };

  it('shows tips per person and day, cash and card apart', async () => {
    signedIn('manager');
    open();
    expect((await screen.findByTestId('figure-tips.total')).textContent).toContain('5.50');
    expect(screen.getByTestId('figure-tips.card').textContent).toContain('2.00');
    const people = within(screen.getByTestId('table-reports.tips.people')).getAllByRole('row');
    expect(people).toHaveLength(3);
    expect(people[1]!.textContent).toContain('Ana');
    expect(people[2]!.textContent).toContain('Former or unnamed member');
    const days = within(screen.getByTestId('table-reports.tips.days')).getAllByRole('row');
    expect(days).toHaveLength(2);
    expect(requests.some((u) => u.pathname === '/api/v1/reports/tips/places')).toBe(true);
  });

  it('says so when there were no tips', async () => {
    signedIn();
    const impl = mockState.store.apiFetch.getMockImplementation()!;
    mockState.store.apiFetch.mockImplementation((input: string) =>
      input.startsWith('/api/v1/reports/tips?')
        ? Promise.resolve(
            Response.json({
              currency: 'EUR',
              totals: { total: '0.00', cash: '0.00', card: '0.00', count: 0 },
              people: [],
              days: [],
            }),
          )
        : impl(input),
    );
    open();
    const people = await screen.findByTestId('table-reports.tips.people');
    expect(people.textContent).toContain('Nothing in this period.');
  });

  it('is a tab only with the tips permission', async () => {
    signedIn();
    render(<SalesReport />);
    expect(await screen.findByTestId('report-tips')).toBeTruthy();
    cleanup();
    mockState.session = sessionFixture({
      activeFeatures: ALL,
      activePermissions: [...systemRolePermissions('owner')].filter(
        (k) => k !== 'reports.tips.read',
      ),
    });
    render(<SalesReport />);
    await screen.findByTestId('report-tables');
    expect(screen.queryByTestId('report-tips')).toBeNull();
  });
});

describe('cancellations and discounts report (ADR 0111)', () => {
  const rows = () =>
    within(screen.getByTestId('table-reports.corrections.entries'))
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.textContent);
  const open = () => {
    mockState.pathname = '/reports/corrections';
    render(<CorrectionsReport />);
  };

  it('shows the sums, each person, and every entry with its reason', async () => {
    signedIn('manager');
    open();
    expect((await screen.findByTestId('figure-corrections.unpaid')).textContent).toContain(
      '€75.10',
    );
    const people = within(screen.getByTestId('table-reports.corrections.people'));
    expect(people.getAllByRole('row')).toHaveLength(3);
    const [unpaid, item, discount] = rows();
    expect(unpaid).toContain('Entered twice');
    expect(unpaid).toContain('18:00');
    expect(item).toContain('2 × Soup');
    expect(item).toContain('No reason given');
    expect(discount).toContain('Whole order');
    expect(discount).toContain('Former or unnamed member');
  });

  it('narrows the list by kind and person', async () => {
    signedIn();
    open();
    await userEvent.selectOptions(await screen.findByTestId('corrections-person'), 'Ana');
    expect(rows()).toHaveLength(2);
    await userEvent.selectOptions(screen.getByTestId('corrections-kind'), 'item');
    expect(rows()).toHaveLength(1);
    await userEvent.selectOptions(screen.getByTestId('corrections-kind'), 'refund');
    expect(screen.getByTestId('table-reports.corrections.entries').textContent).toContain(
      'Nothing in this period.',
    );
  });

  it('is no tab for a waiter', () => {
    signedIn('waiter');
    open();
    expect(screen.queryByTestId('report-corrections')).toBeNull();
  });
});
