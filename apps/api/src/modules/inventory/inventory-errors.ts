import { HttpStatus } from '@nestjs/common';
import type { DataImportProblemRow } from '@durby/shared';
import { ApiError } from '../../platform/http';

/** Error codes of the inventory module (docs/modules/inventory.md → Errors). */
export const inventoryErrors = {
  warehouseNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'inventory.warehouse_not_found', 'Warehouse not found.'),
  locationNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'inventory.location_not_found', 'Location not found.'),
  itemNotFound: (itemIds: string[] = []) =>
    new ApiError(
      HttpStatus.NOT_FOUND,
      'inventory.item_not_found',
      'Some stock items are unknown or archived.',
      { itemIds },
    ),
  documentNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'inventory.document_not_found', 'Stock document not found.'),
  warehouseNameTaken: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.warehouse_name_taken',
      'This location already has a warehouse with this name.',
    ),
  itemNameTaken: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.item_name_taken',
      'A stock item with this name already exists.',
    ),
  insufficientStock: (itemIds: string[]) =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.insufficient_stock',
      'Not enough stock for some items.',
      { itemIds },
    ),
  itemInUse: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.item_in_use',
      'This item has stock history, so it can only be archived.',
    ),
  /** ADR 0079: the item is in a recipe, a bill of materials or a sales order, or has variants. */
  itemPurgeRefused: (reason: string) =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.item_purge_refused',
      'This item is used in a recipe, a bill of materials or a sales order, or has variants: change those first.',
      { reason },
    ),
  unitLocked: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.unit_locked',
      'The unit cannot change once the item has movements.',
    ),
  valuationUnsupported: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.valuation_unsupported',
      'FIFO valuation is not available yet.',
    ),
  productNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'inventory.product_not_found', 'Product not found.'),
  mainWarehouseNotAllowed: () =>
    new ApiError(
      HttpStatus.FORBIDDEN,
      'inventory.main_warehouse_not_allowed',
      'Only someone who edits warehouses at every location can choose the main warehouse.',
    ),
  suppliesInvalid: () =>
    new ApiError(
      HttpStatus.BAD_REQUEST,
      'inventory.supplies_invalid',
      'A warehouse supplies other locations, not its own; the main one supplies every branch.',
    ),
  stationTaken: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.station_taken',
      'Another warehouse at this location already supplies this station.',
    ),
  sameWarehouse: () =>
    new ApiError(
      HttpStatus.BAD_REQUEST,
      'inventory.same_warehouse',
      'A transfer needs two different warehouses.',
    ),
  // Step 5 (ADR 0038): units, variants, bills of materials and production.
  unitNotFound: (unitIds: string[] = []) =>
    new ApiError(
      HttpStatus.NOT_FOUND,
      'inventory.unit_not_found',
      'Some units are unknown or archived.',
      { unitIds },
    ),
  unitNameTaken: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.unit_name_taken',
      'A unit with this name already exists.',
    ),
  unitMismatch: (itemIds: string[]) =>
    new ApiError(
      HttpStatus.BAD_REQUEST,
      'inventory.unit_mismatch',
      "A unit's base unit must be the item's unit, and the converted quantity must not be zero.",
      { itemIds },
    ),
  attributeNotFound: (attributeIds: string[] = []) =>
    new ApiError(
      HttpStatus.NOT_FOUND,
      'inventory.attribute_not_found',
      'Some variant attributes or values are unknown or archived.',
      { attributeIds },
    ),
  attributeNameTaken: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.attribute_name_taken',
      'A variant attribute with this name already exists.',
    ),
  itemHasVariants: (itemIds: string[]) =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.item_has_variants',
      'Items with variants hold no stock themselves: use their variants.',
      { itemIds },
    ),
  variantNotAllowed: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.variant_not_allowed',
      'A variant cannot have variants of its own.',
    ),
  tooManyVariants: (max: number) =>
    new ApiError(
      HttpStatus.BAD_REQUEST,
      'inventory.too_many_variants',
      `At most ${max} variants can be generated at once.`,
      { max },
    ),
  /** A recipe takes the item by its content (ADR 0087): its content per piece keeps its dimension. */
  contentInRecipe: (productIds: string[]) =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.content_in_recipe',
      'A recipe uses this item by its content, so its content per piece must stay a weight or volume as it is.',
      { productIds },
    ),
  /** Receipt lines of items that track lots need a best-before date (ADR 0089). */
  expiryRequired: (itemIds: string[]) =>
    new ApiError(
      HttpStatus.BAD_REQUEST,
      'inventory.expiry_required',
      'Items that track lots need a best-before date on every receipt line.',
      { itemIds },
    ),
  /** Lot tracking is turned off only once nothing is left in lots. */
  itemHasStock: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.item_has_stock',
      'The item still has stock in lots.',
    ),
  barcodeTaken: (code: string, itemName: string) =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.barcode_taken',
      'Another item already has this barcode.',
      { code, itemName },
    ),
  barcodeNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'inventory.barcode_not_found', 'No item has this barcode.'),
  stockCountNotFound: () =>
    new ApiError(HttpStatus.NOT_FOUND, 'inventory.stock_count_not_found', 'Stock count not found.'),
  /** Submitted, approved or cancelled (or changed) meanwhile: reload. */
  stockCountClosed: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.stock_count_closed',
      'This stock count was submitted, approved or cancelled meanwhile.',
    ),
  stockCountLineNotFound: () =>
    new ApiError(
      HttpStatus.NOT_FOUND,
      'inventory.stock_count_line_not_found',
      'This item is not part of the stock count.',
    ),
  stockCountEmpty: () =>
    new ApiError(
      HttpStatus.CONFLICT,
      'inventory.stock_count_empty',
      'Count at least one item before submitting.',
    ),
  bomNotFound: () =>
    new ApiError(
      HttpStatus.NOT_FOUND,
      'inventory.bom_not_found',
      'This item has no bill of materials.',
    ),
  /** Import Data (ADR 0044 step 4): the rows' problems, refused as a whole. */
  importInvalid: (rows: DataImportProblemRow[]) =>
    new ApiError(
      HttpStatus.BAD_REQUEST,
      'inventory.import_invalid',
      'Some import rows are invalid.',
      {
        rows,
      },
    ),
  bomInvalid: () =>
    new ApiError(
      HttpStatus.BAD_REQUEST,
      'inventory.bom_invalid',
      'An item cannot be a component of its own bill of materials.',
    ),
};

/** Prisma's unique violation (here: the partial name indexes of the migration). */
/** Prisma's foreign-key violation: the item is still used by stock history (ADR 0027), so it can't be deleted. */
export function isForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2003'
  );
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}
