import { Injectable } from '@nestjs/common';
import type { StockUnit } from '@durby/shared';
import type { TenantTransactionClient } from '../../platform/tenancy';

export interface RequestGoods {
  /** What was packed per request, at the cost it left with (two decimals); requests not packed yet are not listed. */
  values: Map<string, string>;
  /** Products packed without a known cost. */
  withoutCost: number;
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
}
