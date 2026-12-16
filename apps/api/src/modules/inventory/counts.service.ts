import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  countPackSize,
  type ListStockCountsQuery,
  type PutStockCountLineRequest,
  type StartStockCountRequest,
  STOCK_COUNT_LIST_LIMIT,
  type StockCount,
  type StockCountStatus,
  type StockCountSummary,
  type StockUnit,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { IdempotencyService } from '../../platform/idempotency';
import { NumberingService } from '../../platform/numbering';
import { AccessService, MemberNames } from '../../platform/rbac';
import {
  asTenantDb,
  TENANT_PRISMA,
  TenantContext,
  type TenantPrismaClient,
  type TenantTransactionClient,
} from '../../platform/tenancy';
import { inventoryErrors } from './inventory-errors';
import { StockService } from './stock.service';

/** Every count works with this key at its warehouse (counting, approving, cancelling). */
const KEY = 'inventory.stock.adjust' as const;

type Dec = { toFixed(digits: number): string; toString(): string };
interface Row {
  id: string;
  number: string;
  warehouseId: string;
  status: StockCountStatus;
  categoryIds: string[];
  note: string | null;
  createdByUserId: string;
  submittedAt: Date | null;
  decidedAt: Date | null;
  adjustmentDocumentId: string | null;
  createdAt: Date;
  updatedAt: Date;
  warehouse: { name: string; locationId: string };
  adjustment: { number: string } | null;
  lines: {
    itemId: string;
    expected: Dec;
    unitCost: Dec;
    counted: Dec | null;
    countedAt: Date | null;
    item: {
      name: string;
      sku: string | null;
      unit: StockUnit;
      categoryId: string | null;
      packCount: number | null;
    };
  }[];
}

const SELECT = {
  id: true,
  number: true,
  warehouseId: true,
  status: true,
  categoryIds: true,
  note: true,
  createdByUserId: true,
  submittedAt: true,
  decidedAt: true,
  adjustmentDocumentId: true,
  createdAt: true,
  updatedAt: true,
  warehouse: { select: { name: true, locationId: true } },
  adjustment: { select: { number: true } },
  lines: {
    select: {
      itemId: true,
      expected: true,
      unitCost: true,
      counted: true,
      countedAt: true,
      item: { select: { name: true, sku: true, unit: true, categoryId: true, packCount: true } },
    },
  },
} as const;

/**
 * Stock counts with variance (docs/modules/inventory.md → Stock counts). Starting one freezes the warehouse's expected
 * quantities and average costs; lines are counted one by one (several people at once); a submitted count is approved
 * into one adjustment (reason `count`) of the differences, applied to today's levels so what moved during the count
 * stays booked. Uncounted lines change nothing. Everything needs inventory.stock.adjust at the count's warehouse.
 */
