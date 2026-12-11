// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, render, waitFor } from '@testing-library/react';
import { systemRolePermissions, type TicketPrinting } from '@durby/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planDevicePrint, withPrinter } from '../../lib/offline/device-tickets';
import { bodyOf, orderQueue } from '../../lib/offline/queue';
import type { QueuedLine, QueuedOrder } from '../../lib/offline/queue-db';
import { mockState, resetMocks } from '../../test/mocks';
import { sessionFixture } from '../../test/session-fixture';
import { DeviceTicketPrinter } from './device-ticket-printer';

vi.mock('../../app/providers', async () => (await import('../../test/mocks')).providersMock());
vi.mock('../../app/labels-provider', async () => (await import('../../test/mocks')).labelsMock());

const app = vi.hoisted(() => ({
  printer: null as null | { print: ReturnType<typeof vi.fn> },
  drawn: [] as string[],
}));
vi.mock('../../lib/print/native', () => ({ nativePrinter: () => app.printer }));
// jsdom has no canvas: the picture itself is tested in lib/print. Records what was drawn.
vi.mock('../../lib/print/bill-image', () => ({
  preloadBillRenderer: () => Promise.resolve(),
  renderBillImage: vi.fn((el: HTMLElement, widthDots: number) => {
    app.drawn.push(`${widthDots}:${el.textContent ?? ''}`);
    return Promise.resolve({ width: widthDots, height: 1, data: 'A'.repeat(widthDots / 8) });
  }),
}));

/** ADR 0104: the ordering device prints its waiting orders' tickets itself. */

const id = (n: number) => `0190a000-0000-7000-8000-0000000006${String(n).padStart(2, '0')}`;
const printer = (n: number, name: string, stations: ('kitchen' | 'bar')[]) => ({
  id: id(n),
  locationId: id(1),
  name,
  host: `192.168.64.${20 + n}`,
  port: 9100,
  widthDots: 576,
  cutter: true,
  imageMode: 'gsV0' as const,
  enabled: true,
  printsBills: false,
  stations,
  archivedAt: null,
  createdAt: '2026-12-11T18:00:00.000Z',
  updatedAt: '2026-12-11T18:00:00.000Z',
});
const KITCHEN_A = printer(2, 'Kitchen A', ['kitchen']);
const KITCHEN_B = printer(3, 'Kitchen B', ['kitchen']);
const BAR = printer(4, 'Bar', ['bar']);
const SETUP: TicketPrinting = {
  mode: 'offline',
  processing: { kitchen: true, bar: true },
  ticketText: { size: 'normal', items: null },
  printers: [KITCHEN_A, KITCHEN_B, BAR],
};
const line = (name: string, station: 'kitchen' | 'bar', note = ''): QueuedLine =>
  ({ product: { id: name, name }, station, quantity: 2, note, seat: '' }) as unknown as QueuedLine;

async function waitingOrder(change: (o: QueuedOrder) => QueuedOrder = (o) => o) {
  const session = mockState.session!;
  const lines = [line('Soup', 'kitchen', 'no onions'), line('Beer', 'bar')];
  const queue = orderQueue()!;
  await queue.add({
    id: id(10),
    userId: session.user.id,
    organizationId: session.activeOrganizationId!,
    tableId: id(5),
    tableName: 'T7',
    locationId: id(1),
    body: { lines: [] },
    lines,
    total: '20.00',
  });
  await queue.updateDevicePrint(id(10), () => planDevicePrint(lines, SETUP));
  const stored = queue.snapshot().orders[0]!;
  const changed = change(stored);
  if (changed !== stored) await queue.updateDevicePrint(id(10), () => changed.devicePrint ?? null);
}

const states = () =>
  orderQueue()!
    .snapshot()
    .orders[0]?.devicePrint?.tickets.flatMap((t) =>
      t.printers.map((p) => `${t.station}:${p.name}:${p.state}`),
    );

beforeEach(() => {
  resetMocks();
  app.drawn = [];
  mockState.session = sessionFixture({
    activePermissions: [...systemRolePermissions('waiter')],
    activeFeatures: ['catalog', 'pos'],
  });
});

