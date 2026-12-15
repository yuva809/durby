// @vitest-environment jsdom
import { systemRolePermissions, type SystemRole } from '@durby/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { BottomNav, useBottomNav } from './bottom-nav';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

beforeEach(resetMocks);
afterEach(cleanup);

function Shell({ onMore = () => undefined }: { onMore?: () => void }) {
  const nav = useBottomNav();
  return nav && <BottomNav nav={nav} onMore={onMore} />;
}
const signedIn = (role: SystemRole, without: string[] = []) => {
  mockState.session = sessionFixture({
    activeFeatures: ['pos', 'reservations'],
    activePermissions: [...systemRolePermissions(role)].filter((p) => !without.includes(p)),
  });
};
const links = () => screen.getAllByRole('link').map((l) => l.getAttribute('href'));

describe('the bottom navigation on phones', () => {
  it('holds the pages a waiter switches between, the current one marked', async () => {
    signedIn('waiter');
    mockState.pathname = '/checkout';
    const onMore = vi.fn();
    render(<Shell onMore={onMore} />);
    expect(links()).toEqual(['/service', '/checkout', '/reservations']);
    expect(screen.getByTestId('bottom-checkout').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('bottom-service').getAttribute('aria-current')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(onMore).toHaveBeenCalledTimes(1);
  });

  it('leaves out what the person may not open', () => {
    signedIn('waiter', ['pos.bills.print']);
    mockState.pathname = '/service';
    render(<Shell />);
    expect(links()).toEqual(['/service', '/reservations']);
  });

  it("is not shown on a table's order page, nor to people without Service", () => {
    signedIn('waiter');
    mockState.pathname = '/service/0190a000-0000-7000-8000-000000000001';
    const { unmount } = render(<Shell />);
    expect(screen.queryByTestId('bottom-nav')).toBeNull();
    unmount();
    signedIn('waiter', ['pos.orders.read']);
    mockState.pathname = '/checkout';
    render(<Shell />);
    expect(screen.queryByTestId('bottom-nav')).toBeNull();
  });
});
