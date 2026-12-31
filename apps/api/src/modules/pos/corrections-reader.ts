import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { TenantDb } from '../../platform/tenancy';

/** A location's stretch of time: from `start`, before `end`. */
export interface CorrectionSpan {
  locationId: string;
  start: Date;
  end: Date;
}

/** Something taken back, given away or left unpaid at the till. Amounts are positive, two decimals. */
export interface TillCorrection {
  /** Unique within its kind. */
  id: string;
  kind: 'item' | 'bill' | 'discount' | 'unpaid';
  at: Date;
  locationId: string;
  tableName: string | null;
  /** The product, the check numbers or the order number; null for a discount on a whole order. */
  subject: string | null;
  /** Portions, for cancelled items only. */
  quantity: number | null;
  amount: string;
  reason: string | null;
  /** Who did it; null when nobody is recorded. */
  userId: string | null;
}

interface UnpaidRow {
  id: string;
  location_id: string;
  number: string;
  closed_at: Date;
  closed_by: string | null;
  reason: string | null;
  table_name: string;
  unbilled: string;
}

const spanRows = (spans: readonly CorrectionSpan[]): string =>
  JSON.stringify(
    spans.map((s) => ({
      location_id: s.locationId,
      from_at: s.start.toISOString(),
      to_at: s.end.toISOString(),
    })),
  );

const byAt = (spans: readonly CorrectionSpan[]) =>
  spans.map(({ locationId, start, end }) => ({
    locationId,
    createdAt: { gte: start, lt: end },
  }));

/**
 * pos's read port for the corrections report (docs/modules/reports.md, ADR 0111), in the caller's transaction and tenant
 * (RLS); it checks no permission keys. Read from the append-only rows, so corrections from before the report show too.
 */
@Injectable()
export class PosCorrectionsReader {
  /** Every correction made in the spans, each when it was made; in no particular order. */
  async corrections(spans: readonly CorrectionSpan[], db: TenantDb): Promise<TillCorrection[]> {
    if (spans.length === 0) return [];
    return [
      ...(await this.items(spans, db)),
      ...(await this.bills(spans, db)),
      ...(await this.discounts(spans, db)),
      ...(await this.unpaid(spans, db)),
    ];
  }

  /** The tables of these guest checks, by check id. */
  async checkTables(checkIds: readonly string[], db: TenantDb): Promise<Map<string, string>> {
    if (checkIds.length === 0) return new Map();
    const rows = await db.posGuestCheck.findMany({
      where: { id: { in: [...new Set(checkIds)] } },
      select: { id: true, bill: { select: BILL_TABLES } },
    });
    return new Map(rows.map((r) => [r.id, tablesOf(r.bill)]));
  }

  /** Cancelled items. Items moved to another table write void tickets too: those are left out. */
  private async items(spans: readonly CorrectionSpan[], db: TenantDb): Promise<TillCorrection[]> {
    const tickets = await db.posKitchenTicket.findMany({
      where: {
        kind: 'void',
        transferred: false,
        OR: byAt(spans).map(({ locationId, createdAt }) => ({ createdAt, order: { locationId } })),
      },
      select: {
        createdAt: true,
        createdByUserId: true,
        reason: true,
        order: { select: { locationId: true, table: { select: { name: true } } } },
        lines: { select: { id: true, productName: true, unitPrice: true, quantity: true } },
      },
    });
    return tickets.flatMap((ticket) =>
      ticket.lines.map((line) => ({
        id: line.id,
        kind: 'item' as const,
        at: ticket.createdAt,
        locationId: ticket.order.locationId,
        tableName: ticket.order.table.name,
        subject: line.productName,
        quantity: -line.quantity,
        amount: new Decimal(line.unitPrice.toFixed(2)).times(-line.quantity).toFixed(2),
        reason: ticket.reason,
        userId: ticket.createdByUserId,
      })),
    );
  }

