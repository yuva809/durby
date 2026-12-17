import { describe, expect, it } from 'vitest';
import { discountReasonsSchema } from './pos-discounts';

const ok = (reasons: unknown) => discountReasonsSchema.safeParse({ reasons }).success;

describe('discountReasonsSchema', () => {
  it('takes none and up to 20, trimmed', () => {
    expect(ok([])).toBe(true);
    expect(ok(Array.from({ length: 20 }, (_, i) => `Reason ${i}`))).toBe(true);
    expect(discountReasonsSchema.parse({ reasons: [' Birthday '] }).reasons).toEqual(['Birthday']);
  });

  it('refuses too many, blank, too long, doubles and unknown fields', () => {
    expect(ok(Array.from({ length: 21 }, (_, i) => `Reason ${i}`))).toBe(false);
    expect(ok(['  '])).toBe(false);
    expect(ok(['x'.repeat(41)])).toBe(false);
    expect(ok(['Birthday', 'birthday '])).toBe(false);
    expect(discountReasonsSchema.safeParse({ reasons: [], other: 1 }).success).toBe(false);
  });
});
