// @vitest-environment jsdom
import {
  type RequestsHintsResponse,
  type RequestsOverviewResponse,
  type SystemRole,
  systemRolePermissions,
} from '@durby/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HomePage from '../../app/(app)/page';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());
vi.mock('../theme-provider', () => ({ useNavLayout: () => 'operations' }));
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const id = (n: number) => `0190a000-0000-7000-8000-0000000012${String(n).padStart(2, '0')}`;
const DATA: RequestsOverviewResponse = {
  currency: 'EUR',
  firstOrderOn: '2026-11-23',
  waiting: 1,
  orders: 12,
  previousOrders: 9,
  arrivalHours: 31.2,
  lines: 200,
  linesInFull: 199,
  goods: { value: '1840.50', withoutCost: 3 },
  bucket: 'week',
  trend: [
    { from: '2026-12-21', to: '2026-12-27', orders: 4 },
    { from: '2026-12-28', to: '2027-01-02', orders: 8 },
  ],
  branches: [
    {
      locationId: id(1),
      name: 'Mitte',
      orders: 12,
      previousOrders: 9,
      value: '1840.50',
      quantity: null,
    },
    {
      locationId: id(2),
      name: 'Nord',
      orders: 0,
      previousOrders: 0,
      value: '0.00',
      quantity: null,
    },
  ],
  items: Array.from({ length: 10 }, (_, n) => ({
    itemId: id(10 + n),
    name: `Rice ${n}`,
    unit: 'kg' as const,
    orders: 10 - n,
    quantity: '12.500',
  })),
};

const NO_HINTS: RequestsHintsResponse = {
  quietBranches: [],
  runningOut: { count: 0, items: [] },
  outOfStock: { count: 0, items: [] },
  notOrdered: null,
};
const out = (n: number, quantity: string, daysLeft: number) => ({
  itemId: id(10 + n),
  name: `Rice ${n}`,
  unit: 'kg' as const,
  quantity,
  daysLeft,
});

const NO_DAYS = { unit: 'kg' as const, quantity: '0.000' };

let hints: RequestsHintsResponse;
let data: RequestsOverviewResponse;
let sales: object | null;
let stored: object | undefined;
const calls: { path: string; method: string; body: unknown }[] = [];

function signedIn(role: SystemRole = 'owner', activeFeatures = ['orders', 'inventory']) {
  mockState.session = sessionFixture({
    activeFeatures,
    activePermissions: [...systemRolePermissions(role)],
  });
}
const overviewCalls = () => calls.filter((c) => c.path.includes('/stock-requests/overview'));

beforeEach(() => {
  resetMocks();
  calls.length = 0;
  data = DATA;
  hints = NO_HINTS;
  sales = null;
  stored = undefined;
  mockState.store.apiFetch.mockImplementation((path: string, init?: RequestInit) => {
    const answer = (body: unknown, status = 200) =>
      Promise.resolve(Response.json(body, { status }));
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ path, method: init?.method ?? 'GET', body });
    if (path.includes('/stock-requests/hints')) return answer(hints);
    if (path.includes('/stock-requests/overview')) return answer(data);
    if (path.includes('/reports/overview') && sales) return answer(sales);
    if (init?.method === 'PUT')
      return answer({
        key: path.split('/').at(-1),
        value: (body as { value: unknown }).value,
        source: 'organization',
        dataBound: false,
      });
    if (path.startsWith('/api/v1/settings'))
      return answer({
        data: [
          { key: 'locale', value: 'en', source: 'default', dataBound: false },
          { key: 'timezone', value: 'Europe/Berlin', source: 'default', dataBound: false },
          ...(stored
            ? [
                {
                  key: 'orders.overview',
                  value: stored,
                  source: 'organization',
                  dataBound: false,
                },
              ]
            : []),
        ],
      });
    return answer({ code: 'not_found', message: '' }, 404);
  });
});
afterEach(cleanup);

