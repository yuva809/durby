// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { PrintWarnings } from './print-warnings';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());

const LOCATION = '0190a000-0000-7000-8000-000000000101';
const PRINTER = '0190a000-0000-7000-8000-000000000301';
const JOB = '0190a000-0000-7000-8000-000000000501';
const AT = '2026-11-09T12:00:00.000Z';

const job = {
  id: JOB,
  locationId: LOCATION,
  printerId: PRINTER,
  kind: 'ticket',
  orderId: '0190a000-0000-7000-8000-000000000601',
  ticketId: '0190a000-0000-7000-8000-000000000701',
  checkId: null,
  status: 'needs_check',
  stale: false,
  expired: false,
  attempts: 1,
  lastCode: 'print.printer_disconnected',
  notBefore: AT,
  expiresAt: '2026-11-09T12:10:00.000Z',
  createdAt: AT,
  claimedAt: AT,
  completedAt: AT,
  printerName: 'Kitchen',
  orderNumber: 'ORD-2026-000012',
};

function api(status: object) {
  const calls: string[] = [];
  mockState.store.apiFetch.mockImplementation((url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (init?.method === 'POST')
      return Promise.resolve(Response.json({ ...job, status: 'pending' }));
    return Promise.resolve(Response.json(status));
  });
  return calls;
}

beforeEach(resetMocks);
afterEach(cleanup);

const none = {
  tillSeenAt: null,
  waiting: { count: 0, oldestAt: null },
  retrying: [],
  attention: [],
};

describe('PrintWarnings (ADR 0033)', () => {
  it('shows nothing while all prints', async () => {
    const calls = api(none);
    render(<PrintWarnings locationId={LOCATION} canReprint />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByTestId('print-warnings')).toBeNull();
  });

  it('says when jobs wait because no till with the app is open', async () => {
    api({ ...none, waiting: { count: 2, oldestAt: AT } });
    render(<PrintWarnings locationId={LOCATION} canReprint />);
    expect((await screen.findByTestId('print-warnings')).textContent).toContain(
      '2 waiting to print: no till with the Durby app is open.',
    );
  });

  it('says when the till was signed out, so someone signs in on it again', async () => {
    const lastPoll = new Date(Date.now() - 5 * 60_000).toISOString();
    api({
      ...none,
      tillSeenAt: lastPoll,
      tillSignedOut: true,
      waiting: { count: 1, oldestAt: AT },
    });
    render(<PrintWarnings locationId={LOCATION} canReprint />);
    expect((await screen.findByTestId('print-warnings')).textContent).toContain(
      '1 waiting to print: the till was signed out. Sign in on the till again.',
    );
  });

  it('a till still polling counts as printing, even if its old sign-in ended', async () => {
    api({
      ...none,
      tillSeenAt: new Date().toISOString(),
      tillSignedOut: true,
      waiting: { count: 1, oldestAt: AT },
    });
    render(<PrintWarnings locationId={LOCATION} canReprint />);
    expect((await screen.findByTestId('print-warnings')).textContent).not.toContain('signed out');
  });

  it('names a printer being retried and why', async () => {
    api({
      ...none,
      tillSeenAt: new Date().toISOString(),
      retrying: [{ printerId: PRINTER, printerName: 'Bar', lastCode: 'print.paper_out', count: 1 }],
    });
    render(<PrintWarnings locationId={LOCATION} canReprint />);
    expect((await screen.findByTestId('print-warnings')).textContent).toContain(
      'Bar: out of paper. Trying again.',
    );
  });

  it("lists what needs a check and reprints it from the station's screen", async () => {
    const calls = api({
      ...none,
      attention: [job, { ...job, id: `${JOB.slice(0, -1)}2`, expired: true }],
    });
    render(<PrintWarnings locationId={LOCATION} station="kitchen" canReprint />);
    const list = await screen.findByTestId('print-attention');
    expect(list.textContent).toContain('Kitchen · ORD-2026-000012: may have printed.');
    expect(list.textContent).toContain('too old to print by itself');
    await userEvent.click(within(list).getAllByTestId('print-reprint')[0]!);
    expect(calls).toContain(`POST /api/v1/pos/stations/kitchen/print-jobs/${JOB}/reprint`);
    expect(calls[0]).toBe(`GET /api/v1/pos/stations/kitchen/print-status?locationId=${LOCATION}`);
  });

  it('is one line on the till that opens the details, and stays open when it reads again', async () => {
    const calls = api({
      ...none,
      tillSeenAt: new Date().toISOString(),
      waiting: { count: 2, oldestAt: AT },
      retrying: [{ printerId: PRINTER, printerName: 'Bar', lastCode: 'print.paper_out', count: 1 }],
      attention: [job, { ...job, id: `${JOB.slice(0, -1)}2`, orderNumber: 'ORD-2026-000013' }],
    });
    render(<PrintWarnings locationId={LOCATION} canReprint />);
    const toggle = await screen.findByTestId('print-warnings-toggle');
    expect(toggle.textContent).toBe('Prints to check: 2 · Bar: out of paper · 2 waiting to print.');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('print-attention')).toBeNull();

    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // Queued again: gone from the list at once, the rest stays open.
    const reads = () => calls.filter((c) => c.startsWith('GET')).length;
    expect(reads()).toBe(1);
    await userEvent.click(screen.getAllByTestId('print-reprint')[0]!);
    await waitFor(() => expect(reads()).toBe(2));
    expect(screen.getByTestId('print-attention')).toBeTruthy();
    await userEvent.click(toggle);
    expect(screen.queryByTestId('print-attention')).toBeNull();
  });

  it('sends one reprint for two quick taps', async () => {
    const calls = api({ ...none, attention: [job] });
    const answer = mockState.store.apiFetch.getMockImplementation()!;
    let finish = () => undefined as void;
    mockState.store.apiFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Promise((resolve) => {
            finish = () => void answer(url, init).then(resolve);
            calls.push('sending');
          })
        : answer(url, init),
    );
    render(<PrintWarnings locationId={LOCATION} station="kitchen" canReprint />);
    const button = await screen.findByTestId<HTMLButtonElement>('print-reprint');
    await userEvent.click(button);
    expect(button.disabled).toBe(true);
    await userEvent.click(button);
    expect(calls.filter((c) => c === 'sending')).toHaveLength(1);
    finish();
    await waitFor(() => expect(calls.filter((c) => c.startsWith('GET'))).toHaveLength(2));
  });

  it('keeps the last warnings when a read fails, but not for another location', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api({ ...none, attention: [job] });
      const view = render(<PrintWarnings locationId={LOCATION} canReprint />);
      await screen.findByTestId('print-warnings');
      const failed = vi.fn(() =>
        Promise.resolve(Response.json({ code: 'x', message: 'x' }, { status: 500 })),
      );
      mockState.store.apiFetch.mockImplementation(failed);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(failed).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('print-warnings')).toBeTruthy();
      view.rerender(<PrintWarnings locationId={PRINTER} canReprint />);
      expect(screen.queryByTestId('print-warnings')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers no Reprint to those who may not reprint', async () => {
    api({ ...none, attention: [job] });
    render(<PrintWarnings locationId={LOCATION} canReprint={false} />);
    await userEvent.click(await screen.findByTestId('print-warnings-toggle'));
    await screen.findByTestId('print-attention');
    expect(screen.queryByTestId('print-reprint')).toBeNull();
  });
});
