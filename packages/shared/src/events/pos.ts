import { z } from 'zod';
import { PREP_STATIONS } from '../api/catalog';
import { KITCHEN_TICKET_KINDS, TICKET_STATUSES } from '../api/pos-orders';

/**
 * pos events (docs/modules/pos.md → Events). Written by pos in the change's transaction; pos never
 * imports their consumers.
 */

/**
 * Something about an order changed that no other event tells: its covers, table (move), discounts, or tickets merged
 * into it. Consumers read the order's current state (reports, ADR 0081).
 */
export const posOrderUpdatedV1 = z.strictObject({ orderId: z.uuid(), locationId: z.uuid() });

/**
 * An open order was closed, so its table is free (`POST /pos/orders/:id/close`; closing a closed
 * order writes nothing). First consumer: reservations finishes the seated booking on that table
 * (docs/modules/reservations.md, ADR 0019).
 */
export const posOrderClosedV1 = z.strictObject({
  orderId: z.uuid(),
  locationId: z.uuid(),
  tableId: z.uuid(),
});

/** Staff tapped Cleaned on a table (docs/modules/pos.md → Table states): open floors reload. */
export const posDiningTableCleanedV1 = z.strictObject({
  tableId: z.uuid(),
  locationId: z.uuid(),
});

/**
 * A send opened an order on a table (POST /pos/tables/:id/tickets when the table had none). First
 * consumer: reservations auto-seats the booking expected at that table (docs/modules/reservations.md
 * → R1.7, restaurants without a host). pos never imports its consumers.
 */
export const posOrderOpenedV1 = z.strictObject({
  orderId: z.uuid(),
  locationId: z.uuid(),
  tableId: z.uuid(),
  /** pos_orders.opened_at, UTC. */
  openedAt: z.iso.datetime(),
});

/**
 * A send or void wrote a kitchen or bar ticket (POST /pos/tables/:id/tickets, /pos/orders/:id/voids;
 * one event per ticket). First consumer: inventory books the ingredients of the dishes as a
 * consumption (docs/modules/inventory.md → Consumption, ADR 0028). Quantities are signed: negative on
 * a void ticket.
 */
export const posKitchenTicketCreatedV1 = z.strictObject({
  ticketId: z.uuid(),
  orderId: z.uuid(),
  locationId: z.uuid(),
  station: z.enum(PREP_STATIONS),
  kind: z.enum(KITCHEN_TICKET_KINDS),
  /** Who sent it: the consumption document's creator. */
  createdByUserId: z.uuid(),
  lines: z
    .array(z.strictObject({ lineId: z.uuid(), productId: z.uuid(), quantity: z.int() }))
    .min(1),
});

/**
 * A kitchen or bar ticket moved on its station or was served from the till. `orderId`: the order it is on now (ADR
 * 0069). First consumer: live updates of the floor, which shows what is ready (ADR 0044).
 */
export const posKitchenTicketStatusChangedV1 = z.strictObject({
  ticketId: z.uuid(),
  orderId: z.uuid(),
  locationId: z.uuid(),
  status: z.enum(TICKET_STATUSES),
});

/**
 * A fiscal transaction is due for another try at fiskaly (ADR 0090): written delayed (R2.0 `available_at`) when
 * signing did not finish; the handler signs again and, if still pending, writes the next one later.
 */
export const fiscalTransactionRetryV1 = z.strictObject({ fiscalTransactionId: z.uuid() });

/** A day's closing is due for (another) upload to fiskaly DSFinV-K (ADR 0092); delayed while fiskaly is down. */
export const fiscalClosingUploadV1 = z.strictObject({ closingId: z.uuid() });
