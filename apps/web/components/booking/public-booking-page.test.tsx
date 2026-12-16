// @vitest-environment jsdom
import type { PublicAvailability, PublicBooking, PublicBookingPage as Info } from '@durby/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localDate, PublicBookingPage } from './public-booking-page';

// jsdom has no ResizeObserver; Radix Checkbox measures itself with one.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PAGE: Info = {
  restaurant: 'Bay Leaf',
  location: 'Mitte',
  timeZone: 'Europe/Berlin',
  locale: 'en',
  currency: 'EUR',
  instantMaxParty: 8,
  lastBookableDate: '2099-12-31',
};
const START = '2099-06-01T17:00:00.000Z'; // 19:00 in Berlin
/** 19:00 in Berlin, as English shows it (Intl puts a narrow space before PM). */
const SEVEN = /^7:00\sPM$/;
const SEVEN_REQUEST = /^7:00\sPM \(request\)$/;
const LATER = '2099-06-01T18:00:00.000Z';
const day = (slots: PublicAvailability['slots'], closed = false): PublicAvailability => ({
  date: '2099-06-01',
  closed,
  turnMinutes: 120,
  slots,
});
const BOOKED: PublicBooking = {
  number: 'RES-2099-000001',
  status: 'booked',
  restaurant: 'Bay Leaf',
  location: 'Mitte',
  startsAt: START,
  endsAt: LATER,
  partySize: 2,
  guestName: 'Ada',
  manageToken: 'org.secret',
};

type Route = (url: string, init: RequestInit) => { status?: number; body: unknown } | undefined;

