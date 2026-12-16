// @vitest-environment jsdom
import { type GuestCheck, type Receipt, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { FiscalReceipt } from './fiscal-receipt';
import { PayCheck } from './pay-check';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());

beforeEach(() => {
  resetMocks();
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions('cashier')],
    activeFeatures: ['pos'],
  });
});
afterEach(cleanup);

const id = (n: number) => `0190a000-0000-7000-8000-0000000081${String(n).padStart(2, '0')}`;
const CHECK = {
  id: id(1),
  number: 'CHK-2026-000007',
  billId: id(2),
  locationId: id(3),
  shareIndex: null,
  shareCount: null,
  createdAt: '2026-12-02T12:30:00.000Z',
  cancelled: false,
  cancelledAt: null,
  orders: [],
  lines: [],
  totals: {
    itemCount: 3,
    gross: '17.60',
    byTaxRate: [
      { taxRate: '7.00', gross: '13.80', net: '12.90', tax: '0.90' },
      { taxRate: '19.00', gross: '3.80', net: '3.19', tax: '0.61' },
    ],
  },
} satisfies GuestCheck;

const RECEIPT: Receipt = {
  id: id(9),
  number: 'RE-2026-000001',
  guestCheckNumber: CHECK.number,
  kind: 'sale',
  training: false,
  cancels: null,
  reason: null,
  cancelledBy: null,
  refunds: null,
  refundedBy: [],
  tip: '0.00',
  voucherSale: null,
  cashGiven: null,
  change: null,
  vouchers: [],
  locationId: CHECK.locationId,
  operatorName: 'Bistro GmbH',
  locationName: 'Mitte',
  operatorAddress: 'Hauptstraße 1, 10115 Berlin',
  timeZone: 'Europe/Berlin',
  createdAt: '2026-12-02T12:31:00.000Z',
  gross: '17.60',
  byTaxRate: CHECK.totals.byTaxRate,
  items: [{ name: 'Soup', quantity: 2, unitPrice: '6.90', total: '13.80' }],
  payments: [
    { method: 'cash', amount: '10.00' },
    { method: 'card', amount: '7.60' },
  ],
  tse: {
    transactionNumber: 42,
    timeStart: '2026-12-02T12:30:58.000Z',
    timeEnd: '2026-12-02T12:31:00.000Z',
    signatureCounter: '1234',
    signatureValue: 'MEUCIQ…',
    signatureAlgorithm: 'ecdsa-plain-SHA384',
    tssSerial: 'a1b2c3',
    clientSerial: 'durby-till-1',
    timestampFormat: 'unixTime',
    publicKey: 'pk',
    qrCodeData: 'V0;durby-till-1;Kassenbeleg-V1;…',
  },
  tseFailed: false,
};

