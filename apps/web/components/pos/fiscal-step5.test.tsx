// @vitest-environment jsdom
import { type GuestCheck, type Receipt, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { FiscalReceipt } from './fiscal-receipt';
import { MoneyProvider } from './money';
import { PayCheck } from './pay-check';
import { SellVoucherDialog } from './till-receipts';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());

const id = (n: number) => `0190a000-0000-7000-8000-0000000095${String(n).padStart(2, '0')}`;
const LOCATION = id(1);

beforeEach(() => {
  resetMocks();
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions('owner')],
    activeFeatures: ['pos'],
  });
});
afterEach(cleanup);

const VOUCHER_SALE: Receipt = {
  id: id(2),
  number: 'RE-2026-000010',
  guestCheckNumber: null,
  kind: 'voucher_sale',
  training: false,
  cancels: null,
  reason: null,
  cancelledBy: null,
  refunds: null,
  refundedBy: [],
  tip: '0.00',
  voucherSale: { code: 'GS-ABCD-EFGH', expiresAt: '2030-01-01T00:00:00.000Z' },
  cashGiven: null,
  change: null,
  vouchers: [],
  locationId: LOCATION,
  operatorName: 'Bistro GmbH',
  locationName: 'Mitte',
  operatorAddress: 'Hauptstraße 1, 10115 Berlin',
  timeZone: 'Europe/Berlin',
  createdAt: '2026-12-04T12:00:00.000Z',
  gross: '50.00',
  byTaxRate: [],
  items: [],
  payments: [{ method: 'cash', amount: '50.00' }],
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

describe('multi-purpose vouchers (ADR 0095)', () => {
  it('sells a voucher and prints it with its code', async () => {
    const writes = api({ '/api/v1/fiscal/vouchers': VOUCHER_SALE });
    render(
      <MoneyProvider>
        <SellVoucherDialog locationId={LOCATION} />
      </MoneyProvider>,
    );
    await userEvent.click(screen.getByTestId('till-voucher-sell'));
    await userEvent.type(await screen.findByTestId('till-voucher-amount'), '50');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(await screen.findByTestId('printed-receipt')).toBeTruthy();
    expect(writes).toContainEqual({
      path: '/api/v1/fiscal/vouchers',
      body: {
        locationId: LOCATION,
        amount: '50.00',
        payments: [{ method: 'cash', amount: '50.00' }],
      },
    });
    expect(screen.getByTestId('fiscal-receipt-voucher-sale').textContent).toContain('GS-ABCD-EFGH');
  });

  it('prints the voucher sold, without a guest check line', () => {
    render(
      <MoneyProvider>
        <FiscalReceipt receipt={VOUCHER_SALE} />
      </MoneyProvider>,
    );
    expect(screen.getByTestId('fiscal-receipt-voucher-sale').textContent).toContain('GS-ABCD-EFGH');
    expect(screen.queryByTestId('fiscal-receipt-check')).toBeNull();
  });

  it('prints the vouchers spent on a sale with what is left', () => {
    render(
      <MoneyProvider>
        <FiscalReceipt
          receipt={{
            ...VOUCHER_SALE,
            kind: 'sale',
            guestCheckNumber: 'CHK-2026-000007',
            voucherSale: null,
            vouchers: [{ code: 'GS-ABCD-EFGH', amount: '10.00', balanceAfter: '40.00' }],
            gross: '17.60',
            payments: [{ method: 'cash', amount: '7.60' }],
          }}
        />
      </MoneyProvider>,
    );
    const line = screen.getByTestId('fiscal-receipt-voucher');
    expect(line.textContent).toContain('GS-ABCD-EFGH');
    expect(line.textContent).toContain('40.00');
  });

  it('pays part of a check with a voucher: looks it up, applies it, cash pays the rest', async () => {
    const check = {
      id: id(6),
      number: 'CHK-2026-000007',
      billId: id(7),
      locationId: LOCATION,
      shareIndex: null,
      shareCount: null,
      createdAt: '2026-12-04T12:30:00.000Z',
      cancelled: false,
      cancelledAt: null,
      orders: [],
      lines: [],
      totals: { itemCount: 1, gross: '17.60', byTaxRate: [] },
    } satisfies GuestCheck;
    const writes = api({
      '/api/v1/fiscal/vouchers/GS-ABCD-EFGH': {
        code: 'GS-ABCD-EFGH',
        amount: '50.00',
        balance: '10.00',
        expiresAt: '2030-01-01T00:00:00.000Z',
        usable: true,
      },
      '/api/v1/fiscal/checkout': { ...VOUCHER_SALE, kind: 'sale', voucherSale: null },
    });
    render(<PayCheck check={check} onPrint={vi.fn()} />);
    await userEvent.type(screen.getByTestId('pay-voucher-code'), 'GS-ABCD-EFGH');
    await userEvent.click(screen.getByTestId('pay-voucher-apply'));
    expect(await screen.findByTestId('pay-voucher')).toBeTruthy();
    await userEvent.click(screen.getByTestId('pay-method-cash'));
    expect(screen.getByTestId<HTMLInputElement>('pay-amount').value).toBe('7.60');
    await userEvent.click(screen.getByTestId('pay-submit'));
    expect(writes[0]!.body).toEqual({
      guestCheckId: check.id,
      payments: [{ method: 'cash', amount: '7.60' }],
      vouchers: [{ code: 'GS-ABCD-EFGH', amount: '10.00' }],
    });
  });

  it('asks for no method when the voucher pays for everything', async () => {
    const check = {
      id: id(6),
      number: 'CHK-2026-000007',
      billId: id(7),
      locationId: LOCATION,
      shareIndex: null,
      shareCount: null,
      createdAt: '2026-12-04T12:30:00.000Z',
      cancelled: false,
      cancelledAt: null,
      orders: [],
      lines: [],
      totals: { itemCount: 1, gross: '17.60', byTaxRate: [] },
    } satisfies GuestCheck;
    const writes = api({
      '/api/v1/fiscal/vouchers/GS-ABCD-EFGH': {
        code: 'GS-ABCD-EFGH',
        amount: '50.00',
        balance: '50.00',
        expiresAt: '2030-01-01T00:00:00.000Z',
        usable: true,
      },
      '/api/v1/fiscal/checkout': { ...VOUCHER_SALE, kind: 'sale', voucherSale: null },
    });
    render(<PayCheck check={check} onPrint={vi.fn()} />);
    await userEvent.type(screen.getByTestId('pay-voucher-code'), 'GS-ABCD-EFGH');
    await userEvent.click(screen.getByTestId('pay-voucher-apply'));
    await screen.findByTestId('pay-voucher');
    expect(screen.queryByTestId('pay-method-cash')).toBeNull();
    await userEvent.click(screen.getByTestId('pay-submit'));
    expect(writes[0]!.body).toMatchObject({ payments: [], vouchers: [{ amount: '17.60' }] });
  });

  it('says so when the voucher has nothing left', async () => {
    api({
      '/api/v1/fiscal/vouchers/GS-ABCD-EFGH': {
        code: 'GS-ABCD-EFGH',
        amount: '50.00',
        balance: '0.00',
        expiresAt: '2030-01-01T00:00:00.000Z',
        usable: false,
      },
    });
    render(
      <PayCheck
        check={{
          id: id(6),
          number: 'CHK-1',
          billId: id(7),
          locationId: LOCATION,
          shareIndex: null,
          shareCount: null,
          createdAt: '2026-12-04T12:30:00.000Z',
          cancelled: false,
          cancelledAt: null,
          orders: [],
          lines: [],
          totals: { itemCount: 1, gross: '17.60', byTaxRate: [] },
        }}
        onPrint={vi.fn()}
      />,
    );
    await userEvent.type(screen.getByTestId('pay-voucher-code'), 'GS-ABCD-EFGH');
    await userEvent.click(screen.getByTestId('pay-voucher-apply'));
    expect(await screen.findByTestId('pay-voucher-unusable')).toBeTruthy();
    await userEvent.click(screen.getByTestId('pay-method-cash'));
    expect(screen.getByTestId<HTMLInputElement>('pay-amount').value).toBe('17.60');
  });
});
