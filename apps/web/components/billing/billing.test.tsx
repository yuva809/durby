// @vitest-environment jsdom
import { EMPTY_BUSINESS_PROFILE, type SystemRole, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { BusinessPage } from '../settings/business-page';
import { BillingCustomersPage } from './customers-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

// jsdom has no ResizeObserver; Radix Checkbox measures itself with one.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const ACME = {
  id: '0190a000-0000-7000-8000-0000000000c1',
  number: 'C-000001',
  name: 'Acme GmbH',
  contact: null,
  street: 'Hauptstr. 1',
  postalCode: '80331',
  city: 'München',
  country: 'DE',
  vatId: null,
  email: null,
  phone: null,
  buyerReference: null,
  paymentDays: 14,
  note: null,
  einvoiceFormat: 'zugferd',
  archivedAt: null,
};
const BETA = {
  ...ACME,
  id: '0190a000-0000-7000-8000-0000000000c2',
  number: 'C-000002',
  name: 'Beta AG',
  city: 'Köln',
};

let customers: (typeof ACME)[];
let profile: typeof EMPTY_BUSINESS_PROFILE;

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
      body: JSON.parse(init!.body as string) as unknown,
    }));

beforeEach(() => {
  resetMocks();
  customers = [ACME, BETA];
  profile = EMPTY_BUSINESS_PROFILE;
  mockState.store.apiFetch.mockImplementation((path: string, init?: RequestInit) => {
    const sent =
      init?.method && init.method !== 'GET' ? (JSON.parse(init.body as string) as object) : {};
    return Promise.resolve(
      path.includes('business-profile')
        ? Response.json({ ...profile, ...sent })
        : init?.method && init.method !== 'GET'
          ? Response.json({ ...ACME, ...sent })
          : Response.json({ data: path.includes('/settings') ? [] : customers }),
    );
  });
});
afterEach(cleanup);

const type = async (testId: string, text: string) => {
  await userEvent.clear(screen.getByTestId(testId));
  await userEvent.type(screen.getByTestId(testId), text);
};

describe('invoice customers', () => {
  it('lists and searches', async () => {
    signInAs('owner');
    render(<BillingCustomersPage />);
    expect(await screen.findAllByTestId('customer-row')).toHaveLength(2);
    await userEvent.type(screen.getByTestId('customer-search'), 'köln beta');
    expect(screen.getAllByTestId('customer-row').map((r) => r.dataset.name)).toEqual(['Beta AG']);
    await type('customer-search', 'nobody');
    expect(screen.getByTestId('customers-empty').textContent).toContain('matches');
  });

  it('adds one, after checking what was typed', async () => {
    signInAs('owner');
    render(<BillingCustomersPage />);
    await userEvent.click(await screen.findByTestId('customer-create'));
    await type('customer-name', 'Gamma GmbH');
    await type('customer-vatId', 'DE136695977');
    await type('customer-paymentDays', 'x');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Fill this in.',
      'Fill this in.',
      'Fill this in.',
      'This VAT ID has a typing mistake.',
      'Enter a number from 0 to 365.',
    ]);
    expect(writes()).toEqual([]);

    await type('customer-street', 'Ring 2');
    await type('customer-postalCode', '50667');
    await type('customer-city', 'Köln');
    await type('customer-vatId', 'de 136695976');
    await type('customer-paymentDays', '30');
    await userEvent.selectOptions(screen.getByTestId('customer-einvoiceFormat'), 'xrechnung');
    await userEvent.click(screen.getByTestId('form-save'));
    expect(writes()).toEqual([
      {
        call: 'POST /api/v1/billing/customers',
        body: {
          name: 'Gamma GmbH',
          contact: null,
          street: 'Ring 2',
          postalCode: '50667',
          city: 'Köln',
          country: 'DE',
          vatId: 'DE136695976',
          email: null,
          phone: null,
          buyerReference: null,
          paymentDays: 30,
          einvoiceFormat: 'xrechnung',
          note: null,
        },
      },
    ]);
  });

  it('says when the own business details are missing, and only then', async () => {
    signInAs('owner');
    const { unmount } = render(<BillingCustomersPage />);
    const notice = await screen.findByTestId('profile-missing');
    expect(within(notice).getByRole('link').getAttribute('href')).toBe('/settings/business');
    unmount();
    const x = 'x';
    profile = { ...profile, legalName: x, street: x, postalCode: x, city: x, taxNumber: x };
    render(<BillingCustomersPage />);
    await screen.findAllByTestId('customer-row');
    expect(screen.queryByTestId('profile-missing')).toBeNull();
  });

  it('a manager edits but does not archive; a waiter or a plan without billing sees nothing', async () => {
    signInAs('manager');
    const { unmount } = render(<BillingCustomersPage />);
    expect(await screen.findAllByTestId('customer-edit')).toHaveLength(2);
    expect(screen.queryByTestId('archive')).toBeNull();
    unmount();

    signInAs('waiter');
    const waiter = render(<BillingCustomersPage />);
    expect(screen.queryByTestId('customer-search')).toBeNull();
    waiter.unmount();

    signInAs('owner', []);
    render(<BillingCustomersPage />);
    expect(screen.getByTestId('module-notAvailable')).toBeTruthy();
  });
});

describe('business details', () => {
  it('says what invoices still need and saves only what changed', async () => {
    profile = { ...profile, legalName: 'Bistro GmbH', city: 'Köln' };
    signInAs('owner');
    render(<BusinessPage />);
    expect((await screen.findByTestId('business-missing')).textContent).toBe(
      'Still missing for invoices: Street and number, Postal code, VAT ID or tax number',
    );
    await type('business-iban', 'DE89370400440532013001');
    await userEvent.click(screen.getByTestId('business-save'));
    expect(screen.getByRole('alert').textContent).toBe('This IBAN has a typing mistake.');
    expect(writes()).toEqual([]);

    await type('business-iban', 'DE89 3704 0044 0532 0130 00');
    await userEvent.clear(screen.getByTestId('business-city'));
    await userEvent.click(screen.getByTestId('business-smallBusiness'));
    await userEvent.click(screen.getByTestId('business-save'));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(writes()).toEqual([
      {
        call: 'PATCH /api/v1/organization/business-profile',
        body: { smallBusiness: true, city: null, iban: 'DE89370400440532013000' },
      },
    ]);
  });

  it('a manager only sees them', async () => {
    signInAs('manager');
    render(<BusinessPage />);
    expect((await screen.findByTestId('business-legalName')).matches(':disabled')).toBe(true);
    expect(screen.queryByTestId('business-save')).toBeNull();
  });
});
