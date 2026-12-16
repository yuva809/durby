import { keptTicketPrinting } from '../pos/ticket-printing';
import { nativePrinter } from '../print/native';
import { type DevicePrint, planDevicePrint } from './device-tickets';
import type { OrderQueue } from './queue';
import type { QueuedLine, QueuedOrder } from './queue-db';

/**
 * What this device would print for an order itself (ADR 0104): inside the Durby app, with the location's ticket
 * printers kept on the device. Null when it can't print it (a browser, nothing kept, no printer serves its stations).
 */
export function devicePrintFor(
  lines: QueuedLine[],
  locationId: string | undefined,
  owner: string,
): DevicePrint | null {
  if (!nativePrinter() || !locationId) return null;
  const setup = keptTicketPrinting(owner, locationId);
  return setup && planDevicePrint(lines, setup);
}

/** Starts printing a waiting order's tickets from this device; false when it can't. Never plans an order twice. */
export async function printFromDevice(
  queue: OrderQueue,
  id: string,
  lines: QueuedLine[],
  locationId: string | undefined,
  owner: string,
): Promise<boolean> {
  const plan = devicePrintFor(lines, locationId, owner);
  if (!plan) return false;
  return queue.updateDevicePrint(id, (current) => current ?? plan).catch(() => false);
}

/** Whether a waiting order can still get its tickets printed here by hand (Print tickets here). */
export const canPrintHere = (order: QueuedOrder, owner: string): boolean =>
  !order.devicePrint &&
  order.refused === null &&
  devicePrintFor(order.lines, order.locationId, owner) !== null;
