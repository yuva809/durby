import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { StockDocumentKind } from '@durby/shared';
import type { TenantTransactionClient } from '../../platform/tenancy';
import { earliestExpiry, type Lot, sameLot, takeFefo } from './lots';

/** A written movement, as `book()` has it. */
export interface BookedMovement {
  id: string;
  warehouseId: string;
  itemId: string;
  quantity: Decimal;
  expiresOn?: string | null;
  lotNumber?: string | null;
  /** Goods coming in as several batches (ADR 0110), adding up to the quantity. */
  lots?: readonly { lotNumber: string | null; expiresOn: string | null; quantity: Decimal }[];
}

const dateText = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
const toDate = (value: string | null) => (value ? new Date(`${value}T00:00:00.000Z`) : null);

interface LotRow {
  id: string;
  lot_number: string | null;
  expires_on: Date | null;
  quantity: string;
  created_at: Date;
}

/**
 * Applies a document's movements to the lots of items that track them (ADR 0089), in the document's transaction:
 * goods going out leave earliest best-before first (what the lots can't cover is booked without a lot); goods coming
 * in join the lot with the same number and date, else a new one; a transfer's goods arrive in lots like the ones they
 * left. Returns each touched "warehouse:item" with its earliest date in stock, for its level.
 */
export async function applyLots(
  tx: TenantTransactionClient,
  tenantId: string,
  kind: StockDocumentKind,
  movements: readonly BookedMovement[],
): Promise<Map<string, string | null>> {
  const tracked = await tx.stockItem.findMany({
    where: { id: { in: [...new Set(movements.map((m) => m.itemId))] }, tracksLots: true },
    select: { id: true },
  });
  const lotItems = new Set(tracked.map((i) => i.id));
  const mine = movements.filter((m) => lotItems.has(m.itemId) && !m.quantity.isZero());
  if (mine.length === 0) return new Map();

  const pairKey = (warehouseId: string, itemId: string) => `${warehouseId}:${itemId}`;
  const lots = new Map<string, Lot[]>();
  for (const key of new Set(mine.map((m) => pairKey(m.warehouseId, m.itemId)))) {
    const [warehouseId, itemId] = key.split(':') as [string, string];
    const rows = await tx.$queryRaw<LotRow[]>`
      SELECT id::text, lot_number, expires_on, quantity::text, created_at
        FROM stock_lots
       WHERE warehouse_id = ${warehouseId}::uuid AND item_id = ${itemId}::uuid
       FOR UPDATE`;
    lots.set(
      key,
      rows.map((r) => ({
        id: r.id,
        lotNumber: r.lot_number,
        expiresOn: dateText(r.expires_on),
        quantity: new Decimal(r.quantity),
        createdAt: r.created_at,
      })),
    );
  }

  const changed = new Map<string, Decimal>();
  const created: { lot: Lot; warehouseId: string; itemId: string }[] = [];
  const allocations: { lotId: string; movementId: string; quantity: Decimal }[] = [];
  // What a transfer took per item, so it arrives in the same kind of lots.
  const leaving = new Map<
    string,
    { lotNumber: string | null; expiresOn: string | null; quantity: Decimal }[]
  >();

  const into = (
    m: BookedMovement,
    lotNumber: string | null,
    expiresOn: string | null,
    quantity: Decimal,
  ) => {
    const list = lots.get(pairKey(m.warehouseId, m.itemId))!;
    let lot = sameLot(list, lotNumber, expiresOn);
    if (!lot) {
      lot = {
        id: randomUUID(),
        lotNumber,
        expiresOn,
        quantity: new Decimal(0),
        createdAt: new Date(),
      };
      list.push(lot);
      created.push({ lot, warehouseId: m.warehouseId, itemId: m.itemId });
    }
    lot.quantity = lot.quantity.plus(quantity);
    changed.set(lot.id, lot.quantity);
    allocations.push({ lotId: lot.id, movementId: m.id, quantity });
  };

  // Out first, so a transfer knows what it carries.
  for (const m of mine.filter((x) => x.quantity.isNegative())) {
    const { taken } = takeFefo(lots.get(pairKey(m.warehouseId, m.itemId))!, m.quantity.negated());
    for (const t of taken) {
      t.lot.quantity = t.lot.quantity.minus(t.quantity);
      changed.set(t.lot.id, t.lot.quantity);
      allocations.push({ lotId: t.lot.id, movementId: m.id, quantity: t.quantity.negated() });
      if (kind === 'transfer') {
        leaving.set(m.itemId, [
          ...(leaving.get(m.itemId) ?? []),
          { lotNumber: t.lot.lotNumber, expiresOn: t.lot.expiresOn, quantity: t.quantity },
        ]);
      }
    }
  }
  for (const m of mine.filter((x) => x.quantity.isPositive())) {
    // A transfer's goods in the lots they left; a delivery's in the batches it came in.
    const carried = kind === 'transfer' ? (leaving.get(m.itemId) ?? []) : (m.lots ?? []);
    let rest = m.quantity;
    for (const piece of carried) {
      into(m, piece.lotNumber, piece.expiresOn, piece.quantity);
      rest = rest.minus(piece.quantity);
    }
    // Anything else coming in (or what a transfer carried without a lot): its own number and date.
    if (rest.greaterThan(0)) into(m, m.lotNumber ?? null, m.expiresOn ?? null, rest);
  }

  if (created.length > 0) {
    await tx.stockLot.createMany({
      data: created.map(({ lot, warehouseId, itemId }) => ({
        id: lot.id,
        tenantId,
        warehouseId,
        itemId,
        lotNumber: lot.lotNumber,
        expiresOn: toDate(lot.expiresOn),
        quantity: '0',
      })),
    });
  }
  for (const [id, quantity] of changed) {
    await tx.stockLot.update({ where: { id }, data: { quantity: quantity.toFixed(3) } });
  }
  if (allocations.length > 0) {
    await tx.stockLotMovement.createMany({
      data: allocations.map((a) => ({
        tenantId,
        lotId: a.lotId,
        movementId: a.movementId,
        quantity: a.quantity.toFixed(3),
      })),
    });
  }
  const earliest = new Map<string, string | null>();
  for (const [key, list] of lots) earliest.set(key, earliestExpiry(list));
  return earliest;
}
