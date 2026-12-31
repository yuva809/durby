import Decimal from 'decimal.js';
import { z } from 'zod';
import { PREP_STATIONS } from './catalog';
import { DISCOUNT_REASON_MAX_LENGTH, discountSchema } from './pos-discounts';
import { TABLE_COLORS, TABLE_SHAPES } from './pos-tables';

/** Request and response bodies of the order endpoints (docs/modules/pos.md → Step 3). */

export const ORDER_NOTE_MAX_LENGTH = 200;
export const ORDER_LINE_MAX_QUANTITY = 99;
export const TICKET_MAX_LINES = 100;
/** Guests at the table (docs/modules/pos.md → Covers). */
export const ORDER_MAX_COVERS = 100;

export const POS_ORDER_STATUSES = ['open', 'closed'] as const;
export const KITCHEN_TICKET_KINDS = ['order', 'void'] as const;
/** A ticket's progress on the kitchen or bar screen (ADR 0026); `new` = no status change yet. */
export const TICKET_STATUSES = ['new', 'preparing', 'ready', 'served'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

const quantity = z.int().min(1).max(ORDER_LINE_MAX_QUANTITY);
const covers = z.int().min(1).max(ORDER_MAX_COVERS);

/** At most this many printers per station in one device print record (ADR 0104). */
export const DEVICE_PRINT_MAX_PRINTERS = 16;
/** `sent`: all bytes written. `unsure`: lost while sending, it may have printed (stored as "check printer"). */
export const DEVICE_PRINT_OUTCOMES = ['sent', 'unsure'] as const;
export type DevicePrintOutcome = (typeof DEVICE_PRINT_OUTCOMES)[number];

/**
 * Per station, the printers the device printed that station's ticket on (ADR 0104). Printers that didn't print aren't
 * named: they get a job at sync. One entry per station, each printer once.
 */
export const devicePrintsSchema = z
  .array(
    z.strictObject({
      station: z.enum(PREP_STATIONS),
      printers: z
        .array(z.strictObject({ printerId: z.uuid(), outcome: z.enum(DEVICE_PRINT_OUTCOMES) }))
        .min(1)
        .max(DEVICE_PRINT_MAX_PRINTERS)
        .refine((list) => new Set(list.map((p) => p.printerId)).size === list.length, {
          message: 'Each printer once per station.',
        }),
    }),
  )
  .min(1)
  .max(PREP_STATIONS.length)
  .refine((list) => new Set(list.map((s) => s.station)).size === list.length, {
    message: 'Each station once.',
  });
export type DevicePrints = z.infer<typeof devicePrintsSchema>;

/** The highest seat number at a table (ADR 0070). */
export const MAX_SEAT = 20;

export const sendTicketRequestSchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        productId: z.uuid(),
        quantity,
        /** Empty means none. */
        note: z.string().trim().max(ORDER_NOTE_MAX_LENGTH).optional(),
        /** The guest's seat at the table (ADR 0070); fixed once sent. */
        seat: z.int().min(1).max(MAX_SEAT).optional(),
      }),
    )
    .min(1)
    .max(TICKET_MAX_LINES),
  /** Guests at the table, used only when this send opens the order (else ignored; see PATCH). */
  covers: covers.optional(),
  /**
   * When the waiter saved the order on the device, for an order that waited there (ADR 0104): printers that get a job
   * at sync get it as "check printer" (`print.expired`) when this is older than `pos.printJobMaxAgeSeconds`. Sent only
   * by orders whose first try failed, so a rollback refuses those alone.
   */
  takenAt: z.iso.datetime().optional(),
  /** The tickets the ordering device printed itself while the api couldn't be reached (ADR 0104). */
  devicePrints: devicePrintsSchema.optional(),
});

/** `PATCH /pos/orders/:id`: `null` clears the covers. */
export const updateOrderRequestSchema = z.strictObject({ covers: covers.nullable() });

export const voidLinesRequestSchema = z.strictObject({
  lines: z
    .array(z.strictObject({ lineId: z.uuid(), quantity }))
    .min(1)
    .max(TICKET_MAX_LINES),
  /** Why (ADR 0110); missing is refused while `pos.cancelReasonRequired` is on. */
  reason: z.string().trim().min(1).max(DISCOUNT_REASON_MAX_LENGTH).optional(),
});

/** `pos.closeUnpaid` (ADR 0111): what closing an order with something unpaid does. */
export const CLOSE_UNPAID_MODES = ['allow', 'warn', 'block'] as const;
export type CloseUnpaidMode = (typeof CLOSE_UNPAID_MODES)[number];

/** The body may be missing: nothing to say when everything is paid. */
export const closeOrderRequestSchema = z
  .strictObject({
    /** Why it is closed unpaid; ignored when all is paid, missing is refused while `pos.closeUnpaid` is `warn`. */
    reason: z.string().trim().min(1).max(DISCOUNT_REASON_MAX_LENGTH).optional(),
  })
  .default({});

