'use client';

import { useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { shortQuantity } from '../../lib/inventory/format';
import { loadLots } from '../../lib/inventory/lots-api';
import { useResource } from '../../lib/use-resource';
import { cn } from '../../lib/utils';
import { Loaded } from '../users/common';
import { InventorySubPage } from './sub-page';

const WINDOWS = [7, 14, 30] as const;

/**
 * /inventory/lots, "Expiring soon" (docs/modules/inventory.md → Lots, ADR 0089): the lots of items that track them,
 * earliest best-before first, within 7, 14 or 30 days or all; past dates in red.
 */
export function LotsPage() {
  return (
    <InventorySubPage title="inventory.lots.title" description="inventory.lots.description">
      {({ organizationId }) => <Lots organizationId={organizationId} />}
    </InventorySubPage>
  );
}

function Lots({ organizationId }: { organizationId: string | null }) {
  const t = useT();
  const { store } = useAuth();
  const [days, setDays] = useState<number | null>(14);
  const [resource, reload] = useResource(`${organizationId}:${days}`, () =>
    loadLots(store, days === null ? {} : { expiringWithinDays: days }),
  );
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label={t('inventory.lots.within')} className="flex flex-wrap gap-2">
        {[...WINDOWS, null].map((d) => (
          <button
            key={d ?? 'all'}
            type="button"
            aria-pressed={days === d}
            onClick={() => setDays(d)}
            className={cn(
              'rounded-full border border-border px-3 py-1 text-sm',
              days === d ? 'border-primary bg-primary text-primary-foreground' : 'bg-card',
            )}
            data-testid={`lots-window-${d ?? 'all'}`}
          >
            {d === null ? t('inventory.lots.all') : t('inventory.lots.days', { count: d })}
          </button>
        ))}
      </div>
      <Loaded resource={resource} reload={reload}>
        {(rows) =>
          rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('inventory.lots.none')}</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm" data-testid="lots-table">
                <thead className="bg-muted text-left">
                  <tr>
                    <th className="px-3 py-2 font-medium">{t('inventory.lots.item')}</th>
                    <th className="px-3 py-2 font-medium">{t('inventory.lots.lotNumber')}</th>
                    <th className="px-3 py-2 font-medium">{t('inventory.lots.bestBefore')}</th>
                    <th className="px-3 py-2 font-medium">{t('inventory.lots.warehouse')}</th>
                    <th className="px-3 py-2 text-right font-medium">
                      {t('inventory.lots.quantity')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((l) => {
                    const expired = l.expiresOn !== null && l.expiresOn < today;
                    return (
                      <tr key={l.id} className="border-t border-border">
                        <td className="px-3 py-2">{l.itemName}</td>
                        <td className="px-3 py-2 text-muted-foreground">{l.lotNumber ?? '–'}</td>
                        <td className={cn('px-3 py-2 tabular-nums', expired && 'text-destructive')}>
                          {l.expiresOn === null
                            ? t('inventory.lots.noDate')
                            : new Date(`${l.expiresOn}T12:00:00Z`).toLocaleDateString()}
                          {expired && ` · ${t('inventory.lots.expired')}`}
                        </td>
                        <td className="px-3 py-2">{l.warehouseName}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {shortQuantity(l.quantity)} {t(`inventory.units.${l.unit}`)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
    </div>
  );
}
