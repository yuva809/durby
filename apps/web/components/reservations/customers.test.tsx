// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { api, id, MAIN, signedInAs } from '../../test/host-fixtures';
import { CustomersPage } from './customers-page';
import { ReservationTabs } from './reservation-tabs';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

const ANNA = {
  id: id(51),
  name: 'Anna Weber',
  email: 'anna@example.com',
  phone: '+4930123',
  bookings: 3,
  lastVisitAt: '2027-03-01T18:00:00.000Z',
};
const NEW = { ...ANNA, id: id(52), name: 'Ben Klein', email: null, bookings: 1, lastVisitAt: null };

beforeEach(() => {
  resetMocks();
  signedInAs('host');
});
afterEach(cleanup);

describe('/reservations/customers', () => {
  it('needs reservations.bookings.read', () => {
    signedInAs('cashier');
    render(<CustomersPage />);
    expect(screen.getByTestId('no-access')).toBeTruthy();
  });

  it('lists the guests, searches, and opens one with their bookings', async () => {
    const { reads } = api({
      'GET /api/v1/locations': () => Response.json({ data: [MAIN] }),
      'GET /api/v1/reservations/guests': () => Response.json({ data: [ANNA, NEW], hasMore: false }),
      [`GET /api/v1/reservations/guests/${ANNA.id}`]: () =>
        Response.json({
          ...ANNA,
          history: [
            {
              id: id(61),
              locationId: MAIN.id,
              startsAt: '2027-03-01T18:00:00.000Z',
              partySize: 4,
              status: 'finished',
            },
          ],
        }),
    });
    render(<CustomersPage />);
    const rows = await screen.findAllByTestId('customer-row');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Anna Weber'),
      expect.stringContaining('Ben Klein'),
    ]);
    expect(rows[1]!.textContent).toContain('no visit yet');

    await userEvent.type(screen.getByTestId('customers-search'), 'anna{Enter}');
    await screen.findAllByTestId('customer-row');
    expect(reads).toContain('/api/v1/reservations/guests?offset=0&q=anna');

    await userEvent.click(screen.getAllByTestId('customer-row')[0]!);
    const detail = await screen.findByTestId('customer-detail');
    expect(within(detail).getAllByTestId('customer-booking')).toHaveLength(1);
    expect(within(detail).getByText(/4 guests · Finished/)).toBeTruthy();
  });

  it('says when nobody has booked yet', async () => {
    api({ 'GET /api/v1/reservations/guests': () => Response.json({ data: [], hasMore: false }) });
    render(<CustomersPage />);
    expect(await screen.findByTestId('customers-empty')).toBeTruthy();
  });
});

describe('the Reservations tabs', () => {
  it('shows Host, Bookings and Customers with the open one marked', () => {
    mockState.pathname = '/reservations/customers';
    render(<ReservationTabs />);
    expect(screen.getByTestId('reservation-tab-host').getAttribute('href')).toBe('/host');
    expect(screen.getByTestId('reservation-tab-bookings').getAttribute('href')).toBe(
      '/reservations',
    );
    expect(screen.getByTestId('reservation-tab-customers').getAttribute('aria-current')).toBe(
      'page',
    );
  });
});
