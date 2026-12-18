// @vitest-environment jsdom
import { type Receipt, type ReceiptSummary, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { FiscalReceipt } from './fiscal-receipt';
import { MoneyProvider } from './money';
import { PayCheck } from './pay-check';
import { CashMovementDialog, TillReceipts } from './till-receipts';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());

const id = (n: number) => `0190a000-0000-7000-8000-0000000091${String(n).padStart(2, '0')}`;
const LOCATION = id(1);

beforeEach(() => {
  resetMocks();
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions('owner')],
    activeFeatures: ['pos'],
  });
});
afterEach(cleanup);

const SALE: ReceiptSummary = {
  id: id(2),
  number: 'RE-2026-000001',
  kind: 'sale',
  training: false,
  guestCheckNumber: 'CHK-2026-000007',
  gross: '17.60',
  createdAt: '2026-12-03T12:00:00.000Z',
  cancelledBy: null,
  refunded: '0.00',
};

const STORNO: Receipt = {
  id: id(3),
  number: 'RE-2026-000002',
  guestCheckNumber: 'CHK-2026-000007',
  kind: 'cancellation',
  training: false,
  cancels: 'RE-2026-000001',
  reason: 'Wrong table',
  cancelledBy: null,
  refunds: null,
  refundedBy: [],
  tip: '0.00',
  voucherSale: null,
  cashGiven: null,
  change: null,
  vouchers: [],
  locationId: LOCATION,
  operatorName: 'Bistro GmbH',
  locationName: 'Mitte',
  operatorAddress: 'Hauptstraße 1, 10115 Berlin',
  timeZone: 'Europe/Berlin',
  createdAt: '2026-12-03T12:05:00.000Z',
  gross: '-17.60',
  byTaxRate: [{ taxRate: '7.00', gross: '-17.60', net: '-16.45', tax: '-1.15' }],
  items: [],
  payments: [{ method: 'cash', amount: '-17.60' }],
  tse: null,
  tseFailed: true,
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

describe('till receipts (ADR 0091)', () => {
  it('cancels a sale with a reason and prints the storno', async () => {
    const writes = api({
      '/api/v1/fiscal/receipts': { data: [SALE] },
      [`/api/v1/fiscal/receipts/${SALE.id}/cancel`]: STORNO,
    });
    render(
      <MoneyProvider>
        <TillReceipts locationId={LOCATION} />
      </MoneyProvider>,
    );
    const row = await screen.findByTestId('till-receipt');
    await userEvent.click(within(row).getByTestId('till-receipt-cancel'));
    await userEvent.type(await screen.findByTestId('till-receipt-reason'), 'Wrong table');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(await screen.findByTestId('printed-receipt')).toBeTruthy();
    expect(writes).toContainEqual({
      path: `/api/v1/fiscal/receipts/${SALE.id}/cancel`,
      body: { reason: 'Wrong table' },
    });
    expect(screen.getByTestId('fiscal-receipt-storno').textContent).toContain('RE-2026-000001');
  });

  it('offers no storno for a cancelled sale or a storno', async () => {
    api({
      '/api/v1/fiscal/receipts': {
        data: [
          { ...SALE, id: id(4), number: 'RE-2026-000002', kind: 'cancellation', gross: '-17.60' },
          { ...SALE, cancelledBy: 'RE-2026-000002' },
        ],
      },
    });
    render(
      <MoneyProvider>
        <TillReceipts locationId={LOCATION} />
      </MoneyProvider>,
    );
    expect(await screen.findAllByTestId('till-receipt')).toHaveLength(2);
    expect(screen.queryByTestId('till-receipt-cancel')).toBeNull();
  });

  it('books cash out with a reason', async () => {
    const writes = api({});
    render(<CashMovementDialog locationId={LOCATION} />);
    await userEvent.click(screen.getByTestId('till-cash'));
    await userEvent.selectOptions(await screen.findByTestId('till-cash-direction'), 'out');
    await userEvent.type(screen.getByTestId('till-cash-amount'), '50');
    await userEvent.type(screen.getByTestId('till-cash-reason'), 'Bank');
    await userEvent.click(screen.getByTestId('form-save'));
    await vi.waitFor(() =>
      expect(writes).toContainEqual({
        path: '/api/v1/fiscal/cash-movements',
        body: { locationId: LOCATION, direction: 'out', amount: '50.00', reason: 'Bank' },
      }),
    );
  });
});

describe('training and storno on the receipt (ADR 0091)', () => {
  it('sends a training checkout', async () => {
    const writes = api({ '/api/v1/fiscal/checkout': { ...STORNO, kind: 'sale', cancels: null } });
    render(
      <PayCheck
        check={{
          id: id(5),
          number: 'CHK-2026-000007',
          billId: id(6),
          locationId: LOCATION,
          shareIndex: null,
          shareCount: null,
          createdAt: '2026-12-03T12:00:00.000Z',
          cancelled: false,
          cancelledAt: null,
          orders: [],
          lines: [],
          totals: { itemCount: 1, gross: '5.00', byTaxRate: [] },
        }}
        onPrint={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByTestId('pay-method-cash'));
    await userEvent.click(screen.getByTestId('pay-training'));
    await userEvent.click(screen.getByTestId('pay-submit'));
    await vi.waitFor(() =>
      expect(writes[0]?.body).toMatchObject({ guestCheckId: id(5), training: true }),
    );
  });

  it('prints TRAINING on a training receipt', () => {
    render(<FiscalReceipt receipt={{ ...STORNO, kind: 'sale', cancels: null, training: true }} />);
    expect(screen.getByTestId('fiscal-receipt-training').textContent).toMatch(/TRAINING/);
    expect(screen.queryByTestId('fiscal-receipt-storno')).toBeNull();
  });
});
