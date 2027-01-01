'use client';

import { useT } from '../../app/labels-provider';
import { Field } from '../form-dialog';
import { Input } from '../ui/input';

/** Best before and, for items that track lots, the batch number of goods coming in (ADR 0110). */
export function ExpiryFields({
  id,
  expiresOn,
  onExpiresOn,
  lotNumber,
  onLotNumber,
  missing,
}: {
  id: string;
  expiresOn: string;
  onExpiresOn: (value: string) => void;
  /** Null: the item keeps no lots, so no batch number either. */
  lotNumber: string | null;
  onLotNumber: (value: string) => void;
  missing: boolean;
}) {
  const t = useT();
  return (
    <section className="grid gap-4 sm:grid-cols-2" data-testid="expiry-fields">
      <Field
        id={`${id}-expires-on`}
        label={t('inventory.fields.expiresOn')}
        problem={missing ? t('inventory.expiry.required') : null}
      >
        <Input
          id={`${id}-expires-on`}
          type="date"
          value={expiresOn}
          aria-invalid={missing || undefined}
          onChange={(e) => onExpiresOn(e.target.value)}
          data-testid="expiry-date"
        />
      </Field>
      {lotNumber !== null && (
        <Field id={`${id}-lot-number`} label={t('inventory.expiry.lotNumber')} problem={null}>
          <Input
            id={`${id}-lot-number`}
            value={lotNumber}
            maxLength={64}
            autoComplete="off"
            onChange={(e) => onLotNumber(e.target.value)}
            data-testid="expiry-lot"
          />
        </Field>
      )}
    </section>
  );
}
