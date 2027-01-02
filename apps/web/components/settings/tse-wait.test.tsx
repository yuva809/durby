// @vitest-environment jsdom
import { type LocationSummary, type SystemRole, systemRolePermissions } from '@durby/shared';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { TseWait } from './tse-wait';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

beforeEach(resetMocks);
afterEach(cleanup);

const shown = () => Number(screen.getByTestId<HTMLInputElement>('setting-value').value);
const MAIN = { id: '0190a000-0000-7000-8000-000000000901', name: 'Main street' } as LocationSummary;

/** The api with one value everywhere until a location stores its own; records the writes. */
function api() {
  const writes: string[] = [];
  const own = new Map<string, number>();
  mockState.store.apiFetch.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const scope = /locationId=([^&]+)/.exec(url)?.[1] ?? '';
    const view = () => ({
      key: 'pos.tseWaitSeconds',
      value: own.get(scope) ?? own.get('') ?? 5,
      source: own.has(scope) ? (scope ? 'location' : 'organization') : 'default',
      dataBound: false,
    });
    if (method === 'GET') return Promise.resolve(Response.json({ data: [view()] }));
    writes.push(`${method} ${url} ${typeof init?.body === 'string' ? init.body : ''}`.trim());
    if (method === 'DELETE') {
      own.delete(scope);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    own.set(scope, (JSON.parse(init!.body as string) as { value: number }).value);
    return Promise.resolve(Response.json(view()));
  });
  return writes;
}

function show(role: SystemRole) {
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions(role)],
    activeFeatures: ['pos'],
  });
  render(<TseWait locations={[MAIN]} />);
}

describe('Settings → Fiscal: the wait for the TSE (ADR 0114)', () => {
  it('saves one wait for all locations and another for one of them', async () => {
    const writes = api();
    show('owner');
    const user = userEvent.setup();
    const set = async (seconds: string) => {
      const field = await screen.findByTestId('setting-value');
      await user.clear(field);
      await user.type(field, seconds);
      await user.click(screen.getByTestId('setting-save'));
    };
    await screen.findByTestId('setting-value');
    expect(shown()).toBe(5);
    await set('8');
    await waitFor(() =>
      expect(writes).toEqual(['PUT /api/v1/settings/pos.tseWaitSeconds {"value":8}']),
    );
    await user.selectOptions(screen.getByTestId('tse-wait-scope'), MAIN.id);
    await waitFor(() => expect(shown()).toBe(8));
    await set('3');
    await waitFor(() =>
      expect(writes[1]).toBe(
        `PUT /api/v1/settings/pos.tseWaitSeconds?locationId=${MAIN.id} {"value":3}`,
      ),
    );
  });

  it('refuses a wait out of range before sending it', async () => {
    const writes = api();
    show('owner');
    const user = userEvent.setup();
    const field = await screen.findByTestId('setting-value');
    await user.clear(field);
    await user.type(field, '60');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByTestId<HTMLButtonElement>('setting-save').disabled).toBe(true);
    expect(writes).toEqual([]);
  });
});
