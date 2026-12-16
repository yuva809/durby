// @vitest-environment jsdom
import { type StockCount, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { StockCountPage, StockCountsPage } from './stock-counts-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());
// The camera reads one code at once (ADR 0088); the lookup stays real.
vi.mock('../../lib/inventory/barcode', async (original) => ({
  ...(await original<typeof import('../../lib/inventory/barcode')>()),
  startReader: (_video: HTMLVideoElement, onCode: (code: string) => void) => {
    setTimeout(() => onCode('14006381333938'), 0);
    return Promise.resolve({ engine: 'native', stop: () => undefined });
  },
}));

beforeEach(resetMocks);
afterEach(cleanup);

const id = (n: number) => `0190a000-0000-7000-8000-0000000061${String(n).padStart(2, '0')}`;
const line = (itemId: string, itemName: string, extra: Partial<StockCount['lines'][number]>) => ({
  itemId,
  itemName,
  sku: null,
  unit: 'kg' as const,
  categoryId: null,
  packCount: null,
  expected: '10.000',
  counted: null,
  difference: null,
  differenceValue: null,
  countedAt: null,
  ...extra,
});

function count(status: StockCount['status'] = 'open'): StockCount {
  return {
    id: id(1),
    number: 'CNT-2026-000001',
    warehouseId: id(2),
    warehouseName: 'Main',
    status,
    note: null,
    lineCount: 2,
    countedCount: status === 'open' ? 0 : 2,
    createdAt: '2026-11-30T10:00:00.000Z',
    createdBy: 'Mia',
    submittedAt: null,
    decidedAt: null,
    categoryIds: [],
    adjustmentDocumentId: status === 'approved' ? id(9) : null,
    adjustmentNumber: status === 'approved' ? 'ADJ-2026-000004' : null,
    totalDifferenceValue: status === 'open' ? '0.00' : '-7.50',
    lines:
      status === 'open'
        ? [
            line(id(3), 'Cola', { unit: 'pc', packCount: 12, expected: '30.000' }),
            line(id(4), 'Tomatoes', {}),
          ]
        : [
            line(id(3), 'Cola', {
              unit: 'pc',
              packCount: 12,
              expected: '30.000',
              counted: '27.000',
              difference: '-3.000',
              differenceValue: '-1.50',
            }),
            line(id(4), 'Tomatoes', {
              counted: '7.000',
              difference: '-3.000',
              differenceValue: '-6.00',
            }),
          ],
  };
}

function api(start: StockCount) {
  let current = start;
  const writes: { method: string; path: string; body: unknown }[] = [];
  mockState.store.apiFetch.mockImplementation((input: string, init?: RequestInit) => {
    const [path] = input.split('?');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const body: unknown = init?.body ? JSON.parse(init.body as string) : undefined;
      writes.push({ method, path: path!, body });
      if (path!.endsWith('/approve')) current = count('approved');
      return Promise.resolve(
        Response.json(current, { status: path === '/api/v1/inventory/counts' ? 201 : 200 }),
      );
    }
    if (path === '/api/v1/inventory/barcodes/14006381333938') {
      return Promise.resolve(Response.json({ itemId: id(3), itemName: 'Cola', case: true }));
    }
    if (path!.startsWith('/api/v1/inventory/barcodes/')) {
      return Promise.resolve(
        Response.json({ code: 'inventory.barcode_not_found', message: 'x' }, { status: 404 }),
      );
    }
    if (path === `/api/v1/inventory/counts/${current.id}`)
      return Promise.resolve(Response.json(current));
    const {
      lines: _l,
      categoryIds: _c,
      adjustmentDocumentId: _a,
      adjustmentNumber: _n,
      totalDifferenceValue: _t,
      ...summary
    } = current;
    void [_l, _c, _a, _n, _t];
    const answers: Record<string, unknown> = {
      '/api/v1/inventory/counts': { data: [summary] },
      '/api/v1/inventory/warehouses': {
        data: [
          {
            id: id(2),
            locationId: id(5),
            name: 'Main',
            sortOrder: 0,
            suppliesStation: null,
            isTransit: false,
            archivedAt: null,
          },
        ],
      },
    };
    return Promise.resolve(Response.json(answers[path!] ?? { data: [] }));
  });
  return writes;
}

function signedIn() {
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions('owner')],
    activeFeatures: ['inventory'],
  });
}

describe('/inventory/counts', () => {
  it('lists counts and starts one for the chosen warehouse', async () => {
    signedIn();
    const writes = api(count());
    render(<StockCountsPage />);
    expect(await screen.findByText('CNT-2026-000001')).toBeTruthy();
    await userEvent.click(screen.getByTestId('count-start'));
    expect(writes).toContainEqual({
      method: 'POST',
      path: '/api/v1/inventory/counts',
      body: { warehouseId: id(2) },
    });
  });

  it('counts packs and loose pieces, hiding what is expected', async () => {
    signedIn();
    const writes = api(count());
    render(<StockCountPage id={id(1)} />);
    const cola = await screen.findByTestId('count-line-Cola');
    expect(cola.textContent).not.toContain('30');
    await userEvent.type(within(cola).getByLabelText('Cola: packs of 12'), '2');
    await userEvent.type(within(cola).getByLabelText('Cola: loose, in pc'), '3');
    await userEvent.tab();
    expect(writes.at(-1)).toEqual({
      method: 'PUT',
      path: `/api/v1/inventory/counts/${id(1)}/lines/${id(3)}`,
      body: { quantity: '3', packs: 2 },
    });
    const tomatoes = screen.getByTestId('count-line-Tomatoes');
    expect(within(tomatoes).queryByLabelText(/packs of/)).toBeNull();
  });

  it('shows the variance report of a submitted count and approves it', async () => {
    signedIn();
    const writes = api(count('submitted'));
    render(<StockCountPage id={id(1)} />);
    const report = await screen.findByTestId('count-report');
    const rows = within(report).getAllByRole('row');
    // Largest value first.
    expect(rows[1]!.textContent).toContain('Tomatoes');
    expect(rows[1]!.textContent).toContain('−3');
    await userEvent.click(screen.getByTestId('count-approve'));
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Approve and book',
      }),
    );
    expect(writes.at(-1)).toMatchObject({
      method: 'POST',
      path: `/api/v1/inventory/counts/${id(1)}/approve`,
    });
    expect(await screen.findByText('Booked as adjustment ADJ-2026-000004.')).toBeTruthy();
  });

  it('jumps to a scanned case code’s packs; a scanner typing into the search does the same', async () => {
    signedIn();
    api(count());
    const stop = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop }] }) },
    });
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    render(<StockCountPage id={id(1)} />);
    await screen.findByTestId('count-line-Cola');
    await userEvent.click(screen.getByTestId('scan-barcode'));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Cola: packs of 12'),
    );
    expect(stop).toHaveBeenCalled();
    // Hardware scanner: the code typed into the search and Enter.
    const search = screen.getByTestId('count-search');
    await userEvent.type(search, '0000000000{Enter}');
    expect(await screen.findByText('No item has this barcode.')).toBeTruthy();
  });

  it('says to type the code when there is no camera', async () => {
    signedIn();
    api(count());
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(new Error('NotAllowedError')) },
    });
    render(<StockCountPage id={id(1)} />);
    await screen.findByTestId('count-line-Cola');
    await userEvent.click(screen.getByTestId('scan-barcode'));
    expect((await screen.findByTestId('scan-failed')).textContent).toMatch(/Type the code/);
  });
});
