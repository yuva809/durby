// @vitest-environment jsdom
import { type SystemRole, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { DevicesPage } from './devices-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

const id = (n: number) => `0190a000-0000-7000-8000-0000000000b${n}`;
const PHONE = {
  id: id(1),
  name: null,
  browser: 'chrome',
  system: 'android',
  lastSeenAt: '2026-12-11T10:00:00.000Z',
  lastUser: 'anna@example.test',
  signedIn: true,
  current: false,
};
const DEVICES = [
  PHONE,
  { ...PHONE, id: id(2), name: 'Office', system: 'windows', current: true },
  { ...PHONE, id: id(3), signedIn: false, lastUser: null },
];

const signInAs = (role: SystemRole) => {
  mockState.session = sessionFixture({ activePermissions: [...systemRolePermissions(role)] });
};

const writes = () =>
  mockState.store.apiFetch.mock.calls
    .filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([path, init]) => [init!.method, path, init!.body ?? null]);

beforeEach(() => {
  resetMocks();
  mockState.store.apiFetch.mockImplementation((_path: string, init?: RequestInit) =>
    Promise.resolve(
      init?.method && init.method !== 'GET'
        ? new Response(null, { status: 204 })
        : Response.json({ data: DEVICES }),
    ),
  );
});
afterEach(cleanup);

describe('devices', () => {
  it('lists what people sign in on', async () => {
    signInAs('owner');
    render(<DevicesPage />);
    const rows = await screen.findAllByTestId('device-row');
    expect(rows[0]!.textContent).toContain('Chrome on Android');
    expect(rows[0]!.textContent).toContain('by anna@example.test');
    expect(rows[1]!.textContent).toContain('Office');
    expect(rows[1]!.textContent).toContain('Chrome on Windows');
    expect(rows[1]!.textContent).toContain('This device');
    expect(rows[2]!.textContent).toContain('Signed out');
    expect(within(rows[2]!).queryByTestId('device-sign-out')).toBeNull();
  });

  it('signs a device out after asking', async () => {
    signInAs('admin');
    render(<DevicesPage />);
    await userEvent.click((await screen.findAllByTestId('device-sign-out'))[0]!);
    expect(writes()).toEqual([]);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('enter their password again');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    expect(writes()).toEqual([['POST', `/api/v1/devices/${id(1)}/sign-out`, null]]);
  });

  it('renames a device', async () => {
    signInAs('owner');
    render(<DevicesPage />);
    await userEvent.click((await screen.findAllByTestId('device-rename'))[0]!);
    await userEvent.type(screen.getByTestId('device-name'), ' Bar {Enter}');
    expect(writes()).toEqual([
      ['PATCH', `/api/v1/devices/${id(1)}`, JSON.stringify({ name: 'Bar' })],
    ]);
  });

  it('managers only look; waiters see nothing', async () => {
    signInAs('manager');
    render(<DevicesPage />);
    await screen.findAllByTestId('device-row');
    expect(screen.queryByTestId('device-sign-out')).toBeNull();
    expect(screen.queryByTestId('device-rename')).toBeNull();
    cleanup();
    mockState.store.apiFetch.mockClear();
    signInAs('waiter');
    render(<DevicesPage />);
    expect(screen.queryByTestId('device-row')).toBeNull();
    expect(mockState.store.apiFetch).not.toHaveBeenCalled();
  });
});