describe('overview of branch orders (ADR 0112)', () => {
  it('shows the numbers, the weeks, the branches and the products', async () => {
    signedIn();
    render(<HomePage />);
    const figures = await screen.findByTestId('overview-figures');
    expect(figures.textContent).toContain('3 more than in the 30 days before');
    expect(figures.textContent).toContain('€1,840.50');
    expect(figures.textContent).toContain('no purchase price: 3 products');
    expect(figures.textContent).toContain('1.3 days');
    // 199 of 200 is not 100 %.
    expect(figures.textContent).toContain('99%');
    expect(screen.getByTestId('overview-waiting').getAttribute('href')).toBe('/requests?tab=open');
    expect(screen.getByTestId('overview-trend-readout').textContent).toContain('8 orders');
    const [mitte, nord] = screen.getAllByTestId('overview-branches-row');
    expect(mitte!.textContent).toContain('12 orders · €1,840.50');
    expect(nord!.textContent).toBe('Nord0 orders');
    expect(screen.getAllByTestId('overview-items-row')).toHaveLength(8);
    await userEvent.click(screen.getByTestId('overview-items-all'));
    expect(screen.getAllByTestId('overview-items-row')).toHaveLength(10);
  });

  it('follows the period, and the branch and product tapped', async () => {
    signedIn();
    render(<HomePage />);
    await screen.findByTestId('overview-figures');
    await userEvent.click(screen.getByTestId('overview-days-7'));
    await waitFor(() => expect(overviewCalls()).toHaveLength(2));
    const asked = new URLSearchParams(overviewCalls()[1]!.path.split('?')[1]);
    const days = (Date.parse(asked.get('to')!) - Date.parse(asked.get('from')!)) / 86_400_000;
    expect(days).toBe(6);
    await userEvent.click(screen.getAllByTestId('overview-branches-row')[0]!);
    await waitFor(() => expect(overviewCalls().at(-1)!.path).toContain(`locationId=${id(1)}`));
    data = { ...DATA, branches: [{ ...DATA.branches[0]!, quantity: '7.000' }] };
    await userEvent.click(screen.getAllByTestId('overview-items-row')[1]!);
    await waitFor(() => expect(overviewCalls().at(-1)!.path).toContain(`itemId=${id(11)}`));
    await waitFor(() =>
      expect(screen.getByTestId('overview-branches-row').textContent).toContain('7 kg'),
    );
    expect(screen.getByTestId('overview-item-filter').textContent).toContain('Rice 1');
    await userEvent.click(screen.getByTestId('overview-branch-filter'));
    await waitFor(() => expect(overviewCalls().at(-1)!.path).not.toContain('locationId'));
  });

  it('opens as the organization set it, and saves a change', async () => {
    signedIn();
    stored = { days: 90, hidden: ['trend'] };
    render(<HomePage />);
    await screen.findByTestId('overview-figures');
    expect(screen.queryByTestId('overview-trend')).toBeNull();
    expect(screen.getByTestId('overview-days-90').getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(screen.getByTestId('overview-customize'));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByTestId('overview-block-trend'));
    await userEvent.click(within(dialog).getByTestId('overview-block-items'));
    await userEvent.selectOptions(within(dialog).getByTestId('overview-start-days'), '7');
    await userEvent.click(within(dialog).getByTestId('form-save'));
    await waitFor(() => expect(screen.queryByTestId('overview-items')).toBeNull());
    expect(screen.getByTestId('overview-trend')).toBeTruthy();
    expect(calls.find((c) => c.method === 'PUT')).toMatchObject({
      path: '/api/v1/settings/orders.overview',
      body: { value: { days: 7, hidden: ['items'] } },
    });
  });

  it('leaves the value out for who sees no prices, and says when there is nothing yet', async () => {
    signedIn();
    data = { ...DATA, goods: null, branches: DATA.branches.map((b) => ({ ...b, value: null })) };
    const { unmount } = render(<HomePage />);
    expect((await screen.findByTestId('overview-figures')).textContent).not.toContain('€');
    unmount();
    data = { ...DATA, firstOrderOn: null };
    render(<HomePage />);
    expect(await screen.findByTestId('requests-overview-none')).toBeTruthy();
  });

  it('takes the place of a sales overview without sales, and comes below one with sales', async () => {
    signedIn('owner', ['orders', 'inventory', 'reports', 'pos']);
    const today = {
      gross: '0.00',
      items: 0,
      orders: 0,
      averageOrder: null,
      openTables: 0,
      changePercent: null,
    };
    sales = {
      currency: 'EUR',
      asOf: '2027-01-02T10:00:00.000Z',
      hasData: false,
      total: { today, yesterday: { gross: '0.00', orders: 0, normal: null, leftOut: 0 } },
      locations: [
        {
          locationId: id(1),
          name: 'Mitte',
          today,
          yesterday: { day: '2027-01-01', gross: '0.00', orders: 0, normal: null },
        },
      ],
    };
    const { unmount } = render(<HomePage />);
    await screen.findByTestId('overview-figures');
    expect(screen.queryByTestId('overview')).toBeNull();
    unmount();
    sales = { ...sales, hasData: true };
    render(<HomePage />);
    await screen.findByTestId('overview-figures');
    expect(screen.getByTestId('overview-today')).toBeTruthy();
    expect(screen.getByText('Branch orders', { selector: 'h2' })).toBeTruthy();
  });

  it('is not for people who do not approve requests', async () => {
    signedIn('warehouse');
    render(<HomePage />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(overviewCalls()).toHaveLength(0);
  });

  it('says what needs a look, and a tap shows that branch or product (ADR 0113)', async () => {
    signedIn();
    hints = {
      quietBranches: [{ locationId: id(2), name: 'Nord', daysSince: 12, usualDays: 4 }],
      runningOut: {
        count: 30,
        items: [
          out(1, '0.500', 0),
          out(2, '3.000', 1),
          ...[3, 4, 5, 6].map((n) => out(n, '12.000', n)),
        ],
      },
      outOfStock: {
        count: 25,
        items: [{ ...NO_DAYS, itemId: id(10), name: 'Rice 0', times: 6 }],
      },
      notOrdered: {
        days: 30,
        count: 38,
        value: '912.40',
        currency: 'EUR',
        items: [{ itemId: id(40), name: 'Tamarind', unit: 'box', quantity: '4.000' }],
      },
    };
    render(<HomePage />);
    const texts = (await screen.findAllByTestId('overview-hint')).map((h) => h.textContent);
    // What can still be helped first, then the branch; what is gone is one line.
    expect(texts).toEqual([
      'Rice 1 lasts less than a day (0.5 kg left).',
      'Rice 2 lasts about 1 more day (3 kg left).',
      'Rice 3 lasts about 3 more days (12 kg left).',
      'Rice 4 lasts about 4 more days (12 kg left).',
      'Rice 5 lasts about 5 more days (12 kg left).',
      'Nord has not ordered for 12 days. Usually it orders every 4 days.',
    ]);
    await userEvent.click(screen.getByTestId('overview-hints-all'));
    expect(screen.getAllByTestId('overview-hint')).toHaveLength(7);
    expect(screen.getByText('24 more products run out soon. See Inventory.')).toBeTruthy();
    const gone = screen.getByTestId('overview-out-of-stock');
    expect(gone.textContent).toContain('25 products that went out in the last 4 weeks');
    await userEvent.click(screen.getByTestId('overview-out-of-stock-show'));
    expect(screen.getByTestId('overview-out-of-stock-row').textContent).toBe('Rice 0sent 6 times');
    expect(screen.getByTestId('overview-not-ordered').textContent).toContain(
      '38 products in stock, worth €912.40 at purchase cost',
    );
    await userEvent.click(screen.getByTestId('overview-not-ordered-show'));
    expect(screen.getByTestId('overview-not-ordered').textContent).toContain('Tamarind4 box');
    await userEvent.click(screen.getAllByTestId('overview-hint').at(-1)!);
    expect(screen.getByTestId('overview-branch-filter').textContent).toContain('Nord');
    await userEvent.click(screen.getByTestId('overview-out-of-stock-row'));
    await waitFor(() => expect(overviewCalls().at(-1)!.path).toContain(`itemId=${id(10)}`));
  });

  it('says so when nothing stands out, and lets the organization set the limits', async () => {
    signedIn();
    render(<HomePage />);
    expect(await screen.findByText('Nothing stands out right now.')).toBeTruthy();
    await userEvent.click(screen.getByTestId('overview-customize'));
    const field = await screen.findByTestId('overview-limit-orders.runsOutDays');
    await userEvent.clear(field);
    await userEvent.type(field, '99');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(screen.getByRole('alert').textContent).toContain('from 1 to 60');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    await userEvent.clear(field);
    await userEvent.type(field, '10');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Only what changed, and the hints are read again.
    expect(calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
      ['/api/v1/settings/orders.overview', { value: { days: 30, hidden: [] } }],
      ['/api/v1/settings/orders.runsOutDays', { value: 10 }],
    ]);
    await waitFor(() =>
      expect(calls.filter((c) => c.path.endsWith('/stock-requests/hints'))).toHaveLength(2),
    );
  });
});
