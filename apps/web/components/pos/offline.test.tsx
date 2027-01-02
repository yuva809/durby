// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { type SystemRole, systemRolePermissions } from '@durby/shared';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportAnswered } from '../../lib/offline/connection';
import { orderQueue } from '../../lib/offline/queue';
import { useSendWaiting } from '../../lib/offline/use-order-queue';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { AccountCard } from '../shell/account-card';
import { BrandProvider } from '../theme-provider';
import { ServicePage } from './service-page';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());
vi.mock('next/navigation', async () => (await import('../../test/mocks')).navigationMock());

/** docs/modules/pos.md → Offline orders (ADR 0098). */

const id = (n: number) => `0190a000-0000-7000-8000-0000000003${String(n).padStart(2, '0')}`;
const TABLE = {
  id: id(3),
  locationId: id(1),
  name: 'T1',
  seats: 4,
  area: null,
  shape: 'square',
  color: 'neutral',
};
const FOOD = { id: id(4), name: 'Food', sortOrder: 0, station: 'kitchen', archivedAt: null };
const SOUP = {
  id: id(11),
  categoryId: FOOD.id,
  name: 'Soup',
  menuNumber: null,
  description: null,
  price: '6.90',
  taxRate: '7.00',
  sortOrder: 0,
  archivedAt: null,
};
const ticketsPath = `/api/v1/pos/tables/${TABLE.id}/tickets`;

/** What the api answered to the order: the soup at `price`. */
function sentOrder(price: string) {
  const line = {
    id: id(30),
    ticketId: id(21),
    productId: SOUP.id,
    productName: 'Soup',
    unitPrice: price,
    taxRate: '7.00',
    quantity: 1,
    note: null,
    voidsLineId: null,
    seat: null,
    remaining: 1,
    billedQuantity: 0,
    total: price,
    createdAt: '2026-12-11T12:00:00.000Z',
  };
  return {
    ticketId: id(21),
    ticketIds: [id(21)],
    printQueuedIds: [id(21)],
    order: {
      id: id(20),
      number: 'ORD-2026-000001',
      tableId: TABLE.id,
      tableName: 'T1',
      locationId: TABLE.locationId,
      status: 'open',
      openedAt: '2026-12-11T12:00:00.000Z',
      closedAt: null,
      covers: null,
      itemCount: 1,
      gross: price,
      readyCount: 0,
      unbilled: price,
      tickets: [
        {
          id: id(21),
          sequence: 1,
          kind: 'order',
          station: 'kitchen',
          status: 'new',
          direct: false,
          createdAt: '2026-12-11T12:00:00.000Z',
          lines: [line],
        },
      ],
      totals: { itemCount: 1, gross: price, byTaxRate: [] },
      waiterName: null,
      bills: [],
      discounts: [],
    },
  };
}

const world = {
  online: true,
  answer: (): Response => Response.json(sentOrder('6.90'), { status: 201 }),
  keys: [] as string[],
  bodies: [] as unknown[],
};

const GETS: Record<string, unknown> = {
  '/api/v1/settings': { data: [] },
  '/api/v1/locations': { data: [{ id: TABLE.locationId, name: 'Main', brandId: id(2) }] },
  '/api/v1/pos/floor': {
    data: [{ ...TABLE, order: null, seatedAt: null, lastOrderAt: null }],
  },
  '/api/v1/catalog/categories': { data: [FOOD] },
  '/api/v1/catalog/products': { data: [SOUP] },
  [`/api/v1/pos/tables/${TABLE.id}/order`]: {
    table: TABLE,
    order: null,
    processing: { kitchen: true, bar: true },
  },
};

function Runner({ children }: { children: ReactNode }) {
  useSendWaiting();
  return (
    <BrandProvider brand={{ productName: 'Product', logoUrl: null }}>{children}</BrandProvider>
  );
}

function open(pathname: string) {
  mockState.pathname = pathname;
  return render(<ServicePage />, { wrapper: Runner });
}

async function orderSoup() {
  await userEvent.click(await screen.findByTestId('menu-product'));
  await userEvent.click(screen.getByTestId('send-to-kitchen'));
}

const back = () => act(() => void window.dispatchEvent(new Event('online')));
const waiting = () => orderQueue()!.snapshot().orders;

