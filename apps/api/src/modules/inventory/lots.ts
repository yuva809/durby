import Decimal from 'decimal.js';

/**
 * Lots (docs/modules/inventory.md → Lots, ADR 0089): pure rules for items that track lots. Stock goes out earliest
 * best-before first (FEFO); lots without a date go last, then the oldest lot. Quantities have 3 decimals.
 */

export interface Lot {
  id: string;
  lotNumber: string | null;
  /** "2027-03-31" or null. */
  expiresOn: string | null;
  quantity: Decimal;
  createdAt: Date;
}

/** The order stock leaves in: earliest date, dateless last, then the oldest lot. */
export function fefoOrder(a: Lot, b: Lot): number {
  if (a.expiresOn !== b.expiresOn) {
    if (a.expiresOn === null) return 1;
    if (b.expiresOn === null) return -1;
    return a.expiresOn < b.expiresOn ? -1 : 1;
  }
  return a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1);
}

/**
 * What `quantity` takes from each lot, FEFO. `short` is what the lots can't cover (stock that was never in a lot, or
 * going below zero where allowed): it is booked without a lot, so a sale never fails for lots.
 */
export function takeFefo(
  lots: readonly Lot[],
  quantity: Decimal,
): { taken: { lot: Lot; quantity: Decimal }[]; short: Decimal } {
  let rest = quantity;
  const taken: { lot: Lot; quantity: Decimal }[] = [];
  for (const lot of [...lots].filter((l) => l.quantity.greaterThan(0)).sort(fefoOrder)) {
    if (rest.lte(0)) break;
    const amount = Decimal.min(rest, lot.quantity);
    taken.push({ lot, quantity: amount });
    rest = rest.minus(amount);
  }
  return { taken, short: rest };
}

/** The lot new stock joins: the one with the same number and date, else a new one. */
export function sameLot(
  lots: readonly Lot[],
  lotNumber: string | null,
  expiresOn: string | null,
): Lot | null {
  return lots.find((l) => l.lotNumber === lotNumber && l.expiresOn === expiresOn) ?? null;
}

/** The earliest date of the lots still holding stock (the level's `expires_on`). */
export function earliestExpiry(lots: readonly Lot[]): string | null {
  return (
    lots
      .filter((l) => l.quantity.greaterThan(0) && l.expiresOn !== null)
      .map((l) => l.expiresOn!)
      .sort()[0] ?? null
  );
}
