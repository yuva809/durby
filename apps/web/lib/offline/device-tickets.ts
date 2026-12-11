import {
  type DevicePrints,
  PREP_STATIONS,
  type PrepStation,
  type Printer,
  type TicketPrinting,
  type TicketText,
} from '@durby/shared';

// Retrying a printer that printed nothing lives in shared, so the virtual printer's tests run the same code.
export {
  DEVICE_PRINT_RETRY_MS,
  type DevicePrintAnswer as PrintAnswer,
  printWithRetries,
} from '@durby/shared';
import type { QueuedLine } from './queue-db';

/**
 * Kitchen and bar tickets printed by the device that took the order, while the api can't be reached (ADR 0104,
 * docs/modules/pos.md → Offline orders). The device draws each station's ticket and sends it over LAN to every printer
 * that serves the station, through the Durby app's print object. What happened is kept on the waiting order, and the
 * api learns it at sync, so it queues no second job for those printers.
 */

/**
 * `due`: to print. `printing`: sent to the app, no answer yet (after a reload: may have printed). `sent`: all bytes
 * written. `unsure`: lost while sending, may have printed. `failed`: nothing printed, retries used up.
 */
export type DevicePrintState = 'due' | 'printing' | 'sent' | 'unsure' | 'failed';

export interface DevicePrinterState {
  printerId: string;
  /** For the waiter: which printer it is. */
  name: string;
  state: DevicePrintState;
  /** The app's last answer (print.*); null before one. */
  code: string | null;
}

export interface DeviceTicket {
  station: PrepStation;
  printers: DevicePrinterState[];
}

export interface DevicePrint {
  tickets: DeviceTicket[];
  /** The location's printers and ticket text when the order was planned, so a reload prints the same. */
  printers: Printer[];
  ticketText: TicketText | null;
}

/** The printers of a location that print `station`'s tickets now. */
export const stationPrinters = (setup: TicketPrinting, station: PrepStation): Printer[] =>
  setup.printers.filter(
    (p) => p.enabled && p.archivedAt === null && (p.stations as string[]).includes(station),
  );

/**
 * What this device prints for an order, by the api's rules (ADR 0025, 0031): one ticket per station its lines go to,
 * kitchen first; a station whose processing is off makes no ticket (its items go straight to the bill); each ticket
 * to every printer that is on and serves its station. Null when nothing would print.
 */
export function planDevicePrint(lines: QueuedLine[], setup: TicketPrinting): DevicePrint | null {
  const tickets: DeviceTicket[] = [];
  for (const station of PREP_STATIONS) {
    if (!setup.processing[station]) continue;
    if (!lines.some((l) => l.station === station)) continue;
    const printers = stationPrinters(setup, station);
    if (printers.length === 0) continue;
    tickets.push({
      station,
      printers: printers.map((p) => ({ printerId: p.id, name: p.name, state: 'due', code: null })),
    });
  }
  return tickets.length === 0
    ? null
    : { tickets, printers: setup.printers, ticketText: setup.ticketText };
}

/** Still printing: the order isn't sent until every printer has an answer, so the api never queues it as well. */
export const isPrinting = (print: DevicePrint | null | undefined): boolean =>
  print?.tickets.some((t) => t.printers.some((p) => p.state === 'due' || p.state === 'printing')) ??
  false;

/** What the api is told at sync: per station, the printers that printed or may have. */
export function devicePrintsOf(print: DevicePrint | null | undefined): DevicePrints | undefined {
  const entries = (print?.tickets ?? [])
    .map((t) => ({
      station: t.station,
      printers: t.printers
        .filter((p) => p.state === 'sent' || p.state === 'unsure')
        .map((p) => ({ printerId: p.printerId, outcome: p.state as 'sent' | 'unsure' })),
    }))
    .filter((t) => t.printers.length > 0);
  return entries.length > 0 ? entries : undefined;
}

/** Changes one printer of one ticket. */
export function withPrinter(
  print: DevicePrint,
  station: PrepStation,
  printerId: string,
  change: Partial<Pick<DevicePrinterState, 'state' | 'code'>>,
): DevicePrint {
  return {
    ...print,
    tickets: print.tickets.map((t) =>
      t.station !== station
        ? t
        : {
            ...t,
            printers: t.printers.map((p) => (p.printerId === printerId ? { ...p, ...change } : p)),
          },
    ),
  };
}

/** After a reload: a print sent to the app without an answer may have printed. */
export const settleInterrupted = (print: DevicePrint): DevicePrint => ({
  ...print,
  tickets: print.tickets.map((t) => ({
    ...t,
    printers: t.printers.map((p) =>
      p.state === 'printing' ? { ...p, state: 'unsure', code: p.code } : p,
    ),
  })),
});
