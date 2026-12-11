import { describe, expect, it } from 'vitest';
import { updateProductRequestSchema } from '../api/catalog';
import { ADDITIVES, ALLERGENS, normalAdditives, normalAllergens } from './allergens';

describe('allergens and additives', () => {
  it('has the 14 allergens of the EU regulation', () => {
    expect(ALLERGENS).toHaveLength(14);
    expect(new Set(ADDITIVES).size).toBe(ADDITIVES.length);
  });

  it('keeps a kind together with its allergen, in the fixed order, once', () => {
    expect(normalAllergens(['milk', 'nuts.almond', 'gluten.rye', 'gluten.wheat', 'milk'])).toEqual([
      'gluten',
      'gluten.wheat',
      'gluten.rye',
      'milk',
      'nuts',
      'nuts.almond',
    ]);
    expect(normalAdditives(['caffeine', 'colour', 'colour'])).toEqual(['colour', 'caffeine']);
  });

  it('refuses unknown keys and normalizes what a request sends', () => {
    expect(updateProductRequestSchema.safeParse({ allergens: ['pollen'] }).success).toBe(false);
    expect(updateProductRequestSchema.parse({ allergens: ['nuts.cashew'] }).allergens).toEqual([
      'nuts',
      'nuts.cashew',
    ]);
  });
});
