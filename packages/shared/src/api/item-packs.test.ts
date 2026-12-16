import { describe, expect, it } from 'vitest';
import { contentConversion, countPackSize, packsAndPieces } from './inventory-counts';

describe('item packs (ADR 0087)', () => {
  const cola = { unit: 'pc' as const, packCount: 12 };
  it('splits pieces into cases and loose pieces', () => {
    expect(packsAndPieces('51.000', cola)).toEqual({ packs: 4, pieces: 3 });
    expect(packsAndPieces('12', cola)).toEqual({ packs: 1, pieces: 0 });
    expect(packsAndPieces('2.5', cola)).toBeNull();
    expect(packsAndPieces('5', { unit: 'kg', packCount: 12 })).toBeNull();
    expect(countPackSize({ unit: 'pc', packCount: 1 })).toBeNull();
  });

  it('converts content to pieces in the same dimension only', () => {
    const rum = { unit: 'pc' as const, packSize: '0.700', packUnit: 'l' as const };
    expect(contentConversion('ml', rum)).toEqual({ scale: 0.001, packSize: '0.700' });
    expect(contentConversion('l', rum)).toEqual({ scale: 1, packSize: '0.700' });
    expect(contentConversion('g', rum)).toBeNull();
    const flour = { unit: 'pc' as const, packSize: '25', packUnit: 'kg' as const };
    expect(contentConversion('g', flour)).toEqual({ scale: 0.001, packSize: '25' });
    expect(contentConversion('ml', { unit: 'kg', packSize: '1', packUnit: 'l' })).toBeNull();
    expect(contentConversion('ml', { unit: 'pc', packSize: null, packUnit: null })).toBeNull();
  });
});
