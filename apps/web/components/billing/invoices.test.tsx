// @vitest-environment jsdom
import {
  EMPTY_BUSINESS_PROFILE,
  type Invoice,
  type SystemRole,
  systemRolePermissions,
} from '@durby/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { InvoicePage, NewInvoicePage } from './invoice-page';
import { InvoicesPage } from './invoices-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

const uuid = (n: number) => `0190a000-0000-7000-8000-00000000000${n}`;
const CUSTOMER = {
  id: uuid(1),
  number: 'C-000001',
  name: 'Acme GmbH',
  contact: null,
  street: 'Hauptstr. 1',
  postalCode: '80331',
  city: 'München',
  country: 'DE',
  vatId: null,
  email: 'rechnung@acme.test',
  phone: null,
  buyerReference: null,
  paymentDays: 14,
  note: null,
  einvoiceFormat: 'zugferd' as const,
  archivedAt: null,
};
const line = (n: number, quantity: string, creditedQuantity = '0') => ({
  id: uuid(n),
  description: `Item ${n}`,
  quantity,
  unit: 'piece' as const,
  unitPrice: '10.00',
  taxRate: '19.00',
  net: '20.00',
  creditedQuantity,
});
const DRAFT: Invoice = {
  id: uuid(2),
  kind: 'invoice',
  state: 'draft',
  number: null,
  customer: { id: CUSTOMER.id, name: CUSTOMER.name, email: CUSTOMER.email },
  issueDate: null,
  dueDate: null,
  currency: 'EUR',
  gross: '23.80',
  creditedGross: '0.00',
  paidGross: '0.00',
  owed: '0.00',
  paymentState: null,
  language: 'de',
  serviceFrom: '2026-12-01',
  serviceTo: null,
  note: null,
  smallBusiness: false,
  xml: false,
  net: '20.00',
  vat: '3.80',
  byRate: [{ taxRate: '19.00', net: '20.00', vat: '3.80' }],
  lines: [line(5, '2')],
  corrects: null,
  creditNotes: [],
  sends: [],
  payments: [],
};
const ISSUED: Invoice = {
  ...DRAFT,
  state: 'issued',
  number: 'INV-2026-000001',
  issueDate: '2026-12-11',
  dueDate: '2026-12-25',
  owed: '23.80',
  paymentState: 'open',
  lines: [line(5, '2'), line(6, '3', '1'), line(7, '1', '1')],
};
const PAYMENT = {
  id: uuid(8),
  amount: '10.00',
  paidOn: '2026-12-12',
  note: 'Bank',
  createdAt: '2026-12-12T10:00:00.000Z',
  reversedAt: null,
  reversalReason: null,
};

let invoice: Invoice;
let profile: typeof EMPTY_BUSINESS_PROFILE;
let customer:
  typeof CUSTOMER | (Omit<typeof CUSTOMER, 'einvoiceFormat'> & { einvoiceFormat: 'xrechnung' });

const signInAs = (role: SystemRole, activeFeatures = ['billing']) => {
  mockState.session = sessionFixture({
    activeFeatures,
    activePermissions: [...systemRolePermissions(role)],
  });
};

const writes = () =>
  mockState.store.apiFetch.mock.calls
    .filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([path, init]) => ({
      call: `${init!.method} ${path}`,
      body: init!.body ? (JSON.parse(init!.body as string) as unknown) : null,
    }));

beforeEach(() => {
  resetMocks();
  invoice = DRAFT;
  customer = CUSTOMER;
  const x = 'x';
  profile = {
    ...EMPTY_BUSINESS_PROFILE,
    legalName: x,
    street: x,
    postalCode: x,
    city: x,
    taxNumber: x,
  };
  mockState.store.apiFetch.mockImplementation((path: string, init?: RequestInit) =>
    Promise.resolve(
      path.includes('business-profile')
        ? Response.json(profile)
        : path.includes('/billing/customers')
          ? Response.json({ data: [customer] })
          : path.includes('/billing/invoices/') || init?.method === 'POST'
            ? Response.json(invoice)
            : path.includes('/billing/invoices')
              ? Response.json({ data: [ISSUED, DRAFT], nextCursor: null })
              : Response.json({ data: [] }),
    ),
  );
});
afterEach(cleanup);

const type = async (element: HTMLElement, text: string) => {
  await userEvent.clear(element);
  await userEvent.type(element, text);
};