  private async bills(spans: readonly CorrectionSpan[], db: TenantDb): Promise<TillCorrection[]> {
    const rows = await db.posBillCancellation.findMany({
      where: {
        OR: byAt(spans).map(({ locationId, createdAt }) => ({ createdAt, bill: { locationId } })),
      },
      select: {
        billId: true,
        createdAt: true,
        reason: true,
        cancelledByUserId: true,
        bill: {
          select: {
            locationId: true,
            ...BILL_TABLES,
            checks: { select: { number: true, gross: true }, orderBy: { shareIndex: 'asc' } },
          },
        },
      },
    });
    return rows.map((row) => ({
      id: row.billId,
      kind: 'bill' as const,
      at: row.createdAt,
      locationId: row.bill.locationId,
      tableName: tablesOf(row.bill),
      subject: row.bill.checks.map((c) => c.number).join(', '),
      quantity: null,
      amount: sum(row.bill.checks.map((c) => c.gross.toFixed(2))),
      reason: row.reason,
      userId: row.cancelledByUserId,
    }));
  }

  /** Discounts given and not removed again. */
  private async discounts(
    spans: readonly CorrectionSpan[],
    db: TenantDb,
  ): Promise<TillCorrection[]> {
    const rows = await db.posOrderDiscount.findMany({
      where: {
        voidsDiscountId: null,
        OR: byAt(spans).map(({ locationId, createdAt }) => ({ createdAt, order: { locationId } })),
      },
      select: {
        id: true,
        createdAt: true,
        reason: true,
        createdByUserId: true,
        orderLineId: true,
        order: { select: { locationId: true, table: { select: { name: true } } } },
        lines: { select: { amount: true, orderLine: { select: { productName: true } } } },
      },
    });
    if (rows.length === 0) return [];
    // A discount is removed after it was given, so only later rows can remove one of these.
    const first = new Date(Math.min(...rows.map((r) => r.createdAt.getTime())));
    const removals = await db.posOrderDiscount.findMany({
      where: { voidsDiscountId: { not: null }, createdAt: { gte: first } },
      select: { voidsDiscountId: true },
    });
    const removed = new Set(removals.map((r) => r.voidsDiscountId));
    return rows
      .filter((row) => !removed.has(row.id))
      .map((row) => ({
        id: row.id,
        kind: 'discount' as const,
        at: row.createdAt,
        locationId: row.order.locationId,
        tableName: row.order.table.name,
        subject: row.orderLineId === null ? null : (row.lines[0]?.orderLine.productName ?? null),
        quantity: null,
        amount: new Decimal(sum(row.lines.map((l) => l.amount.toFixed(2)))).abs().toFixed(2),
        reason: row.reason,
        userId: row.createdByUserId,
      }));
  }