@Injectable()
export class StockCountsService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly numbering: NumberingService,
    private readonly stock: StockService,
    private readonly members: MemberNames,
  ) {}

  async list(query: ListStockCountsQuery): Promise<StockCountSummary[]> {
    const locations = await this.access.locationIdsFor(KEY);
    if (locations !== 'all' && locations.length === 0) return [];
    const own = await this.access.warehouseIds();
    const rows = await this.db.stockCount.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
        ...(locations === 'all' ? {} : { warehouse: { locationId: { in: locations } } }),
        ...(own ? { warehouseId: { in: [...own] } } : {}),
      },
      select: {
        id: true,
        number: true,
        warehouseId: true,
        status: true,
        note: true,
        createdByUserId: true,
        submittedAt: true,
        decidedAt: true,
        createdAt: true,
        warehouse: { select: { name: true } },
        _count: { select: { lines: true } },
      },
      orderBy: { id: 'desc' },
      take: STOCK_COUNT_LIST_LIMIT,
    });
    const counted = await this.db.stockCountLine.groupBy({
      by: ['countId'],
      where: { countId: { in: rows.map((r) => r.id) }, counted: { not: null } },
      _count: { _all: true },
    });
    const countedBy = new Map(counted.map((c) => [c.countId, c._count._all]));
    const names = await this.members.forUsers(
      asTenantDb(this.db),
      rows.map((r) => r.createdByUserId),
    );
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      warehouseId: r.warehouseId,
      warehouseName: r.warehouse.name,
      status: r.status,
      note: r.note,
      lineCount: r._count.lines,
      countedCount: countedBy.get(r.id) ?? 0,
      createdAt: r.createdAt.toISOString(),
      createdBy: names.get(r.createdByUserId) ?? null,
      submittedAt: r.submittedAt?.toISOString() ?? null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
    }));
  }

  async get(id: string): Promise<StockCount> {
    return this.read(this.db, (await this.visible(id)).id);
  }

  async start(body: StartStockCountRequest): Promise<StockCount> {
    const { tenantId, userId } = this.tenantContext.require();
    const warehouse = await this.db.warehouse.findUnique({
      where: { id: body.warehouseId },
      select: { id: true, locationId: true, archivedAt: true, isTransit: true },
    });
    if (!warehouse || warehouse.archivedAt || warehouse.isTransit) {
      throw inventoryErrors.warehouseNotFound();
    }
    await this.access.assertAtWarehouse(KEY, warehouse);
    const categoryIds = [...new Set(body.categoryIds ?? [])];
    return this.db.$transaction(async (tx) => {
      const categories = categoryIds.length > 0 ? await withChildren(tx, categoryIds) : null;
      // Active items that hold stock themselves: a parent with variants keeps none (ADR 0038).
      const items = await tx.stockItem.findMany({
        where: {
          archivedAt: null,
          variants: { none: {} },
          ...(categories ? { categoryId: { in: categories } } : {}),
        },
        select: { id: true },
      });
      const levels = await tx.stockLevel.findMany({
        where: { warehouseId: warehouse.id, itemId: { in: items.map((i) => i.id) } },
        select: { itemId: true, quantity: true, averageCost: true },
      });
      const level = new Map(levels.map((l) => [l.itemId, l]));
      const { number } = await this.numbering.next('inventory.stockCount', tx);
      const row = await tx.stockCount.create({
        data: {
          tenantId,
          number,
          warehouseId: warehouse.id,
          categoryIds,
          note: body.note ?? null,
          createdByUserId: userId,
        },
        select: { id: true },
      });
      await tx.stockCountLine.createMany({
        data: items.map((item) => ({
          tenantId,
          countId: row.id,
          itemId: item.id,
          expected: level.get(item.id)?.quantity ?? 0,
          unitCost: level.get(item.id)?.averageCost ?? 0,
        })),
      });
      const response = await this.read(tx, row.id);
      await this.audit.record(tx, {
        action: 'inventory.stock_count.started',
        actor: auditActor.user(userId),
        entityId: row.id,
        after: auditOf(response),
      });
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** One line's count while the count is open; packs only for items counted by the piece with a pack count. */
  async putLine(id: string, itemId: string, body: PutStockCountLineRequest): Promise<StockCount> {
    const { userId } = this.tenantContext.require();
    const row = await this.visible(id);
    if (row.status !== 'open') throw inventoryErrors.stockCountClosed();
    const line = row.lines.find((l) => l.itemId === itemId);
    if (!line) throw inventoryErrors.stockCountLineNotFound();
    let counted: Decimal | null = null;
    if (body.quantity !== null) {
      counted = new Decimal(body.quantity);
      if (body.packs !== undefined && body.packs > 0) {
        const perPack = countPackSize(line.item);
        if (perPack === null) throw inventoryErrors.unitMismatch([itemId]);
        counted = counted.plus(new Decimal(body.packs).times(perPack));
      }
      if (counted.greaterThan('9999999999.999')) throw inventoryErrors.unitMismatch([itemId]);
    }
    return this.db.$transaction(async (tx) => {
      // Only while still open: a submit in between wins.
      const { count } = await tx.stockCountLine.updateMany({
        where: { countId: id, itemId, count: { status: 'open' } },
        data: {
          counted: counted?.toFixed(3) ?? null,
          countedByUserId: counted ? userId : null,
          countedAt: counted ? new Date() : null,
        },
      });
      if (count === 0) throw inventoryErrors.stockCountClosed();
      return this.read(tx, id);
    });
  }

  async submit(id: string): Promise<StockCount> {
    const { userId } = this.tenantContext.require();
    const row = await this.visible(id);
    if (row.status !== 'open') throw inventoryErrors.stockCountClosed();
    if (!row.lines.some((l) => l.counted !== null)) throw inventoryErrors.stockCountEmpty();
    return this.db.$transaction(async (tx) => {
      const before = await this.read(tx, id);
      const { count } = await tx.stockCount.updateMany({
        where: { id, status: 'open' },
        data: { status: 'submitted', submittedByUserId: userId, submittedAt: new Date() },
      });
      if (count === 0) throw inventoryErrors.stockCountClosed();
      const after = await this.read(tx, id);
      await this.audit.record(tx, {
        action: 'inventory.stock_count.submitted',
        actor: auditActor.user(userId),
        entityId: id,
        before: auditOf(before),
        after: auditOf(after),
      });
      await this.idempotency.completeInTransaction(tx, after);
      return after;
    });
  }

  /**
   * Books the differences of the counted lines as one adjustment (reason `count`) and marks the count approved, in
   * one transaction. Nothing differs: approved without a document.
   */
  async approve(id: string): Promise<StockCount> {
    const { userId } = this.tenantContext.require();
    const row = await this.visible(id);
    if (row.status !== 'submitted') throw inventoryErrors.stockCountClosed();
    const lines = row.lines.flatMap((l) => {
      if (l.counted === null) return [];
      const difference = new Decimal(l.counted.toString()).minus(l.expected.toString());
      return difference.isZero() ? [] : [{ itemId: l.itemId, quantity: difference.toFixed(3) }];
    });
    const decide = async (tx: TenantTransactionClient, documentId: string | null) => {
      const before = await this.read(tx, id);
      const { count } = await tx.stockCount.updateMany({
        where: { id, status: 'submitted', updatedAt: row.updatedAt },
        data: {
          status: 'approved',
          decidedByUserId: userId,
          decidedAt: new Date(),
          adjustmentDocumentId: documentId,
        },
      });
      if (count === 0) throw inventoryErrors.stockCountClosed();
      const after = await this.read(tx, id);
      await this.audit.record(tx, {
        action: 'inventory.stock_count.approved',
        actor: auditActor.user(userId),
        entityId: id,
        before: auditOf(before),
        after: auditOf(after),
      });
      return after;
    };
    if (lines.length === 0) {
      await this.access.assertAtWarehouse(KEY, {
        id: row.warehouseId,
        locationId: row.warehouse.locationId,
      });
      return this.db.$transaction(async (tx) => {
        const after = await decide(tx, null);
        await this.idempotency.completeInTransaction(tx, after);
        return after;
      });
    }
    let result: StockCount | null = null;
    await this.stock.adjust(
      { warehouseId: row.warehouseId, reason: 'count', note: row.number, lines },
      {
        complete: async (tx, document) => {
          result = await decide(tx, document.id);
          return result;
        },
      },
    );
    return result!;
  }

  async cancel(id: string): Promise<StockCount> {
    const { userId } = this.tenantContext.require();
    const row = await this.visible(id);
    if (row.status !== 'open' && row.status !== 'submitted') {
      throw inventoryErrors.stockCountClosed();
    }
    return this.db.$transaction(async (tx) => {
      const before = await this.read(tx, id);
      const { count } = await tx.stockCount.updateMany({
        where: { id, status: { in: ['open', 'submitted'] } },
        data: { status: 'cancelled', decidedByUserId: userId, decidedAt: new Date() },
      });
      if (count === 0) throw inventoryErrors.stockCountClosed();
      const after = await this.read(tx, id);
      await this.audit.record(tx, {
        action: 'inventory.stock_count.cancelled',
        actor: auditActor.user(userId),
        entityId: id,
        before: auditOf(before),
        after: auditOf(after),
      });
      await this.idempotency.completeInTransaction(tx, after);
      return after;
    });
  }

  /** The count, if the caller works with stock at its warehouse; else not found. */
  private async visible(id: string): Promise<Row> {
    const row: Row | null = await this.db.stockCount.findUnique({ where: { id }, select: SELECT });
    if (!row) throw inventoryErrors.stockCountNotFound();
    const allowed = await this.access.canAtWarehouse(KEY, {
      id: row.warehouseId,
      locationId: row.warehouse.locationId,
    });
    if (!allowed) throw inventoryErrors.stockCountNotFound();
    return row;
  }

  private async read(db: TenantTransactionClient | TenantPrismaClient, id: string) {
    const row: Row = await (db as TenantTransactionClient).stockCount.findUniqueOrThrow({
      where: { id },
      select: SELECT,
    });
    // By name for the sheet (a relation order would make the select's type too deep).
    row.lines.sort(
      (a, b) => a.item.name.localeCompare(b.item.name) || a.itemId.localeCompare(b.itemId),
    );
    const prices = await this.access.locationIdsFor('inventory.prices.read');
    const seesPrices = prices === 'all' || prices.length > 0;
    const names = await this.members.forUsers(asTenantDb(db), [row.createdByUserId]);
    let total = new Decimal(0);
    const lines = row.lines.map((l) => {
      const difference =
        l.counted === null ? null : new Decimal(l.counted.toString()).minus(l.expected.toString());
      const value = difference === null ? null : difference.times(l.unitCost.toString());
      if (value) total = total.plus(value);
      return {
        itemId: l.itemId,
        itemName: l.item.name,
        sku: l.item.sku,
        unit: l.item.unit,
        categoryId: l.item.categoryId,
        packCount: countPackSize(l.item),
        expected: l.expected.toFixed(3),
        counted: l.counted?.toFixed(3) ?? null,
        difference: difference?.toFixed(3) ?? null,
        differenceValue: value === null ? null : seesPrices ? value.toFixed(2) : '0.00',
        countedAt: l.countedAt?.toISOString() ?? null,
      };
    });
    return {
      id: row.id,
      number: row.number,
      warehouseId: row.warehouseId,
      warehouseName: row.warehouse.name,
      status: row.status,
      note: row.note,
      lineCount: lines.length,
      countedCount: lines.filter((l) => l.counted !== null).length,
      createdAt: row.createdAt.toISOString(),
      createdBy: names.get(row.createdByUserId) ?? null,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      categoryIds: row.categoryIds,
      adjustmentDocumentId: row.adjustmentDocumentId,
      adjustmentNumber: row.adjustment?.number ?? null,
      totalDifferenceValue: seesPrices ? total.toFixed(2) : '0.00',
      lines,
    } satisfies StockCount;
  }
}

function auditOf(count: StockCount) {
  return snapshot('stock_count', {
    id: count.id,
    number: count.number,
    status: count.status,
    warehouseId: count.warehouseId,
    lineCount: count.lineCount,
    documentId: count.adjustmentDocumentId,
  });
}

/** The categories and every category below them (two levels, ADR 0048). */
async function withChildren(tx: TenantTransactionClient, ids: string[]): Promise<string[]> {
  const children = await tx.productCategory.findMany({
    where: { parentId: { in: ids } },
    select: { id: true },
  });
  return [...new Set([...ids, ...children.map((c) => c.id)])];
}