describe('PayCheck (ADR 0090)', () => {
  it('needs cash and card to add up, sends both, and prints the signed receipt', async () => {
    const writes: unknown[] = [];
    mockState.store.apiFetch.mockImplementation((_input: string, init?: RequestInit) => {
      writes.push(JSON.parse(init!.body as string));
      return Promise.resolve(Response.json(RECEIPT, { status: 201 }));
    });
    const onPrint = vi.fn();
    render(<PayCheck check={CHECK} onPrint={onPrint} />);
    const cash = screen.getByTestId<HTMLInputElement>('pay-cash');
    expect(cash.value).toBe('17.60');
    await userEvent.clear(cash);
    await userEvent.type(cash, '10');
    expect(screen.getByTestId<HTMLButtonElement>('pay-submit').disabled).toBe(true);
    expect(screen.getByText('Cash and card must add up to 17.60.')).toBeTruthy();
    await userEvent.clear(screen.getByTestId('pay-card'));
    await userEvent.type(screen.getByTestId('pay-card'), '7.60');
    await userEvent.click(screen.getByTestId('pay-submit'));
    expect(writes[0]).toEqual({
      guestCheckId: CHECK.id,
      payments: [
        { method: 'cash', amount: '10.00' },
        { method: 'card', amount: '7.60' },
      ],
    });
    expect(await screen.findByTestId('pay-done')).toBeTruthy();
    expect(onPrint).toHaveBeenCalledWith(RECEIPT);
  });

  it('works out the change from the cash given, refuses too little, and prints both (ADR 0106)', async () => {
    const writes: unknown[] = [];
    const paid = {
      ...RECEIPT,
      payments: [{ method: 'cash' as const, amount: '17.60' }],
      cashGiven: '50.00',
      change: '32.40',
    };
    mockState.store.apiFetch.mockImplementation((_input: string, init?: RequestInit) => {
      writes.push(JSON.parse(init!.body as string));
      return Promise.resolve(Response.json(paid, { status: 201 }));
    });
    render(<PayCheck check={CHECK} onPrint={vi.fn()} />);
    expect(screen.queryByTestId('pay-change')).toBeNull();
    await userEvent.type(screen.getByTestId('pay-given'), '10');
    expect(screen.getByTestId<HTMLButtonElement>('pay-submit').disabled).toBe(true);
    expect(screen.queryByTestId('pay-change')).toBeNull();
    await userEvent.clear(screen.getByTestId('pay-given'));
    await userEvent.type(screen.getByTestId('pay-given'), '50');
    expect(screen.getByTestId('pay-change').textContent).toBe('Change: 32.40');
    await userEvent.click(screen.getByTestId('pay-submit'));
    expect(writes[0]).toEqual({
      guestCheckId: CHECK.id,
      payments: [{ method: 'cash', amount: '17.60' }],
      cashGiven: '50.00',
    });
    expect((await screen.findByTestId('pay-done-change')).textContent).toBe('Change: 32.40');
    const lines = screen.getByTestId('fiscal-receipt-change').textContent;
    expect(lines).toContain('Given');
    expect(lines).toContain('50.00');
    expect(lines).toContain('32.40');
  });

  it('shows why a payment was refused', async () => {
    mockState.store.apiFetch.mockResolvedValue(
      Response.json({ code: 'fiscal.not_ready', message: 'x' }, { status: 409 }),
    );
    render(<PayCheck check={CHECK} onPrint={vi.fn()} />);
    await userEvent.click(screen.getByTestId('pay-submit'));
    expect(await screen.findByText(/Switch the TSE of this location on first/)).toBeTruthy();
  });
});

describe('FiscalReceipt', () => {
  it('prints the §6 KassenSichV fields', async () => {
    render(<FiscalReceipt receipt={RECEIPT} />);
    const receipt = screen.getByTestId('fiscal-receipt');
    for (const text of [
      'Bistro GmbH',
      'Hauptstraße 1, 10115 Berlin',
      'RE-2026-000001',
      '2 × Soup',
      'Cash',
      'Card',
    ]) {
      expect(receipt.textContent).toContain(text);
    }
    expect(screen.getAllByTestId('fiscal-receipt-vat')).toHaveLength(2);
    const tse = within(screen.getByTestId('fiscal-receipt-tse'));
    for (const text of ['42', '1234', 'a1b2c3', 'durby-till-1', 'ecdsa-plain-SHA384', 'MEUCIQ…']) {
      expect(tse.getAllByText(new RegExp(text.replace('…', '.'))).length).toBeGreaterThan(0);
    }
    expect(await screen.findByAltText('QR code for checking the receipt')).toBeTruthy();
  });

  it('prints a QR code made beforehand at once (no wait while printing)', () => {
    render(<FiscalReceipt receipt={RECEIPT} qrUrl="data:image/svg+xml,qr" />);
    expect(screen.getByAltText('QR code for checking the receipt').getAttribute('src')).toBe(
      'data:image/svg+xml,qr',
    );
  });

  it('shows times in the restaurant\u2019s time zone, not the browser\u2019s', () => {
    render(<FiscalReceipt receipt={RECEIPT} />);
    // 12:31 UTC is 13:31 in Berlin (winter time).
    const printed = screen.getByTestId('fiscal-receipt').textContent ?? '';
    expect(printed).toMatch(/1:31:00\spm|13:31:00/i);
  });

  it('says "TSE ausgefallen" while unsigned', () => {
    render(<FiscalReceipt receipt={{ ...RECEIPT, tse: null, tseFailed: true }} />);
    expect(screen.getByTestId('fiscal-receipt-tse-failed').textContent).toMatch(/TSE ausgefallen/);
    expect(screen.queryByTestId('fiscal-receipt-tse')).toBeNull();
  });

  it('prints a plain bill without any TSE line when the location has no TSE', () => {
    render(<FiscalReceipt receipt={{ ...RECEIPT, tse: null, tseFailed: false }} />);
    expect(screen.getByTestId('fiscal-receipt')).toBeTruthy();
    expect(screen.queryByTestId('fiscal-receipt-tse')).toBeNull();
    expect(screen.queryByTestId('fiscal-receipt-tse-failed')).toBeNull();
  });
});
