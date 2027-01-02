// @vitest-environment jsdom
import {
  type FiscalUnit,
  type GuestCheck,
  type Receipt,
  type ReceiptSummary,
  receiptSchema,
  systemRolePermissions,
} from '@durby/shared';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { ElsterData, elsterCsv } from '../settings/fiscal-elster';
import { FiscalReceipt } from './fiscal-receipt';
import { MoneyProvider } from './money';
import { PayCheck } from './pay-check';
import { PublicReceiptPage } from './public-receipt-page';
import { receiptLinkUrl } from './receipt-link';
import { TillReceipts } from './till-receipts';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());

const id = (n: number) => `0190a000-0000-7000-8000-0000000093${String(n).padStart(2, '0')}`;
const LOCATION = id(1);

beforeEach(() => {
  resetMocks();
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions('owner')],
    activeFeatures: ['pos'],
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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

const RECEIPT: Receipt = {
  id: id(3),
  number: 'RE-2026-000002',
  guestCheckNumber: 'CHK-2026-000007',
  kind: 'refund',
  training: false,
  cancels: null,
  reason: 'Soup was cold',
  cancelledBy: null,
  refunds: 'RE-2026-000001',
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
  gross: '-6.90',
  byTaxRate: [{ taxRate: '7.00', gross: '-6.90', net: '-6.45', tax: '-0.45' }],
  items: [],
  payments: [{ method: 'cash', amount: '-6.90' }],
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

describe('refunds (ADR 0093)', () => {
  it('refunds part of a sale at one rate and prints the refund receipt', async () => {
    const writes = api({
      '/api/v1/fiscal/receipts': { data: [SALE] },
      [`/api/v1/fiscal/receipts/${SALE.id}/refund`]: RECEIPT,
    });
    render(
      <MoneyProvider>
        <TillReceipts locationId={LOCATION} />
      </MoneyProvider>,
    );
    const row = await screen.findByTestId('till-receipt');
    await userEvent.click(within(row).getByTestId('till-receipt-refund'));
    await userEvent.selectOptions(await screen.findByTestId('till-refund-rate'), '7');
    await userEvent.type(screen.getByTestId('till-refund-amount'), '6,90');
    await userEvent.type(screen.getByTestId('till-refund-reason'), 'Soup was cold');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(await screen.findByTestId('printed-receipt')).toBeTruthy();
    expect(writes).toContainEqual({
      path: `/api/v1/fiscal/receipts/${SALE.id}/refund`,
      body: {
        amounts: [{ taxRate: '7', gross: '6.90' }],
        method: 'cash',
        reason: 'Soup was cold',
      },
    });
    expect(screen.getByTestId('fiscal-receipt-refund').textContent).toContain('RE-2026-000001');
  });

  it('shows what was refunded and offers no refund for a refund or a training booking', async () => {
    api({
      '/api/v1/fiscal/receipts': {
        data: [
          { ...SALE, refunded: '6.90' },
          { ...SALE, id: id(4), number: 'RE-2026-000002', kind: 'refund', gross: '-6.90' },
          { ...SALE, id: id(5), number: 'RE-2026-000003', training: true },
        ],
      },
    });
    render(
      <MoneyProvider>
        <TillReceipts locationId={LOCATION} />
      </MoneyProvider>,
    );
    expect(await screen.findAllByTestId('till-receipt')).toHaveLength(3);
    expect(screen.getAllByTestId('till-receipt-refund')).toHaveLength(1);
    expect(screen.getByTestId('till-receipt-refunded')).toBeTruthy();
  });
});

describe('tips (ADR 0093)', () => {
  const CHECK = {
    id: id(6),
    number: 'CHK-2026-000007',
    billId: id(7),
    locationId: LOCATION,
    shareIndex: null,
    shareCount: null,
    createdAt: '2026-12-02T12:30:00.000Z',
    cancelled: false,
    cancelledAt: null,
    orders: [],
    lines: [],
    totals: { itemCount: 1, gross: '17.60', byTaxRate: [] },
  } satisfies GuestCheck;

  it('adds the tip to the cash amount and sends it', async () => {
    const writes = api({
      '/api/v1/fiscal/checkout': { ...RECEIPT, kind: 'sale', refunds: null, tip: '2.40' },
    });
    render(<PayCheck check={CHECK} onPrint={vi.fn()} />);
    await userEvent.click(screen.getByTestId('pay-method-cash'));
    const tip = screen.getByTestId('pay-tip');
    await userEvent.clear(tip);
    await userEvent.type(tip, '2.40');
    expect(screen.getByTestId<HTMLInputElement>('pay-amount').value).toBe('20.00');
    expect(screen.getByTestId('pay-submit').textContent).toContain('20.00');
    await userEvent.click(screen.getByTestId('pay-submit'));
    expect(writes[0]!.body).toEqual({
      guestCheckId: CHECK.id,
      payments: [{ method: 'cash', amount: '20.00' }],
      tip: '2.40',
    });
    expect(await screen.findByTestId('receipt-link-create')).toBeTruthy();
  });

  it('prints the tip on the receipt', () => {
    render(<FiscalReceipt receipt={{ ...RECEIPT, kind: 'sale', refunds: null, tip: '2.40' }} />);
    expect(screen.getByTestId('fiscal-receipt-tip').textContent).toContain('2.40');
  });
});

describe('discounts (ADR 0036 §5)', () => {
  const item = { name: 'Soup', quantity: 1, unitPrice: '10.00', total: '10.00', discount: '-2.00' };

  it('prints the discount under its item, so the lines add up to the total', () => {
    render(
      <FiscalReceipt
        receipt={{
          ...RECEIPT,
          kind: 'sale',
          refunds: null,
          gross: '8.00',
          items: [item, { ...item, name: 'Cola', discount: '0.00' }],
        }}
      />,
    );
    // Only under the discounted item.
    const line = screen.getByTestId('fiscal-receipt-discount');
    expect(line.textContent).toBe('Discount-2.00');
    expect(line.previousElementSibling?.textContent).toContain('Soup');
  });

  it('reads a receipt of an api that does not send discounts yet', () => {
    const old = { name: 'Soup', quantity: 1, unitPrice: '10.00', total: '10.00' };
    expect(receiptSchema.parse({ ...RECEIPT, items: [old] }).items[0]!.discount).toBe('0.00');
  });
});

describe('digital receipt (ADR 0093)', () => {
  it('puts the token in the fragment of /r', () => {
    expect(receiptLinkUrl('https://dev.durby.tech', 'org.abc')).toBe(
      'https://dev.durby.tech/r#org.abc',
    );
  });

  it('makes a link at the counter and shows it as a QR code', async () => {
    const writes = api({
      '/api/v1/fiscal/receipts': { data: [SALE] },
      [`/api/v1/fiscal/receipts/${SALE.id}/link`]: {
        token: `${id(9)}.${'a'.repeat(43)}`,
        expiresAt: '2027-03-03T12:00:00.000Z',
      },
    });
    render(
      <MoneyProvider>
        <TillReceipts locationId={LOCATION} />
      </MoneyProvider>,
    );
    const row = await screen.findByTestId('till-receipt');
    await userEvent.click(within(row).getByTestId('receipt-link-create'));
    expect(await screen.findByTestId('receipt-link')).toBeTruthy();
    expect(writes.map((w) => w.path)).toContain(`/api/v1/fiscal/receipts/${SALE.id}/link`);
  });

  it('emails the receipt to the address the guest gives', async () => {
    const writes = api({
      '/api/v1/fiscal/receipts': { data: [SALE] },
      [`/api/v1/fiscal/receipts/${SALE.id}/link`]: {
        token: `${id(9)}.${'a'.repeat(43)}`,
        expiresAt: '2027-03-03T12:00:00.000Z',
      },
      [`/api/v1/fiscal/receipts/${SALE.id}/email`]: {
        outcome: 'sent',
        expiresAt: '2027-03-03T12:00:00.000Z',
      },
    });
    render(
      <MoneyProvider>
        <TillReceipts locationId={LOCATION} />
      </MoneyProvider>,
    );
    const row = await screen.findByTestId('till-receipt');
    await userEvent.click(within(row).getByTestId('receipt-link-create'));
    await userEvent.type(await screen.findByTestId('receipt-email'), 'guest@example.com');
    await userEvent.click(screen.getByTestId('receipt-email-send'));
    expect(await screen.findByTestId('receipt-email-sent')).toBeTruthy();
    expect(writes).toContainEqual({
      path: `/api/v1/fiscal/receipts/${SALE.id}/email`,
      body: { email: 'guest@example.com', locale: 'en' },
    });
  });

  it('opens the receipt from the fragment, sends it as a bearer token and clears it', async () => {
    window.history.replaceState(null, '', '/r#tok.en');
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ...RECEIPT, tseFailed: true }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <MoneyProvider>
        <PublicReceiptPage />
      </MoneyProvider>,
    );
    expect(await screen.findByTestId('public-receipt')).toBeTruthy();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok.en');
    expect(window.location.hash).toBe('');
  });

  it('says so when the link is not valid', async () => {
    window.history.replaceState(null, '', '/r#bad');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 404 })));
    render(<PublicReceiptPage />);
    expect(await screen.findByTestId('public-receipt-missing')).toBeTruthy();
  });
});

describe('ELSTER data (ADR 0093)', () => {
  const UNIT: FiscalUnit = {
    locationId: LOCATION,
    state: 'ready',
    tssSerial: 'abc123',
    clientSerial: 'durby-till-1',
    lastError: null,
    readyAt: '2026-12-01T09:00:00.000Z',
    locationName: 'Mitte "Ost"',
    address: 'Hauptstraße 1, 10115 Berlin',
  };

  it('writes one CSV row per ready till, quoted', () => {
    expect(elsterCsv([UNIT], ['A', 'B'], 'Till').split('\r\n')).toEqual([
      '"A";"B"',
      '"Mitte ""Ost""";"Hauptstraße 1, 10115 Berlin";"abc123";"durby-till-1";"2026-12-01";"Cloud-TSE (fiskaly SIGN DE)";"Till"',
    ]);
  });

  it('lists only ready tills', () => {
    render(
      <ElsterData
        units={[UNIT, { ...UNIT, locationId: id(8), state: 'pending' }]}
        software="Till"
      />,
    );
    expect(screen.getAllByTestId('fiscal-elster-row')).toHaveLength(1);
  });
});