  /**
   * Orders closed in the spans that are still not paid in full: items on no bill, and checks without a payment. As it is
   * now, so an order paid later is gone. A check over several orders counts once, for the one closed first.
   */
  private async unpaid(spans: readonly CorrectionSpan[], db: TenantDb): Promise<TillCorrection[]> {
    // Lines by the order their ticket is on now (ADR 0069), so an order merged away has none left.
    const orders = await db.$queryRaw<UnpaidRow[]>`
      WITH closed AS (
        SELECT o.id, o.location_id, o.number, o.closed_at, o.closed_by_user_id, o.close_reason, o.table_id
        FROM jsonb_to_recordset(${spanRows(spans)}::jsonb)
          AS span(location_id uuid, from_at timestamptz, to_at timestamptz)
        JOIN pos_orders o
          ON o.location_id = span.location_id AND o.status = 'closed'
         AND o.closed_at >= span.from_at AND o.closed_at < span.to_at
      ),
      placed AS (
        SELECT DISTINCT ON (p.ticket_id) p.ticket_id, p.order_id
        FROM pos_ticket_placements p
        WHERE p.ticket_id IN (
          SELECT ticket_id FROM pos_ticket_placements WHERE order_id IN (SELECT id FROM closed)
        )
        ORDER BY p.ticket_id, p.seq DESC
      ),
      lines AS (
        SELECT placed.order_id, l.id, l.unit_price,
          l.quantity
            + COALESCE((SELECT sum(v.quantity) FROM pos_order_lines v WHERE v.voids_line_id = l.id), 0)
            - COALESCE((
                SELECT sum(i.quantity) FROM pos_bill_items i
                WHERE i.order_line_id = l.id
                  AND NOT EXISTS (SELECT 1 FROM pos_bill_cancellations x WHERE x.bill_id = i.bill_id)
              ), 0) AS left_over
        FROM placed
        JOIN pos_order_lines l ON l.ticket_id = placed.ticket_id AND l.quantity > 0
      ),
      unbilled AS (
        SELECT order_id, sum(unit_price * left_over + COALESCE((
            SELECT sum(d.amount) FROM pos_order_discount_lines d
            WHERE d.order_line_id = lines.id AND NOT EXISTS (
              SELECT 1 FROM pos_order_discounts r WHERE r.voids_discount_id = d.discount_id
            )
          ), 0)) AS gross
        FROM lines WHERE left_over > 0
        GROUP BY order_id
      )
      SELECT c.id, c.location_id, c.number, c.closed_at, c.closed_by_user_id AS closed_by,
        c.close_reason AS reason, t.name AS table_name, round(COALESCE(u.gross, 0), 2)::text AS unbilled
      FROM closed c
      JOIN dining_tables t ON t.id = c.table_id
      LEFT JOIN unbilled u ON u.order_id = c.id
      WHERE COALESCE(u.gross, 0) > 0
         OR EXISTS (SELECT 1 FROM pos_bill_orders b WHERE b.order_id = c.id)
      ORDER BY c.closed_at, c.id`;
    const checks = await db.$queryRaw<
      { check_id: string; order_id: string; number: string; gross: string }[]
    >`
      SELECT g.id AS check_id, b.order_id, g.number, g.gross::text AS gross
      FROM pos_bill_orders b
      JOIN pos_guest_checks g ON g.bill_id = b.bill_id AND g.gross > 0
      WHERE b.order_id = ANY(${orders.map((o) => o.id)}::uuid[])
        AND NOT EXISTS (SELECT 1 FROM pos_bill_cancellations x WHERE x.bill_id = b.bill_id)
        AND NOT EXISTS (
          SELECT 1 FROM pos_receipts r
          WHERE r.guest_check_id = g.id AND r.kind = 'sale'
            AND NOT EXISTS (SELECT 1 FROM pos_receipts s WHERE s.cancels_receipt_id = r.id)
        )
      ORDER BY g.number`;
    const byOrder = new Map<string, typeof checks>();
    for (const check of checks) {
      byOrder.set(check.order_id, [...(byOrder.get(check.order_id) ?? []), check]);
    }
    const counted = new Set<string>();
    return orders.flatMap((order): TillCorrection[] => {
      const own = (byOrder.get(order.id) ?? []).filter((c) => !counted.has(c.check_id));
      for (const check of own) counted.add(check.check_id);
      const amount = sum([order.unbilled, ...own.map((c) => c.gross)]);
      if (!new Decimal(amount).greaterThan(0)) return [];
      return [
        {
          id: order.id,
          kind: 'unpaid',
          at: order.closed_at,
          locationId: order.location_id,
          tableName: order.table_name,
          subject: [order.number, ...own.map((c) => c.number)].join(', '),
          quantity: null,
          amount,
          reason: order.reason,
          userId: order.closed_by,
        },
      ];
    });
  }
}

const BILL_TABLES = {
  orders: {
    select: { order: { select: { table: { select: { name: true } } } } },
    orderBy: { orderId: 'asc' },
  },
} as const;

const tablesOf = (bill: { orders: { order: { table: { name: string } } }[] }): string =>
  [...new Set(bill.orders.map((o) => o.order.table.name))].join(', ');

const sum = (amounts: readonly string[]): string =>
  amounts.reduce((total, amount) => total.plus(amount), new Decimal(0)).toFixed(2);