export const orderLineSchema = z.object({
  id: z.uuid(),
  ticketId: z.uuid(),
  productId: z.uuid(),
  /** Snapshot taken when the line was sent. */
  productName: z.string(),
  /** Gross, two decimals. */
  unitPrice: z.string(),
  taxRate: z.string(),
  /** Negative on a void line. */
  quantity: z.int(),
  note: z.string().nullable(),
  /** Set on void lines: the line they cancel. */
  voidsLineId: z.uuid().nullable(),
  /** The guest's seat (ADR 0070); null when none was given. */
  seat: z.int().min(1).max(MAX_SEAT).nullable(),
  /** What is left of a sent line after voids; 0 on void lines. */
  remaining: z.int(),
  /** Portions of `remaining` on bills that are not cancelled (ADR 0036); 0 on void lines. */
  billedQuantity: z.int(),
  /** unitPrice × quantity, gross. */
  total: z.string(),
  createdAt: z.iso.datetime(),
});

export const kitchenTicketSchema = z.object({
  id: z.uuid(),
  sequence: z.int(),
  kind: z.enum(KITCHEN_TICKET_KINDS),
  /** Where it prints: kitchen or bar (ADR 0025). */
  station: z.enum(PREP_STATIONS),
  /** Its progress on the station's screen (ADR 0026). */
  status: z.enum(TICKET_STATUSES),
  /** Went straight to the bill: the station's processing was off (ADR 0031). */
  direct: z.boolean(),
  createdAt: z.iso.datetime(),
  lines: z.array(orderLineSchema),
});

export const taxBreakdownSchema = z.object({
  taxRate: z.string(),
  gross: z.string(),
  net: z.string(),
  tax: z.string(),
});

export const orderTotalsSchema = z.object({
  /** Items still on the order (sent minus voided). */
  itemCount: z.int(),
  gross: z.string(),
  byTaxRate: z.array(taxBreakdownSchema),
});

export const orderSummarySchema = z.object({
  id: z.uuid(),
  number: z.string(),
  tableId: z.uuid(),
  tableName: z.string(),
  locationId: z.uuid(),
  status: z.enum(POS_ORDER_STATUSES),
  openedAt: z.iso.datetime(),
  closedAt: z.iso.datetime().nullable(),
  /** Guests at the table, or null when not recorded. */
  covers: z.int().nullable(),
  itemCount: z.int(),
  gross: z.string(),
  /** Tickets ready to serve: on the station's screen as ready, not yet served (ADR 0026). */
  readyCount: z.int(),
  /** Gross still to bill: items not on a bill that is not cancelled (ADR 0036). */
  unbilled: z.string(),
  /** Guest checks of bills not cancelled that are not paid yet: with nothing unbilled, the bill was asked for. */
  unpaidChecks: z.int().default(0),
});

/** A guest check of a bill, as the order lists it (docs/modules/pos.md → Step 4). */
export const billCheckSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  /** 1..n on a share of an equal split; null on a whole bill. */
  shareIndex: z.int().nullable(),
  gross: z.string(),
  /** The signed sale receipt once the check is paid (no storno); null while unpaid (ADR 0090). */
  receiptId: z.uuid().nullish(),
});

/** A bill over this order (ADR 0036). */
export const orderBillSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['single', 'equal']),
  shareCount: z.int().nullable(),
  createdAt: z.iso.datetime(),
  cancelled: z.boolean(),
  checks: z.array(billCheckSchema),
});

export const orderSchema = orderSummarySchema.extend({
  tickets: z.array(kitchenTicketSchema),
  totals: orderTotalsSchema,
  /** Who opened the order, for the bill (ADR 0025); null when the member is gone. */
  waiterName: z.string().nullable(),
  /** Bills over this order, oldest first, cancelled ones included. */
  bills: z.array(orderBillSchema),
  /** Discounts and comps not removed (ADR 0036 §5). */
  discounts: z.array(discountSchema),
});

/**
 * One ticket per station the send (or void) had lines for, in sequence order (ADR 0025); `ticketId` is
 * the first, kept for older clients.
 */
export const sendTicketResponseSchema = z.object({
  order: orderSchema,
  ticketId: z.uuid(),
  ticketIds: z.array(z.uuid()).min(1),
  /**
   * The tickets queued on a printer of the location (ADR 0033): the till prints them, so the device that sent them
   * doesn't. Missing from older apis: nothing queued.
   */
  printQueuedIds: z.array(z.uuid()).optional(),
});

export const floorTableSchema = z.object({
  id: z.uuid(),
  locationId: z.uuid(),
  name: z.string(),
  seats: z.int(),
  area: z.string().nullable(),
  shape: z.enum(TABLE_SHAPES),
  color: z.enum(TABLE_COLORS),
  /** The table's open order, or null when it is free. */
  order: orderSummarySchema.nullable(),
  /** When the open order was opened: the guests sat down (ADR 0069). Null when the table is free. */
  seatedAt: z.iso.datetime().nullable(),
  /** When the open order's newest ticket was sent (ADR 0069). Null when the table is free or has no ticket. */
  lastOrderAt: z.iso.datetime().nullable(),
  /** Since when the free table waits for Cleaned (pos.tableCleaning); null when clean or in use. */
  needsCleaningSince: z.iso.datetime().nullable().default(null),
});

