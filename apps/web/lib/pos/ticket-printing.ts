import { type TicketPrinting, ticketPrintingSchema } from '@durby/shared';
import { type Api, read, type Result } from '../api-call';
import { keepLast, lastGood } from '../offline/last-good';

/**
 * What this device needs to print kitchen and bar tickets itself (ADR 0104): read while the api answers and kept on
 * the device with the rest of the till (ADR 0099), so it prints without a connection.
 */

const keyOf = (locationId: string) => `ticketPrinting|${locationId}`;

export const loadTicketPrinting = (
  store: Api,
  owner: string,
  locationId: string,
): Promise<Result<TicketPrinting>> =>
  keepLast(owner, keyOf(locationId), () =>
    read(
      store,
      `/api/v1/pos/ticket-printing?locationId=${encodeURIComponent(locationId)}`,
      ticketPrintingSchema,
    ),
  );

/** The last good answer, without asking the api: what the device prints with while it can't be reached. */
export const keptTicketPrinting = (owner: string, locationId: string): TicketPrinting | null => {
  const kept = ticketPrintingSchema.safeParse(lastGood(owner, keyOf(locationId)));
  return kept.success ? kept.data : null;
};
