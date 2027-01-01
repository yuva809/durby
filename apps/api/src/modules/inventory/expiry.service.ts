import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type {
  ExpiryOptions,
  SetStockExpiryRequest,
  SetStockExpiryResponse,
  TrackLotsRequest,
  TrackLotsResponse,
  UndatedStock,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { SettingsService } from '../../platform/config/settings';
import { IdempotencyService } from '../../platform/idempotency';
import { AccessService } from '../../platform/rbac';
import {
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { inventoryErrors } from './inventory-errors';
import { earliestExpiry } from './lots';
import { ITEM_SELECT, itemResponse, itemSnapshot } from './setup.service';

const dateText = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
const toDate = (value: string) => new Date(`${value}T00:00:00.000Z`);

interface LotRow {
  id: string;
  item_id: string;
  lot_number: string | null;
  expires_on: Date | null;
  quantity: string;
  created_at: Date;
}

/**
 * Best-before dates of goods already in stock, and lot tracking for many items at once (docs/modules/inventory.md →
 * Best-before dates, ADR 0110). Dates and lots describe the stock: no quantity or value changes, so no stock document;
 * every change is audited.
 */
@Injectable()
export class ExpiryService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly settings: SettingsService,
  ) {}

  async options(): Promise<ExpiryOptions> {
    const [trackLotsByDefault, alertDays] = await Promise.all([
      this.settings.get('inventory.trackLotsByDefault'),
      this.settings.get('inventory.expiryAlertDays'),
    ]);
    return { trackLotsByDefault, alertDays };
  }

  /** What is in stock without a best-before date, by item name, in the warehouses the caller reads. */
  async undated(): Promise<UndatedStock[]> {
    const locations = await this.access.locationIdsFor('inventory.stock.read');
    if (locations !== 'all' && locations.length === 0) return [];
    const own = await this.access.warehouseIds();
    const where = {
      quantity: { gt: 0 },
      expiresOn: null,
      ...(own ? { warehouseId: { in: [...own] } } : {}),
      warehouse: {
        isTransit: false,
        archivedAt: null,
        ...(locations === 'all' ? {} : { locationId: { in: locations } }),
      },
    };
    const select = {
      warehouseId: true,
      itemId: true,
      quantity: true,
      warehouse: { select: { name: true } },
      item: { select: { name: true, sku: true, categoryId: true, unit: true } },
    } as const;
    const [levels, lots] = await Promise.all([
      this.db.stockLevel.findMany({
        where: { ...where, item: { tracksLots: false, archivedAt: null } },
        select,
      }),
      this.db.stockLot.findMany({
        where: { ...where, item: { tracksLots: true, archivedAt: null } },
        select,
      }),
    ]);
    const rows = new Map<string, UndatedStock>();
    const add = (list: typeof levels, tracksLots: boolean) => {
      for (const r of list) {
        const key = `${r.warehouseId}:${r.itemId}`;
        const held = rows.get(key)?.quantity ?? '0';
        rows.set(key, {
          warehouseId: r.warehouseId,
          warehouseName: r.warehouse.name,
          itemId: r.itemId,
          itemName: r.item.name,
          sku: r.item.sku,
          categoryId: r.item.categoryId,
          unit: r.item.unit,
          tracksLots,
          quantity: new Decimal(held).plus(r.quantity.toFixed(3)).toFixed(3),
        });
      }
    };
    add(levels, false);
    add(lots, true);
    return [...rows.values()].sort(
      (a, b) =>
        a.itemName.localeCompare(b.itemName) || a.warehouseName.localeCompare(b.warehouseName),
    );
  }

  /**
   * Gives stock its best-before date. An item without lots: the warehouse's date. With lots: those without a date,
   * oldest first, or the lot named; a `quantity` smaller than what there is splits the lot.
   */
  async setExpiry(body: SetStockExpiryRequest): Promise<SetStockExpiryResponse> {
    const { tenantId, userId } = this.tenantContext.require();
    const warehouse = await this.db.warehouse.findUnique({
      where: { id: body.warehouseId },
      select: { id: true, locationId: true, archivedAt: true, isTransit: true },
    });
    if (
      !warehouse ||
      warehouse.archivedAt ||
      warehouse.isTransit ||
      !(await this.access.canAtWarehouse('inventory.stock.read', warehouse))
    ) {
      throw inventoryErrors.warehouseNotFound();
    }
    await this.access.assertAtWarehouse('inventory.stock.adjust', warehouse);
    const itemIds = [...new Set(body.lines.map((l) => l.itemId))].sort();
    return this.db.$transaction(async (tx) => {
      // The levels first, in the order every stock document locks them; then their lots.
      const levels = await tx.$queryRaw<
        { item_id: string; quantity: string; expires_on: Date | null; tracks_lots: boolean }[]
      >`
        SELECT l.item_id::text, l.quantity::text, l.expires_on, i.tracks_lots
          FROM stock_levels l
          JOIN stock_items i ON i.id = l.item_id AND i.tenant_id = l.tenant_id
         WHERE l.warehouse_id = ${warehouse.id}::uuid
           AND l.item_id = ANY(${itemIds}::text[]::uuid[])
           AND l.quantity > 0
         ORDER BY l.item_id
           FOR UPDATE OF l`;
      const levelOf = new Map(levels.map((l) => [l.item_id, l]));
      const missing = itemIds.filter((id) => !levelOf.has(id));
      if (missing.length > 0) throw inventoryErrors.insufficientStock(missing);
      const lots = await tx.$queryRaw<LotRow[]>`
        SELECT id::text, item_id::text, lot_number, expires_on, quantity::text, created_at
          FROM stock_lots
         WHERE warehouse_id = ${warehouse.id}::uuid
           AND item_id = ANY(${itemIds}::text[]::uuid[])
           AND quantity > 0
         ORDER BY created_at, id
           FOR UPDATE`;

      for (const line of body.lines) {
        const level = levelOf.get(line.itemId)!;
        let before: { lotNumber: string | null; expiresOn: string | null };
        let quantity = new Decimal(level.quantity);
        if (!level.tracks_lots) {
          before = { lotNumber: null, expiresOn: dateText(level.expires_on) };
          level.expires_on = toDate(line.expiresOn);
        } else {
          const sources = lots.filter(
            (l) =>
              l.item_id === line.itemId &&
              (line.lotId ? l.id === line.lotId : l.expires_on === null),
          );
          const held = sources.reduce((sum, l) => sum.plus(l.quantity), new Decimal(0));
          quantity = line.quantity ? new Decimal(line.quantity) : held;
          if (quantity.isZero() || quantity.greaterThan(held)) {
            throw inventoryErrors.insufficientStock([line.itemId]);
          }
          before = {
            lotNumber: sources[0]!.lot_number,
            expiresOn: dateText(sources[0]!.expires_on),
          };
          await this.dateLots(tx, tenantId, warehouse.id, lots, sources, quantity, line);
        }
        const common = {
          itemId: line.itemId,
          warehouseId: warehouse.id,
          quantity: quantity.toFixed(3),
        };
        await this.audit.record(tx, {
          action: 'inventory.stock_expiry.set',
          actor: auditActor.user(userId),
          entityId: line.itemId,
          before: snapshot('stock_expiry', { ...common, ...before }),
          after: snapshot('stock_expiry', {
            ...common,
            lotNumber: level.tracks_lots ? (line.lotNumber ?? before.lotNumber) : null,
            expiresOn: line.expiresOn,
          }),
        });
      }

      for (const level of levels) {
        // With lots the warehouse's date is its earliest lot's.
        const own = lots
          .filter((l) => l.item_id === level.item_id)
          .map((l) => ({
            id: l.id,
            lotNumber: l.lot_number,
            expiresOn: dateText(l.expires_on),
            quantity: new Decimal(l.quantity),
            createdAt: l.created_at,
          }));
        const earliest = level.tracks_lots ? earliestExpiry(own) : dateText(level.expires_on);
        await tx.stockLevel.update({
          where: {
            tenantId_warehouseId_itemId: {
              tenantId,
              warehouseId: warehouse.id,
              itemId: level.item_id,
            },
          },
          data: { expiresOn: earliest ? toDate(earliest) : null },
          select: { itemId: true },
        });
      }
      const response = { updated: body.lines.length };
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** `quantity` of the source lots gets the line's date: whole lots in place, the last one split when only part of it. */
  private async dateLots(
    tx: TenantTransactionClient,
    tenantId: string,
    warehouseId: string,
    lots: LotRow[],
    sources: LotRow[],
    quantity: Decimal,
    line: SetStockExpiryRequest['lines'][number],
  ): Promise<void> {
    const expiresOn = toDate(line.expiresOn);
    let rest = quantity;
    for (const lot of sources) {
      if (rest.isZero()) break;
      const take = Decimal.min(rest, lot.quantity);
      rest = rest.minus(take);
      const lotNumber = line.lotNumber ?? lot.lot_number;
      if (take.equals(lot.quantity)) {
        await tx.stockLot.update({ where: { id: lot.id }, data: { expiresOn, lotNumber } });
        lot.expires_on = expiresOn;
        lot.lot_number = lotNumber;
        continue;
      }
      lot.quantity = new Decimal(lot.quantity).minus(take).toFixed(3);
      await tx.stockLot.update({ where: { id: lot.id }, data: { quantity: lot.quantity } });
      const created = await tx.stockLot.create({
        data: {
          tenantId,
          warehouseId,
          itemId: line.itemId,
          lotNumber,
          expiresOn,
          quantity: take.toFixed(3),
        },
        select: { id: true, createdAt: true },
      });
      lots.push({
        id: created.id,
        item_id: line.itemId,
        lot_number: lotNumber,
        expires_on: expiresOn,
        quantity: take.toFixed(3),
        created_at: created.createdAt,
      });
    }
  }

  /**
   * Lot tracking on or off for many items (ADR 0089 §5 for each): on, what each warehouse holds becomes one lot with its
   * date; off, only for items with nothing left in lots, the others are kept and counted.
   */
  async trackLots(body: TrackLotsRequest): Promise<TrackLotsResponse> {
    const { tenantId, userId } = this.tenantContext.require();
    return this.db.$transaction(async (tx) => {
      // The stock levels first, like every stock document: none books between reading the stock and making its lots.
      await tx.$queryRaw`
        SELECT 1 FROM stock_levels WHERE item_id = ANY(${body.itemIds}::text[]::uuid[])
         ORDER BY warehouse_id, item_id FOR UPDATE`;
      const items = await tx.stockItem.findMany({
        where: {
          id: { in: body.itemIds },
          archivedAt: null,
          tracksLots: !body.tracksLots,
        },
        select: ITEM_SELECT,
      });
      const held = body.tracksLots
        ? []
        : await tx.stockLot.findMany({
            where: { itemId: { in: items.map((i) => i.id) }, quantity: { gt: 0 } },
            select: { itemId: true },
            distinct: ['itemId'],
          });
      const keep = new Set(held.map((l) => l.itemId));
      const changing = items.filter((i) => !keep.has(i.id));
      const ids = changing.map((i) => i.id);
      if (body.tracksLots && ids.length > 0) {
        await tx.$executeRaw`
          INSERT INTO stock_lots (tenant_id, warehouse_id, item_id, expires_on, quantity)
          SELECT ${tenantId}::uuid, warehouse_id, item_id, expires_on, quantity
            FROM stock_levels
           WHERE item_id = ANY(${ids}::text[]::uuid[]) AND quantity > 0`;
      }
      await tx.stockItem.updateMany({
        where: { id: { in: ids } },
        data: { tracksLots: body.tracksLots },
      });
      for (const item of changing) {
        const before = itemResponse(item);
        await this.audit.record(tx, {
          action: 'inventory.stock_item.updated',
          actor: auditActor.user(userId),
          entityId: item.id,
          before: itemSnapshot(before),
          after: itemSnapshot({ ...before, tracksLots: body.tracksLots }),
        });
      }
      const response = { changed: changing.length, kept: keep.size };
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }
}
