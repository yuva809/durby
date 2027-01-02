// @vitest-environment jsdom
import { type ResolvedSetting, type SystemRole, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { ReasonList } from './reason-list';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());

beforeEach(resetMocks);
afterEach(cleanup);

const LOCATION = '0190a000-0000-7000-8000-000000000901';
const KEY = 'pos.discountReasons';
const onChanged = vi.fn();

function open(
  reasons: string[],
  source: ResolvedSetting['source'],
  { locationId = null, role = 'owner' }: { locationId?: string | null; role?: SystemRole } = {},
) {
  onChanged.mockClear();
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions(role)],
    activeFeatures: ['pos'],
  });
  const setting = { key: KEY, value: { reasons }, source, dataBound: false } as ResolvedSetting;
  mockState.store.apiFetch.mockImplementation((_url: string, init?: RequestInit) =>
    Promise.resolve(
      init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json(setting),
    ),
  );
  render(
    <ReasonList list="discount" locationId={locationId} setting={setting} onChanged={onChanged} />,
  );
}
const inputs = () => screen.getAllByTestId<HTMLInputElement>('discount-reason-input');
const call = () => {
  const [url, init] = mockState.store.apiFetch.mock.calls[0]!;
  const body: unknown = init?.body ? JSON.parse(init.body as string) : undefined;
  return { url, method: init?.method, body };
};

describe('Settings → Service: discount reasons', () => {
  it('starts with the standard reasons; renames, reorders, removes, adds and saves', async () => {
    open([], 'default');
    expect(inputs().map((i) => i.value)).toEqual([
      'Complaint',
      'Staff meal',
      'Regular guest',
      'Promotion',
      'On the house',
    ]);
    expect(screen.getByTestId('discount-reasons-save')).toHaveProperty('disabled', true);
    expect(screen.queryByTestId('discount-reasons-reset')).toBeNull();
    await userEvent.clear(inputs()[0]!);
    await userEvent.type(inputs()[0]!, 'Late food');
    await userEvent.click(screen.getByRole('button', { name: 'Move Staff meal up' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove Promotion' }));
    await userEvent.click(screen.getByTestId('discount-reason-add'));
    await userEvent.type(inputs().at(-1)!, ' Birthday ');
    await userEvent.click(screen.getByTestId('discount-reasons-save'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(call()).toEqual({
      url: `/api/v1/settings/${KEY}`,
      method: 'PUT',
      body: {
        value: {
          reasons: ['Staff meal', 'Late food', 'Regular guest', 'On the house', 'Birthday'],
        },
      },
    });
  });

  it('refuses a blank and a double reason before sending', async () => {
    open(['Birthday'], 'organization');
    await userEvent.click(screen.getByTestId('discount-reason-add'));
    await userEvent.click(screen.getByTestId('discount-reasons-save'));
    expect(screen.getByRole('alert').textContent).toContain('every reason');
    await userEvent.type(inputs()[1]!, 'birthday');
    await userEvent.click(screen.getByTestId('discount-reasons-save'));
    expect(screen.getByRole('alert').textContent).toContain('only once');
    expect(mockState.store.apiFetch).not.toHaveBeenCalled();
  });

  it("goes back to the standard reasons, or from a location's own to all locations'", async () => {
    open(['Birthday'], 'organization');
    await userEvent.click(screen.getByText('Use the standard reasons'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(call()).toMatchObject({ url: `/api/v1/settings/${KEY}`, method: 'DELETE' });
    cleanup();
    mockState.store.apiFetch.mockClear();
    open(['Neighbour'], 'location', { locationId: LOCATION });
    await userEvent.click(screen.getByTestId('discount-reasons-reset'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(call()).toMatchObject({
      url: `/api/v1/settings/${KEY}?locationId=${LOCATION}`,
      method: 'DELETE',
    });
    cleanup();
    // Inherited here: nothing of its own to give up.
    open(['Birthday'], 'organization', { locationId: LOCATION });
    expect(screen.queryByTestId('discount-reasons-reset')).toBeNull();
  });

  it('lets Manager read but not change it', () => {
    open(['Birthday'], 'organization', { role: 'manager' });
    expect(inputs()[0]).toHaveProperty('disabled', true);
    expect(screen.queryByTestId('discount-reasons-save')).toBeNull();
  });
});

describe('Settings → Service: cancellation reasons (ADR 0110)', () => {
  it('starts with its own standard reasons and saves its own setting', async () => {
    open([], 'default');
    cleanup();
    render(
      <ReasonList list="cancel" locationId={null} setting={undefined} onChanged={onChanged} />,
    );
    expect(screen.getByText('Cancellation reasons')).toBeTruthy();
    const first = screen.getAllByTestId<HTMLInputElement>('cancel-reason-input')[0]!;
    expect(first.value).toBe('Wrong item');
    await userEvent.type(first, 's');
    await userEvent.click(screen.getByTestId('cancel-reasons-save'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(call().url).toBe('/api/v1/settings/pos.cancelReasons');
  });
});
