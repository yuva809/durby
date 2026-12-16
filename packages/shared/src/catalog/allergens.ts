/**
 * Allergens and additives of a product (docs/modules/catalog.md → Allergens and additives, ADR 0097). Fixed keys, in
 * the order guests see them; their names are labels (`catalog.allergens.<key>`, `catalog.additives.<key>`).
 */

/** The 14 allergens of Annex II of Regulation (EU) No 1169/2011 (LMIV). */
export const ALLERGENS = [
  'gluten',
  'crustaceans',
  'eggs',
  'fish',
  'peanuts',
  'soy',
  'milk',
  'nuts',
  'celery',
  'mustard',
  'sesame',
  'sulphites',
  'lupin',
  'molluscs',
] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** Which cereal or nut it is: Annex II names them one by one. */
export const ALLERGEN_KINDS = {
  gluten: ['wheat', 'rye', 'barley', 'oats', 'spelt', 'khorasan'],
  nuts: ['almond', 'hazelnut', 'walnut', 'cashew', 'pecan', 'brazil', 'pistachio', 'macadamia'],
} as const;
export type AllergenKind = {
  [A in keyof typeof ALLERGEN_KINDS]: `${A}.${(typeof ALLERGEN_KINDS)[A][number]}`;
}[keyof typeof ALLERGEN_KINDS];
export type AllergenKey = Allergen | AllergenKind;

/** The kinds of an allergen as stored (`gluten.wheat`), or none. */
export function allergenKinds(allergen: Allergen): readonly AllergenKind[] {
  if (allergen !== 'gluten' && allergen !== 'nuts') return [];
  return ALLERGEN_KINDS[allergen].map((kind) => `${allergen}.${kind}` as AllergenKind);
}

/** Every key a product may carry: each allergen, followed by its kinds. */
export const ALLERGEN_KEYS: readonly AllergenKey[] = ALLERGENS.flatMap((a): AllergenKey[] => [
  a,
  ...allergenKinds(a),
]);

/** Additives to name on a German menu (§ 5 LMZDV), and what drinks menus name beside them. */
export const ADDITIVES = [
  'colour',
  'azoColour',
  'preservative',
  'nitriteSalt',
  'nitrate',
  'antioxidant',
  'flavourEnhancer',
  'sulphured',
  'blackened',
  'waxed',
  'phosphate',
  'sweetener',
  'phenylalanine',
  'laxative',
  'caffeine',
  'highCaffeine',
  'quinine',
  'taurine',
] as const;
export type Additive = (typeof ADDITIVES)[number];

/** Each key once, in the fixed order, a kind always with its allergen. */
export function normalAllergens(keys: readonly AllergenKey[]): AllergenKey[] {
  const has = new Set<string>(keys);
  return ALLERGENS.flatMap((allergen): AllergenKey[] => {
    const kinds = allergenKinds(allergen).filter((kind) => has.has(kind));
    return has.has(allergen) || kinds.length > 0 ? [allergen, ...kinds] : [];
  });
}

/** Each key once, in the fixed order. */
export function normalAdditives(keys: readonly Additive[]): Additive[] {
  const has = new Set(keys);
  return ADDITIVES.filter((key) => has.has(key));
}
