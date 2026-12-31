'use client';

import { CLOSE_UNPAID_MODES, type ResolvedSetting } from '@durby/shared';
import { useId, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { deleteSetting, putSetting } from '../../lib/settings/api';
import { useActionKey } from '../../lib/use-action-key';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Label } from '../ui/label';
import { Select } from '../ui/select';

const KEY = 'pos.closeUnpaid';

/** What closing a table with something unpaid does (ADR 0111), for all locations or one location's own. */
export function CloseUnpaid({
  locationId,
  setting,
  onChanged,
}: {
  locationId: string | null;
  setting: ResolvedSetting | undefined;
  onChanged: () => void;
}) {
  const t = useT();
  const id = useId();
  const { store, session } = useAuth();
  const save = useActionKey();
  const reset = useActionKey();
  const canManage = session?.activePermissions.includes('platform.settings.manage') ?? false;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mode = CLOSE_UNPAID_MODES.find((m) => m === setting?.value) ?? 'warn';

  async function write(
    send: () => ReturnType<typeof putSetting> | ReturnType<typeof deleteSetting>,
  ) {
    setBusy(true);
    setError(null);
    const result = await send();
    setBusy(false);
    if (result.ok) onChanged();
    else setError(t(errorLabel(result.code)));
  }

  return (
    <Card className="flex max-w-2xl flex-col gap-3 p-4" data-testid="close-unpaid">
      <Label htmlFor={id} className="font-semibold">
        {t('platform.settings.posCloseUnpaid.name')}
      </Label>
      <p className="text-sm text-muted-foreground">
        {t('platform.settings.posCloseUnpaid.description')}
      </p>
      <Select
        id={id}
        value={mode}
        disabled={!canManage || busy}
        onChange={(e) =>
          void write(() => putSetting(store, save, KEY, e.target.value, locationId ?? undefined))
        }
        data-testid="close-unpaid-mode"
      >
        {CLOSE_UNPAID_MODES.map((m) => (
          <option key={m} value={m}>
            {t(`platform.settings.posCloseUnpaid.options.${m}`)}
          </option>
        ))}
      </Select>
      {error && <Notice text={error} tone="error" />}
      {canManage && locationId !== null && setting?.source === 'location' && (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={busy}
          onClick={() => void write(() => deleteSetting(store, reset, KEY, locationId))}
          data-testid="close-unpaid-reset"
        >
          {t('pos.processingSettings.useOrganization')}
        </Button>
      )}
    </Card>
  );
}
