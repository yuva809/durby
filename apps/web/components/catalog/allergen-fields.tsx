'use client';

import {
  type Additive,
  ADDITIVES,
  type AllergenKey,
  ALLERGENS,
  allergenKinds,
  normalAdditives,
  normalAllergens,
} from '@durby/shared';
import { useId } from 'react';
import { useT } from '../../app/labels-provider';
import { Checkbox } from '../ui/checkbox';
import { Label } from '../ui/label';

export interface AllergenForm {
  allergens: AllergenKey[];
  additives: Additive[];
  allergensChecked: boolean;
}

/** The allergens and additives of the product dialog (docs/modules/catalog.md → Allergens, ADR 0097). */
export function AllergenFields({
  value,
  onChange,
}: {
  value: AllergenForm;
  onChange: (next: AllergenForm) => void;
}) {
  const t = useT();
  const id = useId();
  const setAllergen = (key: AllergenKey, on: boolean) => {
    // Without the allergen its kinds go too (`gluten.wheat` with `gluten`).
    const rest = value.allergens.filter((k) => k !== key && !k.startsWith(`${key}.`));
    onChange({ ...value, allergens: normalAllergens(on ? [...value.allergens, key] : rest) });
  };
  const setAdditive = (key: Additive, on: boolean) => {
    const rest = value.additives.filter((k) => k !== key);
    onChange({ ...value, additives: normalAdditives(on ? [...rest, key] : rest) });
  };
  const box = (key: string, label: string, checked: boolean, set: (on: boolean) => void) => (
    <div key={key} className="flex min-h-9 items-center gap-2">
      <Checkbox
        id={`${id}-${key}`}
        checked={checked}
        onCheckedChange={(next) => set(next === true)}
      />
      <Label htmlFor={`${id}-${key}`} className="font-normal">
        {label}
      </Label>
    </div>
  );

  return (
    <details className="rounded-lg border border-border p-3" data-testid="allergen-fields">
      <summary className="min-h-9 cursor-pointer text-sm font-medium">
        {t('catalog.allergenInfo.title')}
        {!value.allergensChecked && (
          <span className="ml-2 font-normal text-muted-foreground">
            {t('catalog.allergenInfo.missing')}
          </span>
        )}
      </summary>
      <div className="flex flex-col gap-3 pt-2">
        <p className="text-sm text-muted-foreground">{t('catalog.allergenInfo.hint')}</p>
        <fieldset className="grid gap-x-4 sm:grid-cols-2">
          <legend className="text-sm font-medium">{t('catalog.allergenInfo.allergens')}</legend>
          {ALLERGENS.map((allergen) => {
            const on = value.allergens.includes(allergen);
            const kinds = on ? allergenKinds(allergen) : [];
            return (
              <div key={allergen}>
                {box(allergen, t(`catalog.allergens.${allergen}`), on, (next) =>
                  setAllergen(allergen, next),
                )}
                {kinds.length > 0 && (
                  <div className="ml-7">
                    {kinds.map((kind) =>
                      box(
                        kind,
                        t(`catalog.allergens.${kind}`),
                        value.allergens.includes(kind),
                        (next) => setAllergen(kind, next),
                      ),
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </fieldset>
        <fieldset className="grid gap-x-4 sm:grid-cols-2">
          <legend className="text-sm font-medium">{t('catalog.allergenInfo.additives')}</legend>
          {ADDITIVES.map((key) =>
            box(key, t(`catalog.additives.${key}`), value.additives.includes(key), (next) =>
              setAdditive(key, next),
            ),
          )}
        </fieldset>
        <div className="border-t border-border pt-2">
          {box(
            'checked',
            t('catalog.allergenInfo.checked'),
            value.allergensChecked,
            (allergensChecked) => onChange({ ...value, allergensChecked }),
          )}
          <p className="text-sm text-muted-foreground">{t('catalog.allergenInfo.checkedHint')}</p>
        </div>
      </div>
    </details>
  );
}
