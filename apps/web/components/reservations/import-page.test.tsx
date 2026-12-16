// @vitest-environment jsdom
import { type ImportBookingsRequest, type SystemRole, systemRolePermissions } from '@durby/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { BookingImportPage } from './import-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const id = (n: number) => `0190a000-0000-7000-8000-0000000009${String(n).padStart(2, '0')}`;
const sent: ImportBookingsRequest[] = [];
/** Answers for the batches in order; `null` fails one. Default: all created. */
let answers: ((body: ImportBookingsRequest) => Response)[] = [];

const created = (body: ImportBookingsRequest) =>
  Response.json({
    data: body.rows.map((r) => ({
      row: r.row,
      outcome: 'created',
      reason: null,
      number: `RES-${r.row}`,
      phoneLeftOut: false,
    })),
  });

beforeEach(() => {
  resetMocks();
  sent.length = 0;
  answers = [];
  mockState.store.apiFetch.mockImplementation((_input: string, init?: RequestInit) => {
    if (init?.method !== 'POST') {
      return Promise.resolve(
        Response.json({ data: [{ id: id(1), name: 'Main street', brandId: id(2) }] }),
      );
    }
    const body = JSON.parse(init.body as string) as ImportBookingsRequest;
    sent.push(body);
    return Promise.resolve((answers.shift() ?? created)(body));
  });
});
afterEach(cleanup);

function open(role: SystemRole = 'owner') {
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions(role)],
    activeFeatures: ['pos', 'reservations'],
  });
  render(<BookingImportPage />);
}
const choose = async (...lines: string[]) =>
  userEvent.upload(
    await screen.findByTestId('booking-import-file'),
    new File([lines.join('\n')], 'export.csv', { type: 'text/csv' }),
  );
const HEAD = 'Date,Time,Party Size,Name';

describe('BookingImportPage', () => {
  it('shows the dates written out, imports, and lists what was not imported', async () => {
    answers = [
      (body) =>
        Response.json({
          data: body.rows.map((r, i) => ({
            row: r.row,
            outcome: (['created', 'failed', 'exists'] as const)[i],
            reason: i === 1 ? 'no_table' : null,
            number: i === 1 ? null : `RES-${i}`,
            phoneLeftOut: i === 0,
          })),
        }),
    ];
    open();
    await choose(
      HEAD,
      '2026-12-18,19:00,2,Ada',
      '2026-12-18,19:00,8,Ben',
      '2026-12-19,19:00,2,Cem',
      'soon,19:00,2,Dora',
    );
    expect((await screen.findAllByTestId('booking-import-row'))[0]!.textContent).toContain(
      'December',
    );
    await userEvent.click(screen.getByTestId('booking-import-run'));
    const done = await screen.findByTestId('booking-import-done');
    expect(done.textContent).toContain('Bookings imported: 1');
    expect(done.textContent).toContain('Already there: 1');
    const openRows = screen.getByTestId('booking-import-open').textContent;
    expect(openRows).toContain('No table is free');
    expect(openRows).toContain("The date can't be read.");
    expect(screen.getByTestId('booking-import-notes').textContent).toContain('phone number');
    expect(sent[0]).toMatchObject({
      locationId: id(1),
      channel: 'opentable',
      sendReminders: false,
      rows: [{ date: '2026-12-18', time: '19:00', partySize: 2, name: 'Ada' }, {}, {}],
    });
  });

  it('asks how the dates are written before anything can be imported', async () => {
    open();
    await choose(HEAD, '03/04/2027,19:00,2,Ada');
    const order = await screen.findByTestId('booking-import-order');
    expect(screen.queryByTestId('booking-import-run')).toBeNull();
    fireEvent.change(order, { target: { value: 'mdy' } });
    await userEvent.click(screen.getByTestId('booking-import-run'));
    await screen.findByTestId('booking-import-done');
    expect(sent[0]!.rows[0]!.date).toBe('2027-03-04');
  });

  it('sends small batches and goes on after an error where it stopped', async () => {
    const down = () => Response.json({ code: 'platform.internal', message: 'x' }, { status: 500 });
    answers = [created, down];
    open();
    await choose(HEAD, ...Array.from({ length: 25 }, (_, i) => `2026-12-18,19:00,2,G${i}`));
    await userEvent.click(await screen.findByTestId('booking-import-run'));
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
    expect(screen.getByTestId('booking-import-progress').textContent).toContain('10 of 25');
    await userEvent.click(screen.getByTestId('booking-import-run'));
    const done = await screen.findByTestId('booking-import-done');
    expect(done.textContent).toContain('Bookings imported: 25');
    expect(sent.map((b) => b.rows.length)).toEqual([10, 10, 10, 5]);
    expect(sent[2]!.rows[0]!.row).toBe(11);
  });

  it('says what is missing, and is not for everyone', async () => {
    open();
    await choose('Date,Name', '2026-12-18,Ada');
    expect((await screen.findByRole('alert')).textContent).toContain('time, party_size');
    cleanup();
    open('driver');
    expect(screen.queryByTestId('booking-import-file')).toBeNull();
  });
});
