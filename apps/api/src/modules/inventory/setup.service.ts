import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type {
  BarcodeLookup,
  ListLotsQuery,
  StockLot,
  CreateStockItemRequest,
  CreateWarehouseRequest,
  ListStockItemsQuery,
  ListWarehousesQuery,
  StockItem,
  StockUnit,
  UpdateStockItemRequest,
  UpdateWarehouseRequest,
  Warehouse,
} from '@durby/shared';
import {
  BARCODE_PATTERN,
  countPackSize,
  STOCK_LOT_LIST_LIMIT,
  unitChangeAllowed,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { SettingsService } from '../../platform/config/settings';
import { IdempotencyService } from '../../platform/idempotency';
import { createWarehouseSite, renameWarehouseSite } from '../../platform/organization';
import { AccessService } from '../../platform/rbac';
import { CatalogService } from '../catalog';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { inventoryErrors, isForeignKeyViolation, isUniqueViolation } from './inventory-errors';
import { recipeItemQuantity } from './item-rules';

const WAREHOUSE_SELECT = {
  id: true,
  locationId: true,
  name: true,
  sortOrder: true,
  suppliesStation: true,
  isTransit: true,
  isMain: true,
  suppliesLocationIds: true,
  archivedAt: true,
} as const;

export const ITEM_SELECT = {
  id: true,
  name: true,
  sku: true,
  unit: true,
  minQuantity: true,
  parentItemId: true,
  variantValues: true,
  salePrice: true,
  categoryId: true,
  brand: true,
  packCount: true,
  packSize: true,
  packUnit: true,
  barcodes: { select: { code: true, isCase: true }, orderBy: { code: 'asc' } },
  tracksLots: true,
  archivedAt: true,
} as const;

type WarehouseRow = Omit<Warehouse, 'archivedAt'> & { archivedAt: Date | null };
export type ItemRow = {
  id: string;
  name: string;
  sku: string | null;
  unit: StockUnit;
  minQuantity: { toFixed(digits: number): string } | null;
  parentItemId: string | null;
  variantValues: string[];
  salePrice: { toFixed(digits: number): string } | null;
  categoryId: string | null;
  brand: string | null;
  packCount: number | null;
  packSize: { toFixed(digits: number): string } | null;
  packUnit: StockUnit | null;
  barcodes: { code: string; isCase: boolean }[];
  tracksLots: boolean;
  archivedAt: Date | null;
};

/** The audit snapshot of an item: variant values joined in order (snapshots sort string arrays). */
export const itemSnapshot = (item: StockItem) =>
  snapshot('stock_item', {
    ...item,
    variantValues: item.variantValues.join(' / '),
    // Codes as text, case codes marked (ADR 0088).
    barcodes: item.barcodes.map((b) => (b.case ? `${b.code} (case)` : b.code)).join(', '),
  });

/**
 * Warehouses per location and organization-wide stock items (docs/modules/inventory.md). Archived,
 * never deleted. Warehouses are checked at their location: one the caller can't read doesn't exist
 * for them (404); one they can read but not manage is 403.
 */
@Injectable()
export class InventorySetupService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly catalog: CatalogService,
    private readonly settings: SettingsService,
  ) {}

  async listWarehouses(query: ListWarehousesQuery): Promise<Warehouse[]> {
    const scope = await this.access.locationIdsFor('inventory.stock.read');
    // Limited to some warehouses (ADR 0057): those, and the transit one (the road between warehouses).
    const own = await this.access.warehouseIds();
    let locations: 'all' | string[] = scope;
    if (query.locationId) {
      locations = scope === 'all' || scope.includes(query.locationId) ? [query.locationId] : [];
    }
    if (locations !== 'all' && locations.length === 0) return [];
    const rows = await this.db.warehouse.findMany({
      where: {
        // At their branches, and the warehouses that supply those branches: the main one, and any ticked for them
        // (ADR 0067). A branch manager sees where their requests come from (read only, as the stock is checked).
        ...(locations === 'all'
          ? {}
          : {
              OR: [
                { locationId: { in: locations } },
                { isMain: true },
                { suppliesLocationIds: { hasSome: locations } },
              ],
            }),
        ...(own ? { AND: [{ OR: [{ id: { in: [...own] } }, { isTransit: true }] }] } : {}),
        ...(query.includeArchived ? {} : { archivedAt: null }),
      },
      select: WAREHOUSE_SELECT,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(warehouseResponse);
  }

  async createWarehouse(body: CreateWarehouseRequest): Promise<Warehouse> {
    const { tenantId, userId } = this.tenantContext.require();
    if (body.locationId === undefined) {
      // A place of its own (ADR 0068) is in nobody's location list yet: for who creates warehouses everywhere.
      if ((await this.access.locationIdsFor('inventory.warehouses.create')) !== 'all') {
        throw inventoryErrors.mainWarehouseNotAllowed();
      }
    } else {
      const location = await this.db.location.findUnique({
        where: { id: body.locationId },
        select: { id: true },
      });
      if (!location) throw inventoryErrors.locationNotFound();
      await this.access.assert('inventory.warehouses.create', { locationId: body.locationId });
    }
    const supplies = body.suppliesLocationIds ?? [];
    if (body.isMain || supplies.length > 0) await this.assertChoosesSupply();
    if (body.isMain && supplies.length > 0) throw inventoryErrors.suppliesInvalid();
    return this.unique(inventoryErrors.warehouseNameTaken, () =>
      this.db.$transaction(async (tx) => {
        const locationId =
          body.locationId ??
          (await createWarehouseSite(tx, this.audit, tenantId, userId, body.name)).id;
        if (body.isMain) await this.stepDownMain(tx, userId, null);
        if (supplies.length > 0) {
          await this.releaseSupplies(tx, userId, null, locationId, supplies);
        }
        const row = await tx.warehouse.create({
          data: {
            tenantId,
            locationId,
            name: body.name,
            sortOrder: body.sortOrder ?? 0,
            isMain: body.isMain ?? false,
            suppliesLocationIds: supplies,
          },
          select: WAREHOUSE_SELECT,
        });
        await this.audit.record(tx, {
          action: 'inventory.warehouse.created',
          actor: auditActor.user(userId),
          entityId: row.id,
          after: snapshot('warehouse', row),
        });
        const response = warehouseResponse(row);
        await this.idempotency.completeInTransaction(tx, response);
        return response;
      }),
    );
  }

  async updateWarehouse(id: string, body: UpdateWarehouseRequest): Promise<Warehouse> {
    const { userId } = this.tenantContext.require();
    const found = await this.db.warehouse.findUnique({
      where: { id },
      select: { id: true, locationId: true },
    });
    if (!found || !(await this.access.canAtWarehouse('inventory.stock.read', found))) {
      throw inventoryErrors.warehouseNotFound();
    }
    await this.access.assertAtWarehouse('inventory.warehouses.edit', found);
    // Which branches it supplies (ADR 0053, 0067): chosen only by someone who edits warehouses everywhere.
    if (body.isMain !== undefined || body.suppliesLocationIds !== undefined) {
      await this.assertChoosesSupply();
    }
    if (body.isMain && (body.suppliesLocationIds?.length ?? 0) > 0) {
      throw inventoryErrors.suppliesInvalid();
    }
    return this.unique(inventoryErrors.warehouseNameTaken, () =>
      this.db.$transaction(async (tx) => {
        const current = await tx.warehouse.findUniqueOrThrow({
          where: { id },
          select: WAREHOUSE_SELECT,
        });
        const data = {
          name: body.name ?? current.name,
          sortOrder: body.sortOrder ?? current.sortOrder,
          suppliesStation:
            body.suppliesStation === undefined ? current.suppliesStation : body.suppliesStation,
          archivedAt: archivedAt(current.archivedAt, body.archived),
          // Never the transit one; an archived warehouse stops being the main one.
          isMain: !current.isTransit && (body.isMain ?? current.isMain),
          // Main supplies every branch, so no list; supplying some branches makes it not the main one (ADR 0067).
          suppliesLocationIds: body.suppliesLocationIds ?? current.suppliesLocationIds,
        };
        if (body.suppliesLocationIds !== undefined && body.suppliesLocationIds.length > 0) {
          if (current.isTransit) throw inventoryErrors.suppliesInvalid();
          if (body.isMain === undefined) data.isMain = false;
        }
        if (data.isMain) data.suppliesLocationIds = [];
        // An archived warehouse supplies nobody: its branches go back to the main one.
        if (data.archivedAt !== null) {
          data.isMain = false;
          data.suppliesLocationIds = [];
        }
        // One active main warehouse per organization (warehouses_one_main_key): the previous one steps down.
        if (data.isMain && !current.isMain) await this.stepDownMain(tx, userId, id);
        // One supplier per branch: a branch ticked here leaves the warehouse that supplied it.
        if (data.suppliesLocationIds.length > 0) {
          const added = data.suppliesLocationIds.filter(
            (l) => !current.suppliesLocationIds.includes(l),
          );
          await this.releaseSupplies(
            tx,
            userId,
            id,
            current.locationId,
            data.suppliesLocationIds,
            added,
          );
        }
        // One active warehouse per location supplies each station (the partial unique index).
        if (data.suppliesStation && data.archivedAt === null) {
          const other = await tx.warehouse.findFirst({
            where: {
              locationId: current.locationId,
              suppliesStation: data.suppliesStation,
              archivedAt: null,
              id: { not: id },
            },
            select: { id: true },
          });
          if (other) throw inventoryErrors.stationTaken();
        }
        const before = snapshot('warehouse', current);
        if (
          JSON.stringify(before) === JSON.stringify(snapshot('warehouse', { ...current, ...data }))
        ) {
          return warehouseResponse(current);
        }
        const row = await tx.warehouse.update({ where: { id }, data, select: WAREHOUSE_SELECT });
        // Its own place (ADR 0068) is named like it.
        if (data.name !== current.name) {
          const { tenantId } = this.tenantContext.require();
          await renameWarehouseSite(
            tx,
            this.audit,
            tenantId,
            userId,
            current.locationId,
            data.name,
          );
        }
        await this.audit.record(tx, {
          action: 'inventory.warehouse.updated',
          actor: auditActor.user(userId),
          entityId: id,
          before,
          after: snapshot('warehouse', row),
        });
        return warehouseResponse(row);
      }),
    );
  }

  /** Choosing who supplies which branch (ADR 0053, 0067) needs warehouses edited everywhere. */
  private async assertChoosesSupply(): Promise<void> {
    if ((await this.access.locationIdsFor('inventory.warehouses.edit')) !== 'all') {
      throw inventoryErrors.mainWarehouseNotAllowed();
    }
  }

  /** The active main warehouse (other than `keep`) stops being it; audited. */
  private async stepDownMain(tx: TenantTransactionClient, userId: string, keep: string | null) {
    const previous = await tx.warehouse.findMany({
      where: { isMain: true, archivedAt: null, ...(keep ? { id: { not: keep } } : {}) },
      select: WAREHOUSE_SELECT,
    });
    for (const other of previous) {
      const row = await tx.warehouse.update({
        where: { id: other.id },
        data: { isMain: false },
        select: WAREHOUSE_SELECT,
      });
      await this.audit.record(tx, {
        action: 'inventory.warehouse.updated',
        actor: auditActor.user(userId),
        entityId: other.id,
        before: snapshot('warehouse', other),
        after: snapshot('warehouse', row),
      });
    }
  }

  /**
   * Before `self` (null: being created, at `ownLocationId`) supplies `locationIds`: they must be existing locations
   * other than its own, and each of `moved` (default: all) leaves the warehouse that supplied it, audited. Under an
   * organization-wide lock, so two edits can't give one branch two suppliers.
   */
  private async releaseSupplies(
    tx: TenantTransactionClient,
    userId: string,
    self: string | null,
    ownLocationId: string,
    locationIds: readonly string[],
    moved: readonly string[] = locationIds,
  ) {
    const { tenantId } = this.tenantContext.require();
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`warehouse_supplies:${tenantId}`}, 0))`;
    if (locationIds.includes(ownLocationId)) throw inventoryErrors.suppliesInvalid();
    const found = await tx.location.count({ where: { id: { in: [...locationIds] } } });
    if (found !== locationIds.length) throw inventoryErrors.locationNotFound();
    if (moved.length === 0) return;
    const others = await tx.warehouse.findMany({
      where: {
        suppliesLocationIds: { hasSome: [...moved] },
        ...(self ? { id: { not: self } } : {}),
      },
      select: WAREHOUSE_SELECT,
    });
    for (const other of others) {
      const row = await tx.warehouse.update({
        where: { id: other.id },
        data: { suppliesLocationIds: other.suppliesLocationIds.filter((l) => !moved.includes(l)) },
        select: WAREHOUSE_SELECT,
      });
      await this.audit.record(tx, {
        action: 'inventory.warehouse.updated',
        actor: auditActor.user(userId),
        entityId: other.id,
        before: snapshot('warehouse', other),
        after: snapshot('warehouse', row),
      });
    }
  }

  async listItems(query: ListStockItemsQuery): Promise<StockItem[]> {
    const rows = await this.db.stockItem.findMany({
      where: query.includeArchived ? {} : { archivedAt: null },
      select: ITEM_SELECT,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const prices = await this.seesPrices();
    return rows.map((row) => priced(itemResponse(row), prices));
  }

  /**
   * Whether the caller sees prices and values (ADR 0060): inventory.prices.read at any of their locations. A member's
   * location limits hold for all of their keys alike, so that is where they read stock too.
   */
  private async seesPrices(): Promise<boolean> {
    const at = await this.access.locationIdsFor('inventory.prices.read');
    return at === 'all' || at.length > 0;
  }

  /**
   * Turns lot tracking on or off (ADR 0089). On: what each warehouse holds becomes one lot with the level's date. Off:
   * only once no lot holds anything (409), and the empty lots go.
   */
  private async switchLots(
    tx: TenantTransactionClient,
    itemId: string,
    on: boolean,
  ): Promise<void> {
    const { tenantId } = this.tenantContext.require();
    if (on) {
      const levels = await tx.stockLevel.findMany({
        where: { itemId, quantity: { gt: 0 } },
        select: { warehouseId: true, quantity: true, expiresOn: true },
      });
      if (levels.length > 0) {
        await tx.stockLot.createMany({
          data: levels.map((l) => ({
            tenantId,
            warehouseId: l.warehouseId,
            itemId,
            expiresOn: l.expiresOn,
            quantity: l.quantity,
          })),
        });
      }
      return;
    }
    const held = await tx.stockLot.findFirst({
      where: { itemId, quantity: { gt: 0 } },
      select: { id: true },
    });
    if (held) throw inventoryErrors.itemHasStock();
  }

  /**
   * Lots in stock, and for items without lots what each warehouse holds with its earliest date (ADR 0110), earliest
   * best-before first; what has no date comes last (lots only).
   */
  async listLots(query: ListLotsQuery): Promise<StockLot[]> {
    const locations = await this.access.locationIdsFor('inventory.stock.read');
    if (locations !== 'all' && locations.length === 0) return [];
    const own = await this.access.warehouseIds();
    const until =
      query.expiringWithinDays === undefined
        ? null
        : new Date(Date.now() + query.expiringWithinDays * 86_400_000);
    const where = {
      quantity: { gt: 0 },
      ...(query.itemId ? { itemId: query.itemId } : {}),
      ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
      ...(own
        ? {
            AND: [{ warehouseId: { in: [...own] } }],
          }
        : {}),
      ...(locations === 'all' ? {} : { warehouse: { locationId: { in: locations } } }),
    };
    const select = {
      warehouseId: true,
      itemId: true,
      expiresOn: true,
      quantity: true,
      warehouse: { select: { name: true } },
      item: { select: { name: true, unit: true } },
    } as const;
    const dated = { not: null, ...(until ? { lte: until } : {}) };
    const [lots, levels] = await Promise.all([
      this.db.stockLot.findMany({
        where: {
          ...where,
          item: { archivedAt: null, tracksLots: true },
          ...(until ? { expiresOn: dated } : {}),
        },
        select: { ...select, id: true, lotNumber: true },
        orderBy: [{ expiresOn: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
        take: STOCK_LOT_LIST_LIMIT,
      }),
      this.db.stockLevel.findMany({
        where: { ...where, item: { archivedAt: null, tracksLots: false }, expiresOn: dated },
        select,
        orderBy: [{ expiresOn: 'asc' }, { itemId: 'asc' }],
        take: STOCK_LOT_LIST_LIMIT,
      }),
    ]);
    const rows = [
      ...lots.map((r) => ({ ...r, tracksLots: true })),
      // A level has no id of its own: the item's, unique within its warehouse.
      ...levels.map((r) => ({ ...r, id: r.itemId, lotNumber: null, tracksLots: false })),
    ].map((r) => ({
      id: r.id,
      warehouseId: r.warehouseId,
      warehouseName: r.warehouse.name,
      itemId: r.itemId,
      itemName: r.item.name,
      unit: r.item.unit,
      lotNumber: r.lotNumber,
      expiresOn: r.expiresOn ? r.expiresOn.toISOString().slice(0, 10) : null,
      quantity: r.quantity.toFixed(3),
      tracksLots: r.tracksLots,
    }));
    const key = (r: StockLot) => r.expiresOn ?? '9999';
    return rows
      .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
      .slice(0, STOCK_LOT_LIST_LIMIT);
  }

  async lookupBarcode(code: string): Promise<BarcodeLookup> {
    if (!BARCODE_PATTERN.test(code)) throw inventoryErrors.barcodeNotFound();
    const row = await this.db.stockItemBarcode.findUnique({
      where: { tenantId_code: { tenantId: this.tenantContext.require().tenantId, code } },
      select: { isCase: true, item: { select: { id: true, name: true, archivedAt: true } } },
    });
    if (!row || row.item.archivedAt) throw inventoryErrors.barcodeNotFound();
    return { itemId: row.item.id, itemName: row.item.name, case: row.isCase };
  }

  async createItem(body: CreateStockItemRequest): Promise<StockItem> {
    const { tenantId, userId } = this.tenantContext.require();
    if (body.categoryId) await this.catalog.assertActiveCategory(body.categoryId);
    // A sale price only from someone who sees prices (ADR 0060).
    const prices = await this.seesPrices();
    return this.unique(inventoryErrors.itemNameTaken, () =>
      this.db.$transaction(async (tx) => {
        const row = await tx.stockItem.create({
          data: {
            tenantId,
            name: body.name,
            sku: body.sku ?? null,
            unit: body.unit,
            minQuantity: body.minQuantity ?? null,
            salePrice: prices ? (body.salePrice ?? null) : null,
            categoryId: body.categoryId ?? null,
            brand: body.brand ?? null,
            packCount: body.packCount ?? null,
            packSize: body.packSize ?? null,
            packUnit: body.packUnit ?? null,
            tracksLots:
              body.tracksLots ?? (await this.settings.get('inventory.trackLotsByDefault', {}, tx)),
          },
          select: ITEM_SELECT,
        });
        if (body.barcodes?.length) {
          await setBarcodes(tx, tenantId, row, body.barcodes);
          row.barcodes = await tx.stockItemBarcode.findMany({
            where: { itemId: row.id },
            select: { code: true, isCase: true },
            orderBy: { code: 'asc' },
          });
        }
        const item = itemResponse(row);
        await this.audit.record(tx, {
          action: 'inventory.stock_item.created',
          actor: auditActor.user(userId),
          entityId: row.id,
          after: itemSnapshot(item),
        });
        const response = priced(item, prices);
        await this.idempotency.completeInTransaction(tx, response);
        return response;
      }),
    );
  }

  /**
   * Deletes an item that has never been stocked, sold or used in a recipe. Stock history is append-only (ADR 0027),
   * so an item with any history is refused: it can be archived instead.
   */
  async deleteItem(id: string): Promise<void> {
    const { userId } = this.tenantContext.require();
    await this.db.$transaction(async (tx) => {
      const current = await tx.stockItem.findUnique({ where: { id }, select: ITEM_SELECT });
      if (!current) throw inventoryErrors.itemNotFound([id]);
      try {
        await tx.stockItem.delete({ where: { id } });
      } catch (error) {
        if (isForeignKeyViolation(error)) throw inventoryErrors.itemInUse();
        throw error;
      }
      await this.audit.record(tx, {
        action: 'inventory.stock_item.deleted',
        actor: auditActor.user(userId),
        entityId: id,
        before: itemSnapshot(itemResponse(current)),
      });
    });
  }

  /**
   * Deletes an item with its whole stock history (ADR 0079, owners): its movements, its lines on stock requests and
   * vendor invoices, documents left empty and its levels, through purge_stock_item (the one exception to the
   * append-only ledger). Refused for items in a recipe, bill of materials or sales order, or with variants.
   */
  async purgeItem(id: string): Promise<void> {
    const { userId } = this.tenantContext.require();
    await this.db.$transaction(async (tx) => {
      const current = await tx.stockItem.findUnique({ where: { id }, select: ITEM_SELECT });
      if (!current) throw inventoryErrors.itemNotFound([id]);
      try {
        await tx.$queryRaw`SELECT purge_stock_item(${id}::uuid) AS result`;
      } catch (error) {
        const reason = /item_purge:([a-z_]+)/.exec(String((error as Error)?.message))?.[1];
        if (reason === 'not_found') throw inventoryErrors.itemNotFound([id]);
        if (reason) throw inventoryErrors.itemPurgeRefused(reason);
        throw error;
      }
      await this.audit.record(tx, {
        action: 'inventory.stock_item.purged',
        actor: auditActor.user(userId),
        entityId: id,
        before: itemSnapshot(itemResponse(current)),
      });
    });
  }

  async updateItem(id: string, body: UpdateStockItemRequest): Promise<StockItem> {
    const { userId } = this.tenantContext.require();
    if (body.categoryId) await this.catalog.assertActiveCategory(body.categoryId);
    // Without prices the sale price stays as it is, whatever is sent (ADR 0060).
    const prices = await this.seesPrices();
    return this.unique(inventoryErrors.itemNameTaken, () =>
      this.db.$transaction(async (tx) => {
        const current = await tx.stockItem.findUnique({ where: { id }, select: ITEM_SELECT });
        if (!current) throw inventoryErrors.itemNotFound([id]);
        if (body.unit !== undefined && body.unit !== current.unit) {
          const moved = await tx.stockMovement.findFirst({
            where: { itemId: id },
            select: { id: true },
          });
          // Counted units relabel freely (Stück → box keeps the number); weight and volume stay once moved.
          if (!unitChangeAllowed(current.unit, body.unit, moved !== null)) {
            throw inventoryErrors.unitLocked();
          }
        }
        const before = itemResponse(current);
        const next: StockItem = {
          ...before,
          name: body.name ?? before.name,
          sku: body.sku === undefined ? before.sku : body.sku,
          unit: body.unit ?? before.unit,
          minQuantity:
            body.minQuantity === undefined
              ? before.minQuantity
              : body.minQuantity === null
                ? null
                : fixed3(body.minQuantity),
          salePrice:
            body.salePrice === undefined || !prices
              ? before.salePrice
              : body.salePrice === null
                ? null
                : new Decimal(body.salePrice).toFixed(2),
          categoryId: body.categoryId === undefined ? before.categoryId : body.categoryId,
          brand: body.brand === undefined ? before.brand : body.brand,
          packCount: body.packCount === undefined ? before.packCount : body.packCount,
          packSize:
            body.packSize === undefined
              ? before.packSize
              : body.packSize === null
                ? null
                : fixed3(body.packSize),
          packUnit: body.packUnit === undefined ? before.packUnit : body.packUnit,
          barcodes:
            body.barcodes === undefined
              ? before.barcodes
              : [...body.barcodes]
                  .map((b) => ({ code: b.code, case: b.case === true }))
                  .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)),
          tracksLots: body.tracksLots ?? before.tracksLots,
          archivedAt: archivedAt(current.archivedAt, body.archived)?.toISOString() ?? null,
        };
        if (next.tracksLots !== before.tracksLots) await this.switchLots(tx, id, next.tracksLots);
        // Recipes taking it by content need that content to stay convertible (ADR 0087).
        if (
          next.unit !== before.unit ||
          next.packSize !== before.packSize ||
          next.packUnit !== before.packUnit
        ) {
          const byContent = await tx.recipeLine.findMany({
            where: { itemId: id, contentUnit: { not: null } },
            select: { productId: true, contentUnit: true },
          });
          const broken = byContent.filter(
            (r) =>
              recipeItemQuantity(new Decimal(1), r.contentUnit as never, {
                unit: next.unit,
                packSize: next.packSize === null ? null : new Decimal(next.packSize),
                packUnit: next.packUnit,
              }) === null,
          );
          if (broken.length > 0)
            throw inventoryErrors.contentInRecipe(broken.map((r) => r.productId));
        }
        if (JSON.stringify(itemSnapshot(before)) === JSON.stringify(itemSnapshot(next))) {
          return priced(before, prices);
        }
        if (body.barcodes !== undefined) {
          await setBarcodes(
            tx,
            this.tenantContext.require().tenantId,
            { id, unit: next.unit, packCount: next.packCount },
            next.barcodes,
          );
        } else if (
          before.barcodes.some((b) => b.case) &&
          countPackSize({ unit: next.unit, packCount: next.packCount }) === null
        ) {
          // Its case codes need a pack count (ADR 0088).
          throw inventoryErrors.unitMismatch([id]);
        }
        const row = await tx.stockItem.update({
          where: { id },
          data: {
            name: next.name,
            sku: next.sku,
            unit: next.unit,
            minQuantity: next.minQuantity,
            salePrice: next.salePrice,
            categoryId: next.categoryId,
            brand: next.brand,
            packCount: next.packCount,
            packSize: next.packSize,
            packUnit: next.packUnit,
            tracksLots: next.tracksLots,
            archivedAt: archivedAt(current.archivedAt, body.archived),
          },
          select: ITEM_SELECT,
        });
        const after = itemResponse(row);
        await this.audit.record(tx, {
          action: 'inventory.stock_item.updated',
          actor: auditActor.user(userId),
          entityId: id,
          before: itemSnapshot(before),
          after: itemSnapshot(after),
        });
        return priced(after, prices);
      }),
    );
  }

  private async unique<T>(taken: () => Error, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (isUniqueViolation(error)) throw taken();
      throw error;
    }
  }
}

/** `archived`: true archives (keeping the first archive time), false restores, absent keeps. */
function archivedAt(current: Date | null, archived: boolean | undefined): Date | null {
  if (archived === undefined) return current;
  if (!archived) return null;
  return current ?? new Date();
}

/** A decimal string with exactly 3 decimals, as the column stores it. */
function fixed3(value: string): string {
  const [whole = '0', fraction = ''] = value.split('.');
  return `${whole}.${fraction.padEnd(3, '0')}`;
}

function warehouseResponse(row: WarehouseRow): Warehouse {
  return { ...row, archivedAt: row.archivedAt?.toISOString() ?? null };
}

/** An item as the caller may see it (ADR 0060): no sale price without inventory.prices.read. */
const priced = (item: StockItem, prices: boolean): StockItem =>
  prices ? item : { ...item, salePrice: null };

export function itemResponse(row: ItemRow): StockItem {
  return {
    id: row.id,
    name: row.name,
    sku: row.sku,
    unit: row.unit,
    minQuantity: row.minQuantity?.toFixed(3) ?? null,
    parentItemId: row.parentItemId,
    variantValues: row.variantValues,
    salePrice: row.salePrice?.toFixed(2) ?? null,
    categoryId: row.categoryId,
    brand: row.brand,
    packCount: row.packCount,
    packSize: row.packSize?.toFixed(3) ?? null,
    packUnit: row.packUnit,
    barcodes: row.barcodes.map((b) => ({ code: b.code, case: b.isCase })),
    tracksLots: row.tracksLots,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

/**
 * Replaces an item's barcodes (ADR 0088): codes are unique in the organization (409 with the item that has one),
 * case codes only on an item counted in its own cases.
 */
export async function setBarcodes(
  tx: TenantTransactionClient,
  tenantId: string,
  item: { id: string; unit: StockUnit; packCount: number | null },
  barcodes: { code: string; case?: boolean }[],
): Promise<void> {
  if (barcodes.some((b) => b.case) && countPackSize(item) === null) {
    throw inventoryErrors.unitMismatch([item.id]);
  }
  const taken = await tx.stockItemBarcode.findFirst({
    where: { code: { in: barcodes.map((b) => b.code) }, itemId: { not: item.id } },
    select: { code: true, item: { select: { name: true } } },
  });
  if (taken) throw inventoryErrors.barcodeTaken(taken.code, taken.item.name);
  await tx.stockItemBarcode.deleteMany({ where: { itemId: item.id } });
  await tx.stockItemBarcode.createMany({
    data: barcodes.map((b) => ({
      tenantId,
      itemId: item.id,
      code: b.code,
      isCase: b.case === true,
    })),
  });
}