afterEach(async () => {
  cleanup();
  const queue = orderQueue()!;
  for (const o of queue.snapshot().orders) {
    await queue.updateDevicePrint(o.id, () => null);
  }
  await new Promise<void>((resolve) => {
    const request = indexedDB.open('durby-offline', 1);
    request.onsuccess = () => {
      const tx = request.result.transaction('orders', 'readwrite');
      tx.objectStore('orders').clear();
      tx.oncomplete = () => {
        request.result.close();
        resolve();
      };
    };
  });
  await queue.load();
});

describe('DeviceTicketPrinter', () => {
  it('prints each station ticket on every printer serving it, and stores what happened', async () => {
    const hosts: string[] = [];
    let kitchenBTries = 0;
    app.printer = {
      print: vi.fn((_jobId: string, _image: unknown, settings: { host: string }) => {
        hosts.push(settings.host);
        if (settings.host === KITCHEN_A.host)
          return Promise.resolve({ state: 'sent', code: 'print.sent' });
        if (settings.host === KITCHEN_B.host) {
          // Busy with another device's ticket once, then free.
          kitchenBTries += 1;
          return Promise.resolve(
            kitchenBTries === 1
              ? { state: 'failed', code: 'print.printer_unreachable', nothingPrinted: true }
              : { state: 'sent', code: 'print.sent' },
          );
        }
        // The bar printer lost the connection while printing: it may have printed.
        return Promise.resolve({ state: 'failed', code: 'print.printer_disconnected' });
      }),
    };
    await waitingOrder();
    render(<DeviceTicketPrinter />);
    await waitFor(
      () =>
        expect(states()).toEqual([
          'kitchen:Kitchen A:sent',
          'kitchen:Kitchen B:sent',
          'bar:Bar:unsure',
        ]),
      { timeout: 4_000 },
    );
    // The kitchen ticket has the soup and its note, no order number yet; the bar ticket the beer.
    expect(
      app.drawn.some((d) => d.startsWith('576:') && d.includes('Soup') && d.includes('no onions')),
    ).toBe(true);
    expect(app.drawn.some((d) => d.includes('Offline order · no number yet'))).toBe(true);
    expect(app.drawn.some((d) => d.includes('Beer') && !d.includes('Soup'))).toBe(true);
    expect(hosts.filter((h) => h === KITCHEN_B.host)).toHaveLength(2);
    expect(hosts.filter((h) => h === BAR.host)).toHaveLength(1);

    // At sync the api is told all three: none of them gets a second job.
    const order = { ...orderQueue()!.snapshot().orders[0]!, waited: true };
    expect(bodyOf(order).devicePrints).toEqual([
      {
        station: 'kitchen',
        printers: [
          { printerId: KITCHEN_A.id, outcome: 'sent' },
          { printerId: KITCHEN_B.id, outcome: 'sent' },
        ],
      },
      { station: 'bar', printers: [{ printerId: BAR.id, outcome: 'unsure' }] },
    ]);
  });

  it('counts a print a reload interrupted as "may have printed", without printing it again', async () => {
    app.printer = { print: vi.fn(() => Promise.resolve({ state: 'sent', code: 'print.sent' })) };
    await waitingOrder((o) => {
      let print = o.devicePrint!;
      print = withPrinter(print, 'kitchen', KITCHEN_A.id, { state: 'printing' });
      print = withPrinter(print, 'kitchen', KITCHEN_B.id, { state: 'sent' });
      print = withPrinter(print, 'bar', BAR.id, { state: 'sent' });
      return { ...o, devicePrint: print };
    });
    render(<DeviceTicketPrinter />);
    await waitFor(() =>
      expect(states()).toEqual([
        'kitchen:Kitchen A:unsure',
        'kitchen:Kitchen B:sent',
        'bar:Bar:sent',
      ]),
    );
    expect(app.printer.print).not.toHaveBeenCalled();
  });

  it('does nothing outside the app', async () => {
    app.printer = null;
    await waitingOrder();
    const { container } = render(<DeviceTicketPrinter />);
    expect(container.innerHTML).toBe('');
    expect(states()?.every((s) => s.endsWith(':due'))).toBe(true);
  });
});
