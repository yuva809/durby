import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { TenantDb } from '../../platform/tenancy';

/** A location's stretch of time: from `start`, before `end`. */
export interface TipSpan {
  locationId: string;
  start: Date;
  end: Date;
}

/** One receipt's tip; negative on a storno. */
export interface ReceiptTip {
  /** Who took the payment; on a storno, who took the cancelled one. */
  userId: string;
  at: Date;
  method: 'cash' | 'card';
  tip: string;
}

/** The method a tip was paid with: cash when the cash paid covers it, else card (ADR 0093). */
export const tipMethod = (cash: Decimal.Value, tip: Decimal.Value): 'cash' | 'card' =>
  new Decimal(cash).gte(tip) ? 'cash' : 'card';

const PAID = {
  createdByUserId: true,
  payments: { select: { method: true, amount: true } },
} as const;

/**
 * fiscal's read port for the tip report (ADR 0108), in the caller's transaction and tenant (RLS); it checks no
 * permission keys. Training bookings are left out. A storno is listed when it was made, with the person and method of
 * the payment it cancels, so the two add up to nothing.
 */
@Injectable()
export class TipReader {
  async tips(spans: readonly TipSpan[], db: TenantDb): Promise<ReceiptTip[]> {
    if (spans.length === 0) return [];
    const rows = await db.posReceipt.findMany({
      where: {
        training: false,
        tip: { not: 0 },
        OR: spans.map(({ locationId, start, end }) => ({
          locationId,
          createdAt: { gte: start, lt: end },
        })),
      },
      select: { tip: true, createdAt: true, ...PAID, cancels: { select: PAID } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => {
      const paid = row.cancels ?? row;
      const cash = paid.payments
        .filter((p) => p.method === 'cash')
        .reduce((sum, p) => sum.plus(p.amount.toFixed(2)), new Decimal(0));
      const tip = row.tip.toFixed(2);
      return {
        userId: paid.createdByUserId,
        at: row.createdAt,
        method: tipMethod(cash, new Decimal(tip).abs()),
        tip,
      };
    });
  }
}
