import { Injectable } from '@nestjs/common';
import type { StockUnit } from '@durby/shared';
import type { TenantTransactionClient } from '../../platform/tenancy';

export interface RequestGoods {
  /** What was packed per request, at the cost it left with (two decimals); requests not packed yet are not listed. */
  values: Map<string, string>;
  /** Products packed without a known cost. */
  withoutCost: number;
}

/** One item in the warehouses branches are supplied from. */
export interface SuppliedItem {
  itemId: string;
  name: string;
  unit: StockUnit;
  createdAt: Date;
  quantity: string;
  /** At average cost. */
  value: string;
  /** What went out since the day asked, 0 unless at least twice: one large order is no speed. */
  gone: string;
  /** In how many documents; 0 when `gone` is. */
  times: number;
}

/**
 * inventory's read port for the overview of branch orders (ADR 0112), in the caller's transaction and tenant (RLS); it
 * checks no permission keys. Packing books a transfer into In transit: what goes in there is what was sent.
 */
@Injectable()
export class RequestGoodsReader {
  async packed(
    requestIds: readonly string[],
    itemId: string | null,
    tx: TenantTransactionClient,
  ): Promise<RequestGoods> {
    if (requestIds.length === 0) return { values: new Map(), withoutCost: 0 };
    const ids = [...requestIds];
    const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
      SELECT d.source_request_id AS id, sum(m.value)::text AS value
      FROM stock_documents d
      JOIN stock_movements m ON m.tenant_id = d.tenant_id AND m.document_id = d.id
      JOIN warehouses w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE d.source_request_id = ANY(${ids}::uuid[]) AND w.is_transit AND m.quantity > 0
        AND (${itemId}::uuid IS NULL OR m.item_id = ${itemId}::uuid)
      GROUP BY 1`;
    const [none] = await tx.$queryRaw<{ count: number }[]>`
      SELECT count(DISTINCT m.item_id)::int AS count
      FROM stock_documents d
      JOIN stock_movements m ON m.tenant_id = d.tenant_id AND m.document_id = d.id
      JOIN warehouses w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE d.source_request_id = ANY(${ids}::uuid[]) AND w.is_transit AND m.quantity > 0
        AND m.unit_cost = 0 AND (${itemId}::uuid IS NULL OR m.item_id = ${itemId}::uuid)`;
    return { values: new Map(rows.map((r) => [r.id, r.value])), withoutCost: none?.count ?? 0 };
  }

  async items(
    ids: readonly string[],
    tx: TenantTransactionClient,
  ): Promise<Map<string, { name: string; unit: StockUnit }>> {
    const rows = await tx.stockItem.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true, unit: true },
    });
    return new Map(rows.map(({ id, name, unit }) => [id, { name, unit }]));
  }

  /** Items in stock in `warehouseIds` (together), or sent out of them since `since` by at least two documents. */
  async supply(
    warehouseIds: readonly string[],
    since: Date,
    tx: TenantTransactionClient,
  ): Promise<SuppliedItem[]> {
    if (warehouseIds.length === 0) return [];
    const ids = [...warehouseIds];
    // Out to branches (by way of In transit), sold, or used; corrections and moves between warehouses are no demand.
    return tx.$queryRaw<SuppliedItem[]>`
      WITH held AS (
        SELECT item_id, sum(quantity) AS quantity, sum(quantity * average_cost) AS value
        FROM stock_levels WHERE warehouse_id = ANY(${ids}::uuid[]) GROUP BY item_id
      ), gone AS (
        SELECT m.item_id, -sum(m.quantity) AS quantity,
               count(DISTINCT d.id)::int AS times
        FROM stock_movements m
        JOIN stock_documents d ON d.tenant_id = m.tenant_id AND d.id = m.document_id
        LEFT JOIN warehouses w ON w.tenant_id = d.tenant_id AND w.id = d.to_warehouse_id
        WHERE m.warehouse_id = ANY(${ids}::uuid[]) AND m.quantity < 0 AND m.created_at >= ${since}
          AND (d.kind IN ('issue', 'consumption', 'production') OR (d.kind = 'transfer' AND w.is_transit))
        GROUP BY m.item_id
        HAVING count(DISTINCT d.id) >= 2
      )
      SELECT i.id AS "itemId", i.name, i.unit::text AS unit, i.created_at AS "createdAt",
             coalesce(h.quantity, 0)::text AS quantity, coalesce(h.value, 0)::text AS value,
             coalesce(g.quantity, 0)::text AS gone, coalesce(g.times, 0) AS times
      FROM stock_items i
      LEFT JOIN held h ON h.item_id = i.id
      LEFT JOIN gone g ON g.item_id = i.id
      WHERE i.archived_at IS NULL AND (h.quantity > 0 OR g.quantity > 0)
      ORDER BY i.name, i.id`;
  }
}
