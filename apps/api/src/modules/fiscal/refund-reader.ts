import { Injectable } from '@nestjs/common';
import type { TenantDb } from '../../platform/tenancy';
import type { TipSpan } from './tip-reader';

/** Money given back on a paid receipt: a storno or a partial refund. */
export interface ReceiptRefund {
  id: string;
  at: Date;
  locationId: string;
  /** Of the receipt that was paid back, not of the storno. */
  number: string;
  /** Null for a sold voucher. */
  guestCheckId: string | null;
  /** Positive, two decimals; without the tip. */
  amount: string;
  reason: string | null;
  /** Who gave it back. */
  userId: string;
}

/**
 * fiscal's read port for the corrections report (ADR 0111), in the caller's transaction and tenant (RLS); it checks no
 * permission keys. Training bookings are left out.
 */
@Injectable()
export class RefundReader {
  async refunds(spans: readonly TipSpan[], db: TenantDb): Promise<ReceiptRefund[]> {
    if (spans.length === 0) return [];
    const rows = await db.posReceipt.findMany({
      where: {
        training: false,
        kind: { in: ['cancellation', 'refund'] },
        OR: spans.map(({ locationId, start, end }) => ({
          locationId,
          createdAt: { gte: start, lt: end },
        })),
      },
      select: {
        id: true,
        createdAt: true,
        locationId: true,
        number: true,
        guestCheckId: true,
        gross: true,
        reason: true,
        createdByUserId: true,
        cancels: { select: { number: true } },
        refunds: { select: { number: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      at: row.createdAt,
      locationId: row.locationId,
      number: (row.cancels ?? row.refunds)?.number ?? row.number,
      guestCheckId: row.guestCheckId,
      amount: row.gross.abs().toFixed(2),
      reason: row.reason,
      userId: row.createdByUserId,
    }));
  }
}
