import type { createTranslator } from '@durby/i18n';
import { type AllergenKey, ALLERGENS, allergenKinds, type Product } from '@durby/shared';

type T = ReturnType<typeof createTranslator>;
type Info = Pick<Product, 'allergens' | 'additives' | 'allergensChecked'>;

/** "Cereals containing gluten (Wheat, Rye)": each allergen with its kinds. */
function allergenNames(t: T, keys: readonly AllergenKey[]): string[] {
  return ALLERGENS.filter((a) => keys.includes(a)).map((allergen) => {
    const name = t(`catalog.allergens.${allergen}`);
    const kinds = allergenKinds(allergen)
      .filter((kind) => keys.includes(kind))
      .map((kind) => t(`catalog.allergens.${kind}`));
    return kinds.length === 0
      ? name
      : t('catalog.allergenInfo.kinds', { name, kinds: kinds.join(', ') });
  });
}

/**
 * What a guest or waiter reads about a product (ADR 0097). Nothing recorded is never shown as "none": until someone
 * checked the product, the text says to ask the staff.
 */
export function allergenLines(t: T, info: Info): string[] {
  const lines: string[] = [];
  if (info.allergens.length > 0) {
    lines.push(
      t('catalog.allergenInfo.contains', { list: allergenNames(t, info.allergens).join(', ') }),
    );
  }
  if (info.additives.length > 0) {
    const names = info.additives.map((key) => t(`catalog.additives.${key}`));
    lines.push(t('catalog.allergenInfo.containsAdditives', { list: names.join(', ') }));
  }
  if (!info.allergensChecked) lines.push(t('catalog.allergenInfo.ask'));
  else if (lines.length === 0) lines.push(t('catalog.allergenInfo.none'));
  return lines;
}