describe('invoices', () => {
  it('lists, filters and searches at the api', async () => {
    signInAs('owner');
    render(<InvoicesPage />);
    expect((await screen.findAllByTestId('invoice-row')).map((r) => r.textContent)).toEqual([
      expect.stringContaining('INV-2026-000001'),
      expect.stringContaining('Draft'),
    ]);
    await userEvent.selectOptions(screen.getByTestId('invoice-filter'), 'issued');
    await userEvent.type(screen.getByTestId('invoice-search'), 'acme');
    await waitFor(() =>
      expect(mockState.store.apiFetch.mock.calls.map(([path]) => path)).toContain(
        '/api/v1/billing/invoices?state=issued&search=acme',
      ),
    );
    await userEvent.selectOptions(screen.getByTestId('invoice-payment-filter'), 'overdue');
    await waitFor(() =>
      expect(mockState.store.apiFetch.mock.calls.map(([path]) => path)).toContain(
        '/api/v1/billing/invoices?state=issued&payment=overdue&search=acme',
      ),
    );
  });

  it('shows what is owed and marks overdue invoices in words', async () => {
    mockState.store.apiFetch.mockImplementation(() =>
      Promise.resolve(
        Response.json({
          data: [{ ...ISSUED, paymentState: 'overdue', paidGross: '10.00', owed: '13.80' }, DRAFT],
          nextCursor: null,
        }),
      ),
    );
    signInAs('owner');
    render(<InvoicesPage />);
    const [row, draftRow] = await screen.findAllByTestId('invoice-row');
    expect(within(row!).getByTestId('invoice-payment-state').textContent).toBe('Overdue');
    expect(row!.textContent).toContain('13.80');
    expect(within(draftRow!).queryByTestId('invoice-payment-state')).toBeNull();
  });

  it('records a payment, owed amount first; refuses more than is owed', async () => {
    invoice = ISSUED;
    signInAs('manager');
    render(<InvoicePage id={ISSUED.id} />);
    expect((await screen.findByTestId('invoice-payment-state')).textContent).toBe('Open');
    await userEvent.click(screen.getByTestId('invoice-pay'));
    const amount = screen.getByTestId<HTMLInputElement>('payment-amount');
    expect(amount.value).toBe('23.80');
    await type(amount, '30');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(writes()).toEqual([]);
    await type(amount, '10,5');
    await type(screen.getByTestId('payment-date'), '2026-12-12');
    await type(screen.getByTestId('payment-note'), 'Bank');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          call: `POST /api/v1/billing/invoices/${ISSUED.id}/payments`,
          body: { amount: '10.5', paidOn: '2026-12-12', note: 'Bank' },
        },
      ]),
    );
  });

  it('reverses a payment after a reason; a reversed one says so; paid takes no more', async () => {
    invoice = {
      ...ISSUED,
      paymentState: 'paid',
      paidGross: '23.80',
      owed: '0.00',
      payments: [
        PAYMENT,
        { ...PAYMENT, id: uuid(9), reversedAt: '2026-12-13T10:00:00.000Z', reversalReason: 'Typo' },
      ],
    };
    signInAs('owner');
    render(<InvoicePage id={ISSUED.id} />);
    const rows = await screen.findAllByTestId('invoice-payment');
    expect(rows[1]!.textContent).toContain('Typo');
    expect(screen.queryByTestId('invoice-pay')).toBeNull();
    expect(screen.getAllByTestId('payment-reverse')).toHaveLength(1);
    await userEvent.click(screen.getByTestId('payment-reverse'));
    await userEvent.click(screen.getByTestId('form-save'));
    expect(writes()).toEqual([]);
    await type(screen.getByTestId('reverse-reason'), 'Wrong invoice');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          call: `POST /api/v1/billing/invoices/${ISSUED.id}/payments/${PAYMENT.id}/reverse`,
          body: { reason: 'Wrong invoice' },
        },
      ]),
    );
  });

  it('writes a draft with totals while typing', async () => {
    signInAs('owner');
    render(<NewInvoicePage />);
    await userEvent.click(await screen.findByTestId('invoice-save'));
    expect(writes()).toEqual([]);
    expect(screen.getAllByText('Fill this in.')).toHaveLength(3);

    await userEvent.selectOptions(screen.getByTestId('invoice-customer'), CUSTOMER.id);
    await type(screen.getByTestId('line-description'), 'Catering');
    await type(screen.getByTestId('line-quantity'), '1,5');
    await type(screen.getByTestId('line-price'), '9,99');
    expect(screen.getByTestId('invoice-gross').textContent).toBe('17.84');
    await userEvent.selectOptions(screen.getByTestId('line-tax'), '7.00');
    expect(screen.getByTestId('invoice-gross').textContent).toBe('16.04');
    await userEvent.click(screen.getByTestId('invoice-save'));
    expect(writes()).toEqual([
      {
        call: 'POST /api/v1/billing/invoices',
        body: {
          customerId: CUSTOMER.id,
          language: 'de',
          serviceFrom: null,
          serviceTo: null,
          note: null,
          lines: [
            {
              description: 'Catering',
              quantity: '1.5',
              unit: 'piece',
              unitPrice: '9.99',
              taxRate: '7.00',
            },
          ],
        },
      },
    ]);
    await waitFor(() =>
      expect(mockState.router.replace).toHaveBeenCalledWith(`/billing/invoices/${DRAFT.id}`),
    );
  });

  it('saves before it issues, and says what is missing', async () => {
    signInAs('manager');
    const { unmount } = render(<InvoicePage id={DRAFT.id} />);
    await type(await screen.findByTestId('line-description'), 'Changed');
    await userEvent.click(screen.getByTestId('invoice-issue'));
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Issue' }),
    );
    await waitFor(() =>
      expect(writes().map((w) => w.call)).toEqual([
        `PATCH /api/v1/billing/invoices/${DRAFT.id}`,
        `POST /api/v1/billing/invoices/${DRAFT.id}/issue`,
      ]),
    );
    unmount();

    invoice = { ...DRAFT, serviceFrom: null };
    render(<InvoicePage id={DRAFT.id} />);
    expect((await screen.findByTestId('invoice-blocker')).textContent).toContain('date');
    expect(screen.queryByTestId('invoice-issue')).toBeNull();
  });

  it('names what an XRechnung still needs, and offers its file once issued', async () => {
    customer = { ...CUSTOMER, einvoiceFormat: 'xrechnung' };
    signInAs('owner', ['billing', 'billing.einvoice']);
    const { unmount } = render(<InvoicePage id={DRAFT.id} />);
    expect((await screen.findByTestId('invoice-blocker')).textContent).toBe(
      "The e-invoice still needs: your email (business details), your phone number (business details), your IBAN (business details), the customer's buyer reference or Leitweg-ID. ",
    );
    expect(screen.queryByTestId('invoice-issue')).toBeNull();
    unmount();

    // Without the feature the PDF is plain and nothing more is asked.
    signInAs('owner', ['billing']);
    const plain = render(<InvoicePage id={DRAFT.id} />);
    await screen.findByTestId('invoice-issue');
    expect(screen.queryByTestId('invoice-blocker')).toBeNull();
    plain.unmount();

    invoice = { ...ISSUED, xml: true };
    render(<InvoicePage id={ISSUED.id} />);
    await userEvent.click(await screen.findByTestId('invoice-xml'));
    await waitFor(() =>
      expect(mockState.store.apiFetch.mock.calls.map(([path]) => path)).toContain(
        `/api/v1/billing/invoices/${ISSUED.id}/xml`,
      ),
    );
  });

  it('small businesses see no VAT', async () => {
    profile = { ...profile, smallBusiness: true };
    signInAs('owner');
    render(<InvoicePage id={DRAFT.id} />);
    await waitFor(() => expect(screen.getByTestId('invoice-gross').textContent).toBe('20.00'));
    expect(screen.queryByTestId('line-tax')).toBeNull();
  });

  it('credits what is left, after a reason', async () => {
    invoice = ISSUED;
    signInAs('owner');
    render(<InvoicePage id={ISSUED.id} />);
    await userEvent.click(await screen.findByTestId('invoice-credit'));
    const inputs = screen.getAllByTestId<HTMLInputElement>('credit-quantity');
    expect(inputs.map((i) => i.value)).toEqual(['2', '2']);
    await type(inputs[0]!, '3');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    await type(inputs[0]!, '0');
    await type(screen.getByTestId('credit-reason'), 'Wrong');
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          call: `POST /api/v1/billing/invoices/${ISSUED.id}/credit-notes`,
          body: { reason: 'Wrong', lines: [{ lineId: uuid(6), quantity: '2' }] },
        },
      ]),
    );
  });

  it('sends to the customer’s address; managers write no credit notes, waiters see nothing', async () => {
    invoice = ISSUED;
    signInAs('manager');
    const { unmount } = render(<InvoicePage id={ISSUED.id} />);
    await userEvent.click(await screen.findByTestId('invoice-send'));
    await userEvent.click(screen.getByTestId('form-save'));
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          call: `POST /api/v1/billing/invoices/${ISSUED.id}/send`,
          body: { email: 'rechnung@acme.test' },
        },
      ]),
    );
    expect(screen.queryByTestId('invoice-credit')).toBeNull();
    unmount();

    signInAs('waiter');
    render(<InvoicesPage />);
    expect(screen.getByTestId('no-access')).toBeTruthy();
  });
});