beforeEach(() => {
  resetMocks();
  window.scrollTo = vi.fn();
  window.print = vi.fn();
  signIn('waiter');
  Object.assign(world, {
    online: true,
    answer: () => Response.json(sentOrder('6.90'), { status: 201 }),
    keys: [],
    bodies: [],
  });
  mockState.store.apiFetch.mockImplementation((input: string, init?: RequestInit) => {
    if (!world.online) return Promise.reject(new TypeError('Failed to fetch'));
    const path = input.replace(/\?.*$/, '');
    if (init?.method === 'POST' && path === ticketsPath) {
      world.keys.push(new Headers(init.headers).get('Idempotency-Key')!);
      world.bodies.push(JSON.parse(init.body as string));
      return Promise.resolve(world.answer());
    }
    return Promise.resolve(Response.json(GETS[path] ?? { data: [] }));
  });
});

afterEach(async () => {
  cleanup();
  await new Promise<void>((resolve) => {
    const request = indexedDB.open('durby-offline', 1);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('orders', 'readwrite');
      tx.objectStore('orders').clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
    };
  });
  await orderQueue()!.load();
  for (const a of orderQueue()!.snapshot().arrivals) orderQueue()!.dismiss(a.id);
  reportAnswered();
});

function signIn(role: SystemRole) {
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions(role)],
    activeFeatures: ['catalog', 'pos'],
  });
}