/** Answers the public booking api by path; records every call. */
function serve(route: Route) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchMock = vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const path = url.replace('/api/v1/public/booking', '');
    const answer =
      route(path, init) ??
      (path === '/bay-leaf'
        ? { body: PAGE }
        : path.startsWith('/bay-leaf/availability')
          ? { body: day([{ start: START, end: LATER, status: 'available' }]) }
          : path === '/bay-leaf/holds'
            ? {
                status: 201,
                body: {
                  holdId: '0190a000-0000-7000-8000-000000000001',
                  expiresAt: '2099-06-01T10:05:00.000Z',
                },
              }
            : path === '/bay-leaf/reservations'
              ? { status: 201, body: BOOKED }
              : { status: 404, body: { code: 'reservations.booking_page_not_found' } });
    return Promise.resolve(Response.json(answer.body, { status: answer.status ?? 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}
const bodyOf = (init: RequestInit) => JSON.parse(init.body as string) as Record<string, unknown>;

describe('PublicBookingPage', () => {
  it('holds a time, books with the details, and shows the manage link', async () => {
    const calls = serve(() => undefined);
    const user = userEvent.setup();
    render(<PublicBookingPage slug="bay-leaf" />);
    expect(await screen.findByRole('heading', { name: 'Bay Leaf' })).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: SEVEN }));
    expect(bodyOf(calls.find((c) => c.url.endsWith('/holds'))!.init)).toMatchObject({
      startsAt: START,
      partySize: 2,
    });
    expect(await screen.findByText(/held for you until/)).toBeTruthy();
    // Never pre-ticked (consent, R2.3a).
    const consent = screen.getByRole('checkbox', { name: /news and offers from Bay Leaf/ });
    expect(consent.getAttribute('aria-checked')).toBe('false');
    await user.type(screen.getByLabelText('Name'), 'Ada');
    await user.type(screen.getByLabelText('Email'), 'ada@example.test');
    await user.click(screen.getByRole('button', { name: 'Book table' }));
    expect(await screen.findByRole('heading', { name: 'Your table is booked' })).toBeTruthy();
    const sent = bodyOf(calls.find((c) => c.url.endsWith('/reservations'))!.init);
    expect(sent).toMatchObject({
      holdId: '0190a000-0000-7000-8000-000000000001',
      guest: { name: 'Ada', email: 'ada@example.test', locale: 'en' },
      marketingOptIn: false,
    });
    expect(sent).not.toHaveProperty('website');
    expect(
      screen.getByRole('link', { name: 'See or cancel your booking' }).getAttribute('href'),
    ).toBe('/b/manage#org.secret');
    // Without a session: no cookies sent.
    expect(calls.every((c) => c.init.credentials === 'omit')).toBe(true);
  });

  it('inside a website’s overlay, closes it and opens the manage link in its own tab', async () => {
    serve(() => undefined);
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => undefined);
    const user = userEvent.setup();
    render(<PublicBookingPage slug="bay-leaf" embed />);
    await user.click(await screen.findByRole('button', { name: SEVEN }));
    await user.type(await screen.findByLabelText('Name'), 'Ada');
    await user.type(screen.getByLabelText('Email'), 'ada@example.test');
    await user.click(screen.getByRole('button', { name: 'Book table' }));
    const link = await screen.findByRole('link', { name: 'See or cancel your booking' });
    expect(link.getAttribute('target')).toBe('_blank');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(post).toHaveBeenCalledWith({ type: 'durby:close' }, '*');
  });

  it('sends a request for a larger party without holding a table', async () => {
    const calls = serve((path) =>
      path.startsWith('/bay-leaf/availability')
        ? { body: day([{ start: START, end: LATER, status: 'request' }]) }
        : path === '/bay-leaf/requests'
          ? { status: 201, body: { ...BOOKED, status: 'requested' } }
          : undefined,
    );
    const user = userEvent.setup();
    render(<PublicBookingPage slug="bay-leaf" />);
    await user.click(await screen.findByRole('button', { name: SEVEN_REQUEST }));
    await user.type(screen.getByLabelText('Name'), 'Ada');
    await user.type(screen.getByLabelText('Email'), 'ada@example.test');
    await user.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByRole('heading', { name: 'Request sent' })).toBeTruthy();
    expect(calls.some((c) => c.url.endsWith('/holds'))).toBe(false);
  });

  it('goes back to the times when the held time was lost', async () => {
    serve((path) =>
      path === '/bay-leaf/reservations'
        ? { status: 404, body: { code: 'reservations.hold_not_found' } }
        : undefined,
    );
    const user = userEvent.setup();
    render(<PublicBookingPage slug="bay-leaf" />);
    await user.click(await screen.findByRole('button', { name: SEVEN }));
    await user.type(await screen.findByLabelText('Name'), 'Ada');
    await user.type(screen.getByLabelText('Email'), 'ada@example.test');
    await user.click(screen.getByRole('button', { name: 'Book table' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/pick it again/);
    expect(await screen.findByRole('button', { name: SEVEN })).toBeTruthy();
  });

  it('says when the day is closed or full', async () => {
    serve((path) =>
      path.startsWith('/bay-leaf/availability') ? { body: day([], true) } : undefined,
    );
    render(<PublicBookingPage slug="bay-leaf" />);
    expect(await screen.findByText(/Closed on this day/)).toBeTruthy();
  });

  it('asks the restaurant again for a new party size', async () => {
    const calls = serve(() => undefined);
    const user = userEvent.setup();
    render(<PublicBookingPage slug="bay-leaf" />);
    await screen.findByRole('button', { name: SEVEN });
    await user.click(screen.getByRole('button', { name: 'More guests' }));
    expect(screen.getByTestId('party-size').textContent).toBe('3 guests');
    await screen.findByRole('button', { name: SEVEN });
    expect(calls.some((c) => c.url.includes('partySize=3'))).toBe(true);
  });

  it('switches to German', async () => {
    serve(() => undefined);
    const user = userEvent.setup();
    render(<PublicBookingPage slug="bay-leaf" />);
    await screen.findByRole('button', { name: SEVEN });
    await user.click(screen.getByRole('button', { name: 'de' }));
    expect(screen.getByText('Uhrzeiten')).toBeTruthy();
  });

  it('explains an unknown page', async () => {
    serve(() => undefined);
    render(<PublicBookingPage slug="nope" />);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'This booking page does not exist.',
    );
  });

  it('takes today in the restaurant’s time zone', () => {
    expect(localDate(new Date('2099-06-01T23:30:00Z'), 'Europe/Berlin')).toBe('2099-06-02');
  });
});
