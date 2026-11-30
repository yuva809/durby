// @vitest-environment jsdom
import type { ManageBooking } from '@durby/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManageBookingPage } from './manage-booking-page';

beforeEach(() => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-GB');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const BOOKING: ManageBooking = {
  number: 'RES-2099-000001',
  status: 'booked',
  restaurant: 'Bay Leaf',
  location: 'Mitte',
  timeZone: 'Europe/Berlin',
  startsAt: '2099-06-01T17:00:00.000Z',
  endsAt: '2099-06-01T19:00:00.000Z',
  partySize: 2,
  guestName: 'Ada',
  canCancel: true,
  cancelUntil: '2099-06-01T15:00:00.000Z',
  pageSlug: 'bay-leaf',
};

function serve(
  view: { status?: number; body: unknown },
  cancel?: { status?: number; body: unknown },
) {
  const fetchMock = vi.fn((url: string) => {
    const a = url.endsWith('/cancel') ? cancel! : view;
    return Promise.resolve(Response.json(a.body, { status: a.status ?? 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('ManageBookingPage', () => {
  it('reads the token from the fragment, clears it from the address bar, and cancels', async () => {
    window.history.replaceState(null, '', '/b/manage#org.secret');
    const fetchMock = serve(
      { body: BOOKING },
      { body: { ...BOOKING, status: 'cancelled', canCancel: false } },
    );
    const user = userEvent.setup();
    render(<ManageBookingPage />);
    expect(await screen.findByText('Booked')).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/public/booking/manage',
      expect.objectContaining({
        headers: { authorization: 'Bearer org.secret' },
        credentials: 'omit',
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Cancel booking' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(
      [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Cancel booking')!,
    );
    expect(await screen.findByText('Your booking is cancelled.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel booking' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Book a table' }).getAttribute('href')).toBe(
      '/b/bay-leaf',
    );
  });

  it('after the cut-off, tells the guest to call', async () => {
    window.history.replaceState(null, '', '/b/manage#org.secret');
    serve({ body: { ...BOOKING, canCancel: false } });
    render(<ManageBookingPage />);
    expect(await screen.findByText(/Please call the restaurant/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel booking' })).toBeNull();
  });

  it('explains a link without a token, and one that no longer works', async () => {
    window.history.replaceState(null, '', '/b/manage');
    const fetchMock = serve({ body: BOOKING });
    render(<ManageBookingPage />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/link is incomplete/);
    expect(fetchMock).not.toHaveBeenCalled();
    cleanup();

    window.history.replaceState(null, '', '/b/manage#org.wrong');
    serve({ status: 404, body: { code: 'reservations.booking_not_found' } });
    render(<ManageBookingPage />);
    expect((await screen.findByRole('alert')).textContent).toBe('This booking could not be found.');
  });
});
