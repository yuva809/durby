import { describe, expect, it, vi } from 'vitest';
import { cancelManaged } from './public-booking';

/** The guest booking page asks once more when the database is busy (ADR 0021), like the signed-in app. */
const CANCELLED = {
  number: 'RES-2026-000001',
  status: 'cancelled',
  restaurant: 'Demo Bistro',
  location: 'Main street',
  timeZone: 'Europe/Berlin',
  startsAt: '2026-12-11T18:00:00.000Z',
  endsAt: '2026-12-11T20:00:00.000Z',
  partySize: 2,
  guestName: 'Ada Lovelace',
  canCancel: false,
  cancelUntil: '2026-12-11T16:00:00.000Z',
  pageSlug: 'demo-bistro',
};

const busy = (retryAfter: string | null = '0') =>
  Response.json(
    { code: 'platform.busy', message: 'busy' },
    { status: 503, headers: retryAfter === null ? {} : { 'Retry-After': retryAfter } },
  );

describe('the public booking client when the database is busy', () => {
  it('sends once more after Retry-After and takes the second answer', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(Response.json(CANCELLED));
    const result = await cancelManaged('token-1', fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    // Both sends are the same cancel, with the same manage token.
    const [first, second] = fetchImpl.mock.calls;
    expect(second).toEqual(first);
    expect(first![0]).toBe('/api/v1/public/booking/manage/cancel');
    expect(result).toEqual({ ok: true, data: CANCELLED });
  });

  it('gives up after a second busy answer', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(busy());
    const result = await cancelManaged('token-1', fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ok: false, code: 'platform.busy' });
  });

  it('does not repeat a 503 without Retry-After', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(busy(null));
    const result = await cancelManaged('token-1', fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: false, code: 'platform.busy' });
  });
});
