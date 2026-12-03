import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { earliestExpiry, type Lot, sameLot, takeFefo } from './lots';

const lot = (id: string, expiresOn: string | null, quantity: string, day = 1): Lot => ({
  id,
  lotNumber: null,
  expiresOn,
  quantity: new Decimal(quantity),
  createdAt: new Date(Date.UTC(2026, 10, day)),
});

describe('lots (ADR 0089)', () => {
  it('takes the earliest best-before first, dateless last, then the oldest', () => {
    const lots = [
      lot('a', null, '5', 1),
      lot('b', '2027-02-01', '3', 2),
      lot('c', '2027-01-01', '2', 3),
      lot('d', '2027-02-01', '4', 1),
    ];
    const { taken, short } = takeFefo(lots, new Decimal('8'));
    expect(taken.map((t) => [t.lot.id, t.quantity.toString()])).toEqual([
      ['c', '2'],
      ['d', '4'],
      ['b', '2'],
    ]);
    expect(short.toString()).toBe('0');
  });

  it('books what the lots cannot cover without a lot, and skips empty lots', () => {
    const { taken, short } = takeFefo(
      [lot('a', '2027-01-01', '0'), lot('b', null, '1.5')],
      new Decimal('4'),
    );
    expect(taken.map((t) => t.lot.id)).toEqual(['b']);
    expect(short.toString()).toBe('2.5');
  });

  it('finds the same lot by number and date, and the earliest date with stock', () => {
    const lots = [
      { ...lot('a', '2027-01-01', '0'), lotNumber: 'L1' },
      { ...lot('b', '2027-03-01', '2'), lotNumber: 'L2' },
      lot('c', null, '1'),
    ];
    expect(sameLot(lots, 'L2', '2027-03-01')?.id).toBe('b');
    expect(sameLot(lots, 'L2', '2027-04-01')).toBeNull();
    expect(earliestExpiry(lots)).toBe('2027-03-01');
  });
});
