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
  items: [{ name: 'Soup', quantity: 2, unitPrice: '6.90', total: '13.80', discount: '0.00' }],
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
  function api(answer: object = RECEIPT) {
    const writes: unknown[] = [];
    mockState.store.apiFetch.mockImplementation((_input: string, init?: RequestInit) => {
      writes.push(JSON.parse(init!.body as string));
      return Promise.resolve(Response.json(answer, { status: 201 }));
    });
    return writes;
  }
  const field = (testId = 'pay-amount') => screen.getByTestId<HTMLInputElement>(testId);
  const submit = () => screen.getByTestId<HTMLButtonElement>('pay-submit');
  const tap = (testId: string) => userEvent.click(screen.getByTestId(testId));
  const enter = async (text: string, testId?: string) => {
    await userEvent.clear(field(testId));
    await userEvent.type(field(testId), text);
  };

  it('asks for the method first, then pays the whole amount with it', async () => {
    const writes = api();
    const onPrint = vi.fn();
    render(<PayCheck check={CHECK} onPrint={onPrint} />);
    expect(submit().disabled).toBe(true);
    expect(screen.queryByTestId('pay-amount')).toBeNull();
    await tap('pay-method-cash');
    expect(screen.getByLabelText('Cash given')).toBe(field());
    await tap('pay-method-card');
    expect(screen.getByLabelText('Amount')).toBe(field());
    expect(field().value).toBe('17.60');
    expect(document.activeElement).toBe(field());
    expect(screen.getByTestId('pay-method-card').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('pay-method-cash').getAttribute('aria-pressed')).toBe('false');
    await tap('pay-submit');
    expect(writes).toEqual([
      { guestCheckId: CHECK.id, payments: [{ method: 'card', amount: '17.60' }] },
    ]);
    expect(await screen.findByTestId('pay-done')).toBeTruthy();
    expect(onPrint).toHaveBeenCalledWith(RECEIPT);
  });

  it('splits: less cash than due, the rest by card', async () => {
    const writes = api();
    render(<PayCheck check={CHECK} onPrint={vi.fn()} />);
    await tap('pay-method-cash');
    await enter('10');
    expect(submit().disabled).toBe(true);
    expect(screen.getByTestId('pay-rest').textContent).toBe('7.60 left to pay');
    await tap('pay-rest-other');
    expect(screen.getByTestId('pay-split').textContent).toBe('Card: 7.60');
    await tap('pay-submit');
    expect(writes).toEqual([
      {
        guestCheckId: CHECK.id,
        payments: [
          { method: 'cash', amount: '10.00' },
          { method: 'card', amount: '7.60' },
        ],
      },
    ]);
  });

  it('splits: part by card, the rest in cash with change', async () => {
    const writes = api();
    render(<PayCheck check={CHECK} onPrint={vi.fn()} />);
    await tap('pay-method-card');
    await enter('10');
    await tap('pay-rest-other');
    expect(field('pay-given').value).toBe('7.60');
    await enter('5', 'pay-given');
    expect(submit().disabled).toBe(true);
    await enter('20', 'pay-given');
    expect(screen.getByTestId('pay-change').textContent).toBe('Change: 12.40');
    await tap('pay-submit');
    expect(writes).toEqual([
      {
        guestCheckId: CHECK.id,
        payments: [
          { method: 'cash', amount: '7.60' },
          { method: 'card', amount: '10.00' },
        ],
        cashGiven: '20.00',
      },
    ]);
  });

  it('refuses more than due by card, and what is no amount', async () => {
    render(<PayCheck check={CHECK} onPrint={vi.fn()} />);
    await tap('pay-method-card');
    await enter('20');
    expect(screen.getByText('At most 17.60 by card. Enter anything extra as a tip.')).toBeTruthy();
    expect(submit().disabled).toBe(true);
    for (const text of ['0', 'x']) {
      await enter(text);
      expect(screen.getByText('Enter an amount, for example 12.50.')).toBeTruthy();
      expect(submit().disabled).toBe(true);
    }
  });

  it('works out the change from the cash given, and prints both (ADR 0106)', async () => {
    const writes = api({
      ...RECEIPT,
      payments: [{ method: 'cash' as const, amount: '17.60' }],
      cashGiven: '50.00',
      change: '32.40',
    });
    render(<PayCheck check={CHECK} onPrint={vi.fn()} />);
    await tap('pay-method-cash');
    expect(screen.queryByTestId('pay-change')).toBeNull();
    await enter('50');
    expect(screen.getByTestId('pay-change').textContent).toBe('Change: 32.40');
    await tap('pay-submit');
    expect(writes).toEqual([
      {
        guestCheckId: CHECK.id,
        payments: [{ method: 'cash', amount: '17.60' }],
        cashGiven: '50.00',
      },
    ]);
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
    await tap('pay-method-cash');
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
