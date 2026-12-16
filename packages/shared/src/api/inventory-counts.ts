import { z } from 'zod';
import { STOCK_UNITS, type StockUnit } from './inventory';

/**
 * Stock counts with variance (docs/modules/inventory.md → Stock counts): a warehouse's expected stock is frozen at the
 * start, people count on their phones, and the approval books the differences as one adjustment (reason `count`).
 */

export const STOCK_COUNT_STATUSES = ['open', 'submitted', 'approved', 'cancelled'] as const;
export type StockCountStatus = (typeof STOCK_COUNT_STATUSES)[number];

export const STOCK_COUNT_LIST_LIMIT = 100;
export const STOCK_COUNT_NOTE_MAX = 500;
/** Packs counted on one line, at most. */
export const STOCK_COUNT_MAX_PACKS = 100_000;

/** Quantities as decimal strings (CLAUDE.md rule 6): zero is a valid count. */
const countQuantity = z.string().regex(/^\d{1,10}(\.\d{1,3})?$/, 'Invalid quantity');

export const startStockCountRequestSchema = z.strictObject({
  warehouseId: z.uuid(),
  /** Count only these categories (and their sub-categories); empty or left out: every active item. */
  categoryIds: z.array(z.uuid()).max(50).optional(),
  note: z.string().trim().min(1).max(STOCK_COUNT_NOTE_MAX).optional(),
});

/**
 * One line's count. `packs` only for an item counted by the piece with a pack count ("1 case = 12 bottles"): the
 * server books packs × pack count + `quantity`. `null` quantity and no packs clears the line (not counted).
 */
export const putStockCountLineRequestSchema = z
  .strictObject({
    packs: z.int().min(0).max(STOCK_COUNT_MAX_PACKS).optional(),
    quantity: countQuantity.nullable(),
  })
  .refine((b) => b.quantity !== null || b.packs === undefined, {
    message: 'Give a quantity (0 for none) with packs',
  });

export const listStockCountsQuerySchema = z.strictObject({
  warehouseId: z.uuid().optional(),
  status: z.enum(STOCK_COUNT_STATUSES).optional(),
});

export const stockCountLineSchema = z.object({
  itemId: z.uuid(),
  itemName: z.string(),
  sku: z.string().nullable(),
  unit: z.enum(STOCK_UNITS),
  categoryId: z.uuid().nullable(),
  /** Pieces per pack when packs can be counted on this line (see `putStockCountLineRequestSchema`); else null. */
  packCount: z.int().nullable(),
  /** Frozen at the start; costs are hidden from viewers without `inventory.costs.view` ("0"). */
  expected: z.string(),
  counted: z.string().nullable(),
  /** counted − expected; null until counted. */
  difference: z.string().nullable(),
  /** difference × the frozen average cost. */
  differenceValue: z.string().nullable(),
  countedAt: z.iso.datetime().nullable(),
});

export const stockCountSummarySchema = z.object({
  id: z.uuid(),
  number: z.string(),
  warehouseId: z.uuid(),
  warehouseName: z.string(),
  status: z.enum(STOCK_COUNT_STATUSES),
  note: z.string().nullable(),
  lineCount: z.int(),
  countedCount: z.int(),
  createdAt: z.iso.datetime(),
  createdBy: z.string().nullable(),
  submittedAt: z.iso.datetime().nullable(),
  decidedAt: z.iso.datetime().nullable(),
});

export const stockCountListResponseSchema = z.object({ data: z.array(stockCountSummarySchema) });

export const stockCountSchema = stockCountSummarySchema.extend({
  categoryIds: z.array(z.uuid()),
  /** The adjustment booked on approval; null when nothing differed or not approved. */
  adjustmentDocumentId: z.uuid().nullable(),
  adjustmentNumber: z.string().nullable(),
  /** Sum of the counted lines' difference values. */
  totalDifferenceValue: z.string(),
  lines: z.array(stockCountLineSchema),
});

export type StartStockCountRequest = z.infer<typeof startStockCountRequestSchema>;
export type PutStockCountLineRequest = z.infer<typeof putStockCountLineRequestSchema>;
export type ListStockCountsQuery = z.infer<typeof listStockCountsQuerySchema>;
export type StockCountLine = z.infer<typeof stockCountLineSchema>;
export type StockCountSummary = z.infer<typeof stockCountSummarySchema>;
export type StockCount = z.infer<typeof stockCountSchema>;

/** Pieces per pack when an item is counted in packs: counted by the piece and with a pack count of 2 or more. */
export function countPackSize(item: { unit: StockUnit; packCount: number | null }): number | null {
  return item.unit === 'pc' && item.packCount !== null && item.packCount >= 2
    ? item.packCount
    : null;
}

/** Whole cases and loose pieces of a quantity counted by the piece ("4 cases + 3"); null without a pack count. */
export function packsAndPieces(
  quantity: string,
  item: { unit: StockUnit; packCount: number | null },
): { packs: number; pieces: number } | null {
  const size = countPackSize(item);
  const value = Number(quantity);
  if (size === null || !Number.isInteger(value) || value < 0) return null;
  return { packs: Math.floor(value / size), pieces: value % size };
}

/** Units a recipe may give an item's content in (ADR 0087). */
export const CONTENT_UNITS = ['g', 'kg', 'ml', 'l'] as const;
export type ContentUnit = (typeof CONTENT_UNITS)[number];

/** Each content unit in its dimension's smallest unit. */
const CONTENT: Record<ContentUnit, { dimension: 'mass' | 'volume'; base: number }> = {
  g: { dimension: 'mass', base: 1 },
  kg: { dimension: 'mass', base: 1000 },
  ml: { dimension: 'volume', base: 1 },
  l: { dimension: 'volume', base: 1000 },
};

/**
 * How a quantity in `contentUnit` becomes pieces of an item counted by the piece with a content per piece
 * (`packSize packUnit`, e.g. a 0.7 l bottle): pieces = quantity × scale ÷ packSize. Null when the item has no content
 * of that dimension (40 ml of a bottle sold by the kg can't be booked).
 */
export function contentConversion(
  contentUnit: ContentUnit,
  item: { unit: StockUnit; packSize: string | null; packUnit: StockUnit | null },
): { scale: number; packSize: string } | null {
  if (item.unit !== 'pc' || item.packSize === null || item.packUnit === null) return null;
  const from = CONTENT[contentUnit];
  const to = (CONTENT as Partial<Record<StockUnit, (typeof CONTENT)[ContentUnit]>>)[item.packUnit];
  if (!to || to.dimension !== from.dimension || Number(item.packSize) <= 0) return null;
  return { scale: from.base / to.base, packSize: item.packSize };
}