describe('offline orders', () => {
  it('sends at once while connected and leaves nothing on the device', async () => {
    open(`/service/${TABLE.id}`);
    await orderSoup();
    expect(await screen.findByText(/Sent: ticket/)).toBeTruthy();
    expect(world.keys).toHaveLength(1);
    expect(waiting()).toEqual([]);
    expect(screen.queryByTestId('offline-bar')).toBeNull();
  });

  it('saves an order without a connection, says so, and sends it once when it is back', async () => {
    open(`/service/${TABLE.id}`);
    await screen.findByTestId('menu-product');
    world.online = false;
    await orderSoup();
    // Three separate updates (the queue's snapshot, the order page's message after sendNow returns, the connection
    // state), so each is awaited: the waiting order can be on screen a render before the message.
    expect((await screen.findByTestId('waiting-order')).textContent).toContain('Soup');
    expect(await screen.findByText(/Not in the kitchen yet/)).toBeTruthy();
    expect((await screen.findByTestId('offline-bar')).textContent).toContain('No connection');
    // It was tried, so the api may have it: no delete.
    expect(screen.queryByTestId('waiting-delete')).toBeNull();
    const key = waiting()[0]!.id;

    world.online = true;
    back();
    expect((await screen.findByTestId('offline-arrival')).textContent).toContain('was sent');
    expect(world.keys).toEqual([key]);
    expect(screen.queryByTestId('waiting-order')).toBeNull();
  });

  it('opens a table from the floor without a connection', async () => {
    const view = open('/service');
    await screen.findByTestId('floor-table');
    await waitFor(() =>
      expect(
        mockState.store.apiFetch.mock.calls.some(([path]) => path.includes('/catalog/products')),
      ).toBe(true),
    );
    world.online = false;
    await userEvent.click(screen.getByRole('link', { name: /T1/ }));
    expect(window.location.pathname).toBe(`/service/${TABLE.id}`);
    mockState.pathname = window.location.pathname;
    view.rerender(<ServicePage />);
    await orderSoup();
    expect(await screen.findByTestId('waiting-order')).toBeTruthy();

    mockState.pathname = '/service';
    view.rerender(<ServicePage />);
    expect((await screen.findByTestId('floor-waiting')).textContent).toBe('Not sent: 1');
  });

  it('keeps a refused order with the reason, and puts it back in the cart', async () => {
    open(`/service/${TABLE.id}`);
    await screen.findByTestId('menu-product');
    world.online = false;
    await orderSoup();
    await screen.findByTestId('waiting-order');
    world.online = true;
    world.answer = () =>
      Response.json({ code: 'pos.product_sold_out', message: 'x' }, { status: 409 });
    back();
    const refused = await screen.findByTestId('waiting-order');
    expect(await within(refused).findByText(/sold out/)).toBeTruthy();
    await userEvent.click(await screen.findByTestId('waiting-edit'));
    await waitFor(() => expect(waiting()).toEqual([]));
    expect(await screen.findByTestId('cart-line')).toBeTruthy();
  });

  const refuse = () =>
    Response.json({ code: 'pos.product_sold_out', message: 'x' }, { status: 409 });
  const quantities = () => screen.getAllByTestId('cart-quantity').map((x) => x.textContent);
  /** Soup × `count` with `note` and two guests, refused once the connection is back. */
  async function refusedSoup(count: number, note = '') {
    open(`/service/${TABLE.id}`);
    for (let n = 0; n < count; n++) {
      await userEvent.click(await screen.findByTestId('menu-product'));
    }
    await userEvent.click(screen.getByRole('button', { name: 'More guests' }));
    await userEvent.click(screen.getByRole('button', { name: 'More guests' }));
    if (note) {
      await userEvent.click(within(screen.getByTestId('cart-line')).getByText(/note/i));
      await userEvent.type(screen.getByPlaceholderText(/note/i), note);
    }
    world.online = false;
    await userEvent.click(screen.getByTestId('send-to-kitchen'));
    await screen.findByTestId('waiting-order');
    world.online = true;
    world.answer = refuse;
    back();
    await screen.findByTestId('waiting-edit');
  }

  it('adds a refused order to what is already in the cart, once', async () => {
    await refusedSoup(3);
    await userEvent.click(screen.getByTestId('menu-product'));
    await userEvent.dblClick(screen.getByTestId('waiting-edit'));
    await waitFor(() => expect(waiting()).toEqual([]));
    await waitFor(() => expect(quantities()).toEqual(['4']));
    expect(screen.getByTestId('guests-value').textContent).toBe('2');
  });

  it('keeps the note of a refused order on its own line, and sends both', async () => {
    await refusedSoup(3, 'no nuts');
    await userEvent.click(screen.getByTestId('menu-product'));
    await userEvent.click(screen.getByTestId('waiting-edit'));
    await waitFor(() => expect(quantities()).toEqual(['1', '3']));
    // The menu counts both lines; a tap adds to the one without a note.
    expect(screen.getByTestId('menu-product').textContent).toContain('4');
    await userEvent.click(screen.getByTestId('menu-product'));
    expect(quantities()).toEqual(['2', '3']);
    await userEvent.click(screen.getByTestId('send-to-kitchen'));
    await waitFor(() => expect(world.bodies).toHaveLength(2));
    expect(world.bodies[1]).toEqual({
      covers: 2,
      lines: [
        { productId: SOUP.id, quantity: 2, note: '' },
        { productId: SOUP.id, quantity: 3, note: 'no nuts' },
      ],
    });
  });

  it('keeps the guests the waiter chose after the refused order', async () => {
    await refusedSoup(1);
    await userEvent.click(screen.getByRole('button', { name: 'More guests' }));
    await userEvent.click(screen.getByTestId('waiting-edit'));
    await waitFor(() => expect(quantities()).toEqual(['1']));
    expect(screen.getByTestId('guests-value').textContent).toBe('1');
  });

  it('keeps the cart when the api refuses right away', async () => {
    world.answer = () =>
      Response.json({ code: 'pos.product_sold_out', message: 'x' }, { status: 409 });
    open(`/service/${TABLE.id}`);
    await orderSoup();
    expect((await screen.findAllByText(/sold out/)).length).toBeGreaterThan(0);
    expect(await screen.findByTestId('cart-line')).toBeTruthy();
    expect(waiting()).toEqual([]);
  });

  it('tells when the price changed while the order waited', async () => {
    open(`/service/${TABLE.id}`);
    await screen.findByTestId('menu-product');
    world.online = false;
    await orderSoup();
    await screen.findByTestId('waiting-order');
    world.online = true;
    world.answer = () => Response.json(sentOrder('7.90'), { status: 201 });
    back();
    expect((await screen.findByTestId('offline-arrival')).textContent).toContain(
      '6.90 shown, 7.90 charged',
    );
  });

  it('shows no details of someone else’s orders, and asks before signing out with own ones', async () => {
    open(`/service/${TABLE.id}`);
    await screen.findByTestId('menu-product');
    world.online = false;
    await orderSoup();
    await screen.findByTestId('waiting-order');
    cleanup();

    render(<AccountCard />);
    await userEvent.click(screen.getByTestId('account-card'));
    await userEvent.click(await screen.findByTestId('sign-out'));
    expect(mockState.accounts.signOut).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByTestId('sign-out-anyway'));
    expect(mockState.accounts.signOut).toHaveBeenCalledTimes(1);
    cleanup();

    mockState.session = {
      ...mockState.session!,
      user: { ...mockState.session!.user, id: id(99) },
    };
    world.online = true;
    open(`/service/${TABLE.id}`);
    back();
    expect((await screen.findByTestId('offline-bar')).textContent).toContain('someone else');
    expect(screen.queryByTestId('waiting-order')).toBeNull();
    expect(world.keys).toEqual([]);
  });
});
