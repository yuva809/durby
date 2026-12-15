import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { TenantDb } from '../../platform/tenancy';

/** What one order line's recipe cost when it was sent (ADR 0107). */
export interface LineCost {
  lineId: string;
  /** Cost of one portion, four decimals. */
  perPortion: string;
}

/**
 * inventory's read port for the profit report (ADR 0107), in the caller's transaction and tenant (RLS); it checks no
 * permission keys. Only sends count (portions above 0): the report multiplies by the portions still sold, so a
 * cancellation needs no matching. Lines with no recipe, or sent before costs were kept, are not listed.
 */
@Injectable()
export class ConsumptionCostReader {
  async lineCosts(lineIds: readonly string[], db: TenantDb): Promise<LineCost[]> {
    if (lineIds.length === 0) return [];
    const rows = await db.stockConsumptionLine.groupBy({
      by: ['lineId'],
      where: { lineId: { in: [...lineIds] }, quantity: { gt: 0 } },
      _sum: { quantity: true, cost: true },
      orderBy: { lineId: 'asc' },
    });
    return rows.flatMap((r) => {
      const qty = r._sum.quantity ?? 0;
      if (qty <= 0) return [];
      const cost = new Decimal(r._sum.cost?.toFixed(4) ?? '0');
      return [{ lineId: r.lineId, perPortion: cost.div(qty).toDecimalPlaces(4).toFixed(4) }];
    });
  }
}
