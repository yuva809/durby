// @vitest-environment jsdom
import { type Closing, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { FiscalExports } from '../settings/fiscal-export';
import { ClosingReceipt } from './closing-receipt';
import { MoneyProvider } from './money';
import { CloseDayDialog } from './till-closings';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());

const id = (n: number) => `0190a000-0000-7000-8000-0000000092${String(n).padStart(2, '0')}`;
const LOCATION = id(1);

beforeEach(() => {
  resetMocks();
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions('owner')],
    activeFeatures: ['pos'],
  });
});
afterEach(cleanup);

const CLOSING: Closing = {
  id: id(2),
  locationId: LOCATION,
  number: 3,
  businessDate: '2026-12-03',
  state: 'uploaded',
  lastError: null,
  totals: {
    gross: '17.60',
    byTaxRate: [
      { taxRate: '7.00', gross: '13.80' },
      { taxRate: '19.00', gross: '3.80' },
    ],
    cash: '10.00',
    card: '7.60',
    cashIn: '0.00',
    cashOut: '20.00',
    stornoGross: '-17.60',
    refundGross: '0.00',
    tips: '0.00',
    vouchersSold: '0.00',
    vouchersRedeemed: '0.00',
    voucherSaleCount: 0,
    receiptCount: 2,
    stornoCount: 1,
    refundCount: 0,
    trainingCount: 1,
    firstReceipt: 'RE-2026-000001',
    lastReceipt: 'RE-2026-000003',
    from: null,
    to: '2026-12-03T22:00:00.000Z',
  },
  operatorName: 'Bistro GmbH',
  locationName: 'Mitte',
  operatorAddress: 'Hauptstraße 1, 10115 Berlin',
  tssSerial: 'a1b2c3',
  clientSerial: 'durby-till-1',
  timeZone: 'Europe/Berlin',
  createdAt: '2026-12-03T22:00:00.000Z',
};

type Write = { path: string; body: unknown };
function api(answers: Record<string, unknown>) {
  const writes: Write[] = [];
  mockState.store.apiFetch.mockImplementation((input: string, init?: RequestInit) => {
    const path = input.replace(/\?.*$/, '');
    if (init?.method && init.method !== 'GET') {
      writes.push({ path, body: init.body ? JSON.parse(init.body as string) : null });
    }
    return Promise.resolve(Response.json(answers[path] ?? { data: [] }, { status: 200 }));
  });
  return writes;
}

describe('daily closing (ADR 0092)', () => {
  it('closes the day after confirming and prints the Z-Bon', async () => {
    const writes = api({ '/api/v1/fiscal/closings': CLOSING });
    render(
      <MoneyProvider>
        <CloseDayDialog locationId={LOCATION} />
      </MoneyProvider>,
    );
    await userEvent.click(screen.getByTestId('till-close-day'));
    await userEvent.click(await screen.findByTestId('form-save'));
    expect(await screen.findByTestId('printed-closing')).toBeTruthy();
    expect(writes).toContainEqual({
      path: '/api/v1/fiscal/closings',
      body: { locationId: LOCATION },
    });
  });

  it('prints totals, stornos, cash out and the receipt range on the Z-Bon', () => {
    render(
      <MoneyProvider>
        <ClosingReceipt closing={CLOSING} />
      </MoneyProvider>,
    );
    const text = screen.getByTestId('closing-receipt').textContent ?? '';
    for (const part of ['Z-Bon 3', '2026-12-03', 'RE-2026-000001', 'RE-2026-000003', 'a1b2c3'])
      expect(text).toContain(part);
    expect(screen.getByTestId('closing-gross').textContent).toMatch(/17[.,]60/);
  });

  it('requests a DSFinV-K export for a date range', async () => {
    const writes = api({
      '/api/v1/fiscal/exports': {
        id: id(3),
        locationId: LOCATION,
        from: '2026-01-01',
        to: '2026-12-03',
        state: 'pending',
        lastError: null,
        createdAt: '2026-12-03T22:00:00.000Z',
      },
    });
    render(<FiscalExports locationId={LOCATION} />);
    const from = screen.getByTestId('fiscal-export-from');
    await userEvent.clear(from);
    await userEvent.type(from, '2026-01-01');
    const to = screen.getByTestId('fiscal-export-to');
    await userEvent.clear(to);
    await userEvent.type(to, '2026-12-03');
    await userEvent.click(screen.getByTestId('fiscal-export-request'));
    await vi.waitFor(() =>
      expect(writes).toContainEqual({
        path: '/api/v1/fiscal/exports',
        body: { locationId: LOCATION, from: '2026-01-01', to: '2026-12-03' },
      }),
    );
  });
});
