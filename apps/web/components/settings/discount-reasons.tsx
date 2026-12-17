'use client';

import {
  DISCOUNT_REASON_MAX_LENGTH,
  discountReasonsSchema,
  MAX_DISCOUNT_REASONS,
  type ResolvedSetting,
} from '@durby/shared';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { deleteSetting, putSetting } from '../../lib/settings/api';
import { useActionKey } from '../../lib/use-action-key';
import { STANDARD_REASONS } from '../pos/discount-dialog';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input } from '../ui/input';

const KEY = 'pos.discountReasons';

/**
 * The reasons the Discount dialog offers (docs/modules/pos.md → Step 4b, ADR 0036 §5), for all locations or one
 * location's own. Starts with the reasons in use; an empty setting means the built-in ones.
 */
export function DiscountReasons({
  locationId,
  setting,
  onChanged,
}: {
  locationId: string | null;
  setting: ResolvedSetting | undefined;
  onChanged: () => void;
}) {
  const t = useT();
  const { store, session } = useAuth();
  const save = useActionKey();
  const reset = useActionKey();
  const canManage = session?.activePermissions.includes('platform.settings.manage') ?? false;
  const stored = discountReasonsSchema.safeParse(setting?.value);
  const own = stored.success ? stored.data.reasons : [];
  const start = own.length > 0 ? own : STANDARD_REASONS.map((label) => t(label));
  const [rows, setRows] = useState(() => start.map((text, key) => ({ key, text })));
  const [nextKey, setNextKey] = useState(start.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const texts = rows.map((r) => r.text.trim());
  const changed = texts.length !== start.length || texts.some((text, i) => text !== start[i]);
  const ownHere = setting?.source === (locationId === null ? 'organization' : 'location');

  const edit = (next: typeof rows) => {
    setError(null);
    setRows(next);
  };
  const move = (from: number, to: number) => {
    const next = [...rows];
    next.splice(to, 0, ...next.splice(from, 1));
    edit(next);
  };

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

  function submit() {
    if (texts.some((text) => text === '')) return setError(t('pos.discountReasons.blank'));
    if (new Set(texts.map((text) => text.toLowerCase())).size < texts.length) {
      return setError(t('pos.discountReasons.double'));
    }
    void write(() => putSetting(store, save, KEY, { reasons: texts }, locationId ?? undefined));
  }

  return (
    <Card className="flex max-w-2xl flex-col gap-4 p-4" data-testid="discount-reasons">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">{t('pos.discountReasons.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('pos.discountReasons.description')}</p>
      </div>
      <ol className="flex flex-col gap-2">
        {rows.map((row, i) => (
          <li key={row.key} className="flex items-center gap-1">
            <Input
              aria-label={t('pos.discountReasons.reason', { number: String(i + 1) })}
              className="min-w-0 flex-1"
              value={row.text}
              maxLength={DISCOUNT_REASON_MAX_LENGTH}
              disabled={!canManage || busy}
              onChange={(e) =>
                edit(rows.map((r) => (r.key === row.key ? { ...r, text: e.target.value } : r)))
              }
              data-testid="discount-reason-input"
            />
            {canManage && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('pos.discountReasons.up', { reason: row.text })}
                  disabled={busy || i === 0}
                  onClick={() => move(i, i - 1)}
                >
                  <ArrowUp aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('pos.discountReasons.down', { reason: row.text })}
                  disabled={busy || i === rows.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('pos.discountReasons.remove', { reason: row.text })}
                  disabled={busy || rows.length === 1}
                  onClick={() => edit(rows.filter((r) => r.key !== row.key))}
                >
                  <Trash2 aria-hidden />
                </Button>
              </>
            )}
          </li>
        ))}
      </ol>
      {error && <Notice text={error} tone="error" />}
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy || rows.length >= MAX_DISCOUNT_REASONS}
            onClick={() => {
              edit([...rows, { key: nextKey, text: '' }]);
              setNextKey(nextKey + 1);
            }}
            data-testid="discount-reason-add"
          >
            <Plus aria-hidden />
            {t('pos.discountReasons.add')}
          </Button>
          <Button
            type="button"
            disabled={busy || !changed}
            onClick={submit}
            data-testid="discount-reasons-save"
          >
            {t('platform.common.save')}
          </Button>
          {ownHere && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void write(() => deleteSetting(store, reset, KEY, locationId ?? undefined))
              }
              data-testid="discount-reasons-reset"
            >
              {t(
                locationId === null
                  ? 'pos.discountReasons.useStandard'
                  : 'pos.processingSettings.useOrganization',
              )}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}
