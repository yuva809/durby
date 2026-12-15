'use client';

import {
  type PrepStation,
  printerSettingsOf,
  type PrintImage,
  type TicketText,
} from '@durby/shared';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useAuth } from '../../app/providers';
import {
  type DevicePrint,
  printWithRetries,
  settleInterrupted,
  withPrinter,
} from '../../lib/offline/device-tickets';
import { orderQueue } from '../../lib/offline/queue';
import type { QueuedOrder } from '../../lib/offline/queue-db';
import { useOrderQueue } from '../../lib/offline/use-order-queue';
import { oneAtATime } from '../../lib/pos/print-jobs';
import { preloadBillRenderer, renderBillImage } from '../../lib/print/bill-image';
import { nativePrinter } from '../../lib/print/native';
import { KitchenTicketView, type PrintableTicket } from './kitchen-ticket';

/** What is drawn for the ticket being printed. */
type Drawn = { ticket: PrintableTicket; tableName: string; text: TicketText | null } | null;

/**
 * Prints the kitchen and bar tickets of this person's waiting orders on the station printers, from this device (ADR
 * 0104): inside the Android app only, on any device with it ("This device prints" doesn't matter: that is about the
 * print queue), for members who take orders. Each printer is a lane; tickets are drawn one at a time on one hidden
 * page. What happened is stored on the waiting order, which is sent only once every printer has answered.
 */
export function DeviceTicketPrinter() {
  const { session } = useAuth();
  const canTake =
    (session?.activePermissions.includes('pos.orders.take') ?? false) &&
    (session?.activeFeatures.includes('pos') ?? false);
  if (nativePrinter() === null || !canTake || orderQueue() === null) return null;
  return <Printer />;
}

const keyOf = (orderId: string, station: PrepStation, printerId: string) =>
  `${orderId}|${station}|${printerId}`;

/** The station's part of the order, as the ticket shows it. */
function ticketOf(order: QueuedOrder, station: PrepStation): PrintableTicket {
  return {
    station,
    kind: 'order',
    createdAt: new Date(order.savedAt).toISOString(),
    sequence: 0,
    lines: order.lines
      .filter((l) => l.station === station)
      .map((l, i) => ({
        id: `${order.id}-${i}`,
        quantity: l.quantity,
        productName: l.product.name,
        note: l.note.trim() || null,
      })),
  };
}

function Printer() {
  const { own } = useOrderQueue();
  const { session } = useAuth();
  const organizationName =
    session?.organizations.find((o) => o.id === session.activeOrganizationId)?.name ?? '';
  const page = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<Drawn>(null);
  /** Prints this page started; a `printing` state not in here was left by a reload: it may have printed. */
  const running = useRef(new Set<string>());
  const lanes = useRef(new Map<string, Promise<unknown>>());
  /** One hidden page: tickets for different printers print at the same time, but are drawn one after another. */
  const draw = useRef<
    ((next: NonNullable<Drawn>, widthDots: number) => Promise<PrintImage>) | null
  >(null);

  useEffect(() => {
    void preloadBillRenderer().catch(() => undefined);
  }, []);

  useEffect(() => {
    const queue = orderQueue();
    const printer = nativePrinter();
    if (!queue || !printer) return;
    draw.current ??= oneAtATime(async (next: NonNullable<Drawn>, widthDots: number) => {
      flushSync(() => setDrawn(next));
      if (!page.current) throw new Error('nothing drawn');
      return renderBillImage(page.current, widthDots);
    });
    const drawTicket = draw.current;
    for (const order of own) {
      const print = order.devicePrint;
      if (!print) continue;
      const interrupted = print.tickets.some((t) =>
        t.printers.some(
          (p) =>
            p.state === 'printing' && !running.current.has(keyOf(order.id, t.station, p.printerId)),
        ),
      );
      if (interrupted) {
        void queue.updateDevicePrint(order.id, (p) => p && settleInterrupted(p));
        continue;
      }
      for (const ticket of print.tickets) {
        for (const target of ticket.printers) {
          const key = keyOf(order.id, ticket.station, target.printerId);
          if (target.state !== 'due' || running.current.has(key)) continue;
          running.current.add(key);
          const lane = lanes.current.get(target.printerId) ?? Promise.resolve();
          const run = lane.then(() =>
            printOne(order, print, ticket.station, target.printerId).finally(() =>
              running.current.delete(key),
            ),
          );
          lanes.current.set(
            target.printerId,
            run.catch(() => undefined),
          );
        }
      }
    }

    async function printOne(
      order: QueuedOrder,
      print: DevicePrint,
      station: PrepStation,
      printerId: string,
    ): Promise<void> {
      const set = (state: 'printing' | 'sent' | 'unsure' | 'failed', code: string | null) =>
        queue!.updateDevicePrint(
          order.id,
          (p) => p && withPrinter(p, station, printerId, { state, code }),
        );
      if (!(await set('printing', null))) return;
      const config = print.printers.find((p) => p.id === printerId);
      if (!config) {
        await set('failed', 'print.no_printer');
        return;
      }
      let image;
      try {
        image = await drawTicket(
          { ticket: ticketOf(order, station), tableName: order.tableName, text: print.ticketText },
          config.widthDots,
        );
      } catch {
        await set('failed', 'print.payload_invalid');
        return;
      }
      const result = await printWithRetries(
        (jobId) => printer!.print(jobId, image, printerSettingsOf(config)),
        crypto.randomUUID(),
        (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      );
      await set(result.state, result.code);
    }
  }, [own]);

  if (!drawn) return null;
  return (
    <div className="hidden" aria-hidden data-testid="device-ticket-page">
      <div ref={page}>
        <KitchenTicketView
          ticket={drawn.ticket}
          tableName={drawn.tableName}
          orderNumber={null}
          organizationName={organizationName}
          text={drawn.text}
        />
      </div>
    </div>
  );
}