export const floorResponseSchema = z.object({ data: z.array(floorTableSchema) });

/** Whether each station prepares what is sent, at the table's location (ADR 0031). */
export const stationProcessingSchema = z.object({ kitchen: z.boolean(), bar: z.boolean() });

export const tableOrderResponseSchema = z.object({
  table: floorTableSchema.omit({ order: true, seatedAt: true, lastOrderAt: true }),
  order: orderSchema.nullable(),
  processing: stationProcessingSchema,
  /** `pos.payAtTable` at the table's location: Pay on the order screen. */
  payAtTable: z.boolean().default(true),
  /** `pos.discountReasons` there; empty: the built-in reasons. */
  discountReasons: z.array(z.string()).default([]),
  /** `pos.cancelReasons` there; empty: the built-in reasons. */
  cancelReasons: z.array(z.string()).default([]),
  /** `pos.cancelReasonRequired` there. */
  cancelReasonRequired: z.boolean().default(true),
  /** `pos.closeUnpaid` there. */
  closeUnpaid: z.enum(CLOSE_UNPAID_MODES).default('warn'),
  /** `pos.closeUnpaidReasons` there; empty: the built-in reasons. */
  closeUnpaidReasons: z.array(z.string()).default([]),
});

export const floorQuerySchema = z.object({ locationId: z.uuid().optional() });

export const listOrdersQuerySchema = z.object({
  locationId: z.uuid().optional(),
  status: z.enum(POS_ORDER_STATUSES).optional(),
});

export const orderListResponseSchema = z.object({ data: z.array(orderSummarySchema) });

/** Moves an open order to a free table at its location (ADR 0069). */
export const moveOrderRequestSchema = z.object({ tableId: z.uuid() });

export type MoveOrderRequest = z.infer<typeof moveOrderRequestSchema>;

/** Merges the order in the path into the open order `orderId` at the same location (ADR 0069). */
export const mergeOrderRequestSchema = z.object({ orderId: z.uuid() });

export type MergeOrderRequest = z.infer<typeof mergeOrderRequestSchema>;

/**
 * Moves sent items off an order to a new order at a free table (ADR 0069). The source gets a void for them, the new
 * order a sale at the same price.
 */
export const transferOrderRequestSchema = z.strictObject({
  tableId: z.uuid(),
  lines: z
    .array(z.strictObject({ lineId: z.uuid(), quantity }))
    .min(1)
    .max(TICKET_MAX_LINES),
});

/** The order the items left, and the new order they went to. */
export const transferOrderResponseSchema = z.object({
  source: orderSchema,
  target: orderSchema,
});

export type TransferOrderRequest = z.infer<typeof transferOrderRequestSchema>;
export type TransferOrderResponse = z.infer<typeof transferOrderResponseSchema>;
export type SendTicketRequest = z.infer<typeof sendTicketRequestSchema>;
export type CloseOrderRequest = z.infer<typeof closeOrderRequestSchema>;
export type VoidLinesRequest = z.infer<typeof voidLinesRequestSchema>;
export type UpdateOrderRequest = z.infer<typeof updateOrderRequestSchema>;
export type OrderLine = z.infer<typeof orderLineSchema>;
export type KitchenTicket = z.infer<typeof kitchenTicketSchema>;
export type OrderTotals = z.infer<typeof orderTotalsSchema>;
export type OrderBill = z.infer<typeof orderBillSchema>;
export type BillCheck = z.infer<typeof billCheckSchema>;
export type OrderSummary = z.infer<typeof orderSummarySchema>;
export type Order = z.infer<typeof orderSchema>;
export type SendTicketResponse = z.infer<typeof sendTicketResponseSchema>;
export type FloorTable = z.infer<typeof floorTableSchema>;
export type FloorResponse = z.infer<typeof floorResponseSchema>;
export type StationProcessing = z.infer<typeof stationProcessingSchema>;
export type TableOrderResponse = z.infer<typeof tableOrderResponseSchema>;
export type FloorQuery = z.infer<typeof floorQuerySchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
export type OrderListResponse = z.infer<typeof orderListResponseSchema>;

/** What an order still owes: items on no bill, and checks of its bills that are not paid (ADR 0111). */
export function unpaidGross(order: Pick<Order, 'unbilled' | 'bills'>): string {
  return order.bills
    .filter((bill) => !bill.cancelled)
    .flatMap((bill) => bill.checks)
    .filter((check) => !check.receiptId)
    .reduce((sum, check) => sum.plus(check.gross), new Decimal(order.unbilled))
    .toFixed(2);
}
