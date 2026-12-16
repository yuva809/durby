'use client';

import type { AvailabilityItem } from '@durby/shared';
import { CircleSlash } from 'lucide-react';
import { useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { allergenLines } from '../../lib/catalog/allergen-text';
import { loadAvailability, setAvailability } from '../../lib/catalog/availability-api';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { cn } from '../../lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../ui/dialog';
import { Input } from '../ui/input';
import { Loaded } from '../users/common';

/**
 * "Sold out & allergens" on the till and the kitchen and bar screens (docs/modules/catalog.md → Sold out, ADR 0097).
 * Only for holders of `catalog.availability.edit`; renders nothing for others.
 */
export function AvailabilityDialog({
  locationId,
  onChanged,
  compact = false,
}: {
  locationId: string;
  onChanged?: () => void;
  /** Below 640 px only the icon shows (the label stays for screen readers): it shares a row with the search. */
  compact?: boolean;
}) {
  const t = useT();
  const { session } = useAuth();
  const [open, setOpen] = useState(false);
  if (!session?.activePermissions.includes('catalog.availability.edit')) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          className={cn('min-h-11', compact && 'max-sm:size-11 max-sm:px-0')}
          data-testid="availability-open"
        >
          {compact && <CircleSlash aria-hidden className="sm:hidden" />}
          <span className={cn(compact && 'max-sm:sr-only')}>{t('catalog.availability.title')}</span>
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={t('catalog.availability.close')} className="max-w-2xl">
        <DialogTitle>{t('catalog.availability.title')}</DialogTitle>
        <DialogDescription>{t('catalog.availability.hint')}</DialogDescription>
        <AvailabilityList locationId={locationId} onChanged={onChanged} />
      </DialogContent>
    </Dialog>
  );
}

function AvailabilityList({
  locationId,
  onChanged,
}: {
  locationId: string;
  onChanged?: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const [items, reload] = useResource(locationId, () => loadAvailability(store, locationId));
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needle = query.trim().toLocaleLowerCase();

  async function toggle(item: AvailabilityItem) {
    setBusy(true);
    setError(null);
    const result = await setAvailability(store, action, {
      locationId,
      productId: item.productId,
      soldOut: !item.soldOut,
    });
    setBusy(false);
    if (!result.ok) {
      setError(t(errorLabel(result.code)));
      return;
    }
    reload();
    onChanged?.();
  }

  return (
    <>
      <Input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('catalog.availability.search')}
        aria-label={t('catalog.availability.search')}
      />
      <Notice text={error} tone="error" />
      <Loaded resource={items} reload={reload}>
        {(all) => {
          const shown = all.filter(
            (i) =>
              needle === '' ||
              i.name.toLocaleLowerCase().includes(needle) ||
              (i.menuNumber?.toLocaleLowerCase().startsWith(needle) ?? false),
          );
          if (shown.length === 0)
            return <p className="text-muted-foreground">{t('catalog.availability.nothing')}</p>;
          return (
            <ul className="flex flex-col divide-y divide-border">
              {shown.map((item) => (
                <li
                  key={item.productId}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                  data-testid="availability-item"
                  data-name={item.name}
                >
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {item.menuNumber && <span className="tabular-nums">{item.menuNumber}</span>}
                      {item.name}
                      {item.soldOut && <Badge>{t('catalog.availability.soldOut')}</Badge>}
                    </p>
                    <p className="text-xs text-muted-foreground">{item.categoryName}</p>
                    {allergenLines(t, item).map((line) => (
                      <p key={line} className="text-sm text-muted-foreground">
                        {line}
                      </p>
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    className="min-h-11"
                    disabled={busy}
                    aria-label={t(
                      item.soldOut
                        ? 'catalog.availability.restoreNamed'
                        : 'catalog.availability.markNamed',
                      { name: item.name },
                    )}
                    onClick={() => void toggle(item)}
                    data-testid="availability-toggle"
                  >
                    {t(item.soldOut ? 'catalog.availability.restore' : 'catalog.availability.mark')}
                  </Button>
                </li>
              ))}
            </ul>
          );
        }}
      </Loaded>
    </>
  );
}
