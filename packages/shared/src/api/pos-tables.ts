import { z } from 'zod';

/** Request and response bodies of /api/v1/pos/tables (docs/modules/pos.md → Step 1). */

export const TABLE_NAME_MAX_LENGTH = 50;
export const TABLE_MAX_SEATS = 100;

const tableName = z.string().trim().min(1).max(TABLE_NAME_MAX_LENGTH);
/** An area at the table's location (/api/v1/pos/areas), or null for none. */
const areaId = z.uuid().nullable();
const seats = z.int().min(1).max(TABLE_MAX_SEATS);
const sortOrder = z.int().min(0).max(1_000_000);

/** How a table is drawn (docs/modules/pos.md). Colours are keys; the web app maps them to theme tokens. */
export const TABLE_SHAPES = ['square', 'round', 'long'] as const;
export const TABLE_COLORS = [
  'neutral',
  'sand',
  'sage',
  'blue',
  'rose',
  'violet',
  'amber',
  'slate',
  'teal',
] as const;
export type TableShape = (typeof TABLE_SHAPES)[number];
export type TableColor = (typeof TABLE_COLORS)[number];
const shape = z.enum(TABLE_SHAPES);
const color = z.enum(TABLE_COLORS);

export const diningTableSchema = z.object({
  id: z.uuid(),
  locationId: z.uuid(),
  name: z.string(),
  seats: z.int(),
  areaId: z.uuid().nullable(),
  /** The area's name (null without one). */
  area: z.string().nullable(),
  shape,
  color,
  sortOrder: z.int(),
  floorX: z.int().min(0).max(1000),
  floorY: z.int().min(0).max(1000),
  archivedAt: z.iso.datetime().nullable(),
  /**
   * The table's QR menu code (docs/modules/pos.md → QR menu); the QR links to /menu/<org>.<code>.
   * Not a credential: it only shows the menu. ("code", not "token": ADR 0014 §7 never stores
   * responses with token-like keys for replay.)
   */
  menuCode: z.string(),
});

export const createDiningTableRequestSchema = z.strictObject({
  locationId: z.uuid(),
  name: tableName,
  seats,
  areaId: areaId.optional(),
  shape: shape.optional(),
  color: color.optional(),
  sortOrder: sortOrder.optional(),
  floorX: z.int().min(0).max(1000).optional(),
  floorY: z.int().min(0).max(1000).optional(),
});

export const updateDiningTableRequestSchema = z
  .strictObject({
    name: tableName.optional(),
    seats: seats.optional(),
    areaId: areaId.optional(),
    shape: shape.optional(),
    color: color.optional(),
    sortOrder: sortOrder.optional(),
    floorX: z.int().min(0).max(1000).optional(),
    floorY: z.int().min(0).max(1000).optional(),
    archived: z.boolean().optional(),
  })
  .refine((body) => Object.values(body).some((v) => v !== undefined), {
    message: 'Nothing to update',
  });

export const listDiningTablesQuerySchema = z.object({
  locationId: z.uuid().optional(),
  includeArchived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export const diningTableListResponseSchema = z.object({ data: z.array(diningTableSchema) });

export type DiningTable = z.infer<typeof diningTableSchema>;
export type CreateDiningTableRequest = z.infer<typeof createDiningTableRequestSchema>;
export type UpdateDiningTableRequest = z.infer<typeof updateDiningTableRequestSchema>;
export type ListDiningTablesQuery = z.infer<typeof listDiningTablesQuerySchema>;
export type DiningTableListResponse = z.infer<typeof diningTableListResponseSchema>;

/** Stable error codes of the pos endpoints; the web app shows the matching label. */
export const POS_ERROR_CODES = [
  'pos.table_not_found',
  'pos.location_not_found',
  'pos.table_name_taken',
  'pos.order_not_found',
  'pos.order_closed',
  'pos.table_occupied',
  'pos.table_archived',
  'pos.order_not_same_location',
  'pos.merge_same_order',
  'pos.product_unavailable',
  'pos.product_sold_out',
  'pos.line_not_found',
  'pos.void_exceeds',
  'pos.area_not_found',
  'pos.area_name_taken',
  'pos.area_not_empty',
  'pos.floor_plan_not_found',
  'pos.floor_plan_changed',
  'pos.floor_plan_newer',
  'pos.floor_plan_conflict',
  'pos.floor_plan_archive_invalid',
  'pos.floor_plan_seats_mismatch',
  'pos.table_in_use',
  'pos.floor_plan_table_invalid',
  'pos.menu_not_found',
  'pos.ticket_not_found',
  'pos.ticket_status_invalid',
  'pos.printer_command_not_found',
  'pos.printer_command_expired',
  'pos.printer_command_not_claimed',
  'pos.printer_not_found',
  'pos.printer_name_taken',
  'pos.printer_required',
  'pos.print_job_not_found',
  'pos.print_job_not_claimed',
  'pos.print_job_not_reprintable',
  'pos.bill_not_found',
  'pos.check_not_found',
  'pos.nothing_to_bill',
  'pos.line_billed',
  'pos.discount_not_found',
  'pos.discount_invalid',
  'pos.discount_exists',
  'pos.discount_line_whole',
  'pos.discount_active',
  'pos.orders_not_same_location',
] as const;

export type PosErrorCode = (typeof POS_ERROR_CODES)[number];

/** `pos.table_not_found` → `pos.errors.tableNotFound`. */
export function posErrorLabel(code: PosErrorCode): string {
  return `pos.errors.${code.slice('pos.'.length).replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())}`;
}
