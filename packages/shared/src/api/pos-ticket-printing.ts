import { z } from 'zod';
import { DEFAULT_TICKET_TEXT, ticketTextSchema } from '../pos-bill-settings';
import { TICKETS_FROM_ORDERING_DEVICE } from '../settings';
import { printerSchema } from './pos-printers';

/**
 * What a device that takes orders needs to print kitchen and bar tickets itself (ADR 0104, docs/modules/pos.md →
 * Offline orders): when to, which stations make a ticket at all, the ticket's text sizes and the location's printers
 * that are switched on and serve a station. Kept on the device for the offline till (ADR 0099).
 */

export const ticketPrintingQuerySchema = z.object({ locationId: z.uuid() });

export const ticketPrintingSchema = z.object({
  /** `pos.ticketsFromOrderingDevice` at the location. */
  mode: z.enum(TICKETS_FROM_ORDERING_DEVICE),
  /** `pos.kitchenProcessing` / `pos.barProcessing`: off, the station's items go straight to the bill (no ticket). */
  processing: z.object({ kitchen: z.boolean(), bar: z.boolean() }),
  ticketText: ticketTextSchema.default(DEFAULT_TICKET_TEXT),
  /** Switched on, not archived, serving at least one station; by name. */
  printers: z.array(printerSchema),
});

export type TicketPrintingQuery = z.infer<typeof ticketPrintingQuerySchema>;
export type TicketPrinting = z.infer<typeof ticketPrintingSchema>;
