'use client';

import type { RequestsHintsResponse } from '@durby/shared';
import { Hourglass, type LucideIcon, PackageOpen, PackageX, Store } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { shortQuantity } from '../../lib/inventory/format';
import { loadRequestsHints } from '../../lib/orders/overview-api';
import { moneyFormat } from '../../lib/pos/format';
import { useResource } from '../../lib/use-resource';
import { Card } from '../ui/card';
import { Loaded } from '../users/common';

type Product = RequestsHintsResponse['runningOut']['items'][number];

/** Hints before "Show all". */
const SHORT = 5;

/**
 * "Look at this" on the overview of branch orders (docs/modules/orders.md, ADR 0113): one sentence per thing that needs
 * a look now, whatever the page is filtered by. A branch or a product in it filters the page.
 */
export function RequestsHints({
  resourceKey,
  locale,
  onBranch,
  onItem,
}: {
  /** Changes with the organization and its limits: the hints are read again. */
  resourceKey: string;
  locale: string;
  onBranch: (branch: { id: string; name: string }) => void;
  onItem: (item: Pick<Product, 'itemId' | 'name' | 'unit'>) => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const [resource, reload] = useResource(resourceKey, () => loadRequestsHints(store));
  return (
    <Card className="flex flex-col gap-2 p-4" data-testid="overview-hints">
      <h3 className="font-medium">{t('orders.overview.hints.title')}</h3>
      <Loaded resource={resource} reload={reload}>
        {(hints) => <List hints={hints} locale={locale} onBranch={onBranch} onItem={onItem} />}
      </Loaded>
    </Card>
  );
}

function List({
  hints,
  locale,
  onBranch,
  onItem,
}: {
  hints: RequestsHintsResponse;
  locale: string;
  onBranch: (branch: { id: string; name: string }) => void;
  onItem: (item: Pick<Product, 'itemId' | 'name' | 'unit'>) => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const { quietBranches, runningOut, notOrdered } = hints;
  const quantity = (i: { quantity: string; unit: Product['unit'] }) =>
    `${shortQuantity(i.quantity)} ${t(`inventory.units.${i.unit}`)}`;
  const lasts = (i: Product) => {
    const values = { name: i.name, days: String(i.daysLeft), quantity: quantity(i) };
    if (Number(i.quantity) <= 0) return t('orders.overview.hints.gone', { name: i.name });
    if (i.daysLeft === 0) return t('orders.overview.hints.runsOutNow', values);
    return t(
      i.daysLeft === 1 ? 'orders.overview.hints.runsOutOne' : 'orders.overview.hints.runsOut',
      values,
    );
  };
  // The branches first: few, and one call settles it.
  const taps = [
    ...quietBranches.map((b) => ({
      key: b.locationId,
      icon: Store,
      text: t(
        b.usualDays <= 1 ? 'orders.overview.hints.quietDaily' : 'orders.overview.hints.quiet',
        { name: b.name, days: String(b.daysSince), usual: String(b.usualDays) },
      ),
      onTap: () => onBranch({ id: b.locationId, name: b.name }),
    })),
    ...runningOut.items.map((i) => ({
      key: i.itemId,
      icon: Number(i.quantity) <= 0 ? PackageX : Hourglass,
      text: lasts(i),
      onTap: () => onItem(i),
    })),
  ];
  const idle = notOrdered && notOrdered.count > 0 ? notOrdered : null;
  if (taps.length === 0 && !idle) {
    return <p className="text-sm text-muted-foreground">{t('orders.overview.hints.none')}</p>;
  }
  const unlisted = runningOut.count - runningOut.items.length;
  return (
    <>
      <ul className="flex flex-col divide-y">
        {(all ? taps : taps.slice(0, SHORT)).map(({ key, icon, text, onTap }) => (
          <li key={key}>
            <button
              type="button"
              onClick={onTap}
              className="flex min-h-11 w-full items-start gap-3 py-2.5 text-left text-sm hover:bg-muted"
              data-testid="overview-hint"
            >
              <Line icon={icon}>{text}</Line>
            </button>
          </li>
        ))}
        {all && unlisted > 0 && (
          <li className="py-2.5 text-sm">
            <Link href="/inventory">
              {t('orders.overview.hints.moreOut', { count: String(unlisted) })}
            </Link>
          </li>
        )}
      </ul>
      {taps.length > SHORT && (
        <button
          type="button"
          className="min-h-9 self-start text-sm text-primary"
          onClick={() => setAll(!all)}
          data-testid="overview-hints-all"
        >
          {all
            ? t('orders.overview.hints.less')
            : t('orders.overview.hints.all', { count: String(taps.length) })}
        </button>
      )}
      {idle && (
        <NotOrdered idle={idle} locale={locale} quantity={quantity} divided={taps.length > 0} />
      )}
    </>
  );
}

function Line({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
      <span className="min-w-0 break-words">{children}</span>
    </>
  );
}

/** One sentence for all of them, and the products behind it. */
function NotOrdered({
  idle,
  locale,
  quantity,
  divided,
}: {
  idle: NonNullable<RequestsHintsResponse['notOrdered']>;
  locale: string;
  quantity: (item: Product | (typeof idle.items)[number]) => string;
  divided: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const values = { count: String(idle.count), days: String(idle.days) };
  return (
    <div
      className={divided ? 'flex flex-col gap-2 border-t pt-2.5' : 'flex flex-col gap-2'}
      data-testid="overview-not-ordered"
    >
      <p className="flex items-start gap-3 text-sm">
        <Line icon={PackageOpen}>
          {idle.value === null
            ? t('orders.overview.hints.notOrdered', values)
            : t('orders.overview.hints.notOrderedValue', {
                ...values,
                value: moneyFormat(locale, idle.currency)(idle.value),
              })}
        </Line>
      </p>
      <button
        type="button"
        aria-expanded={open}
        className="min-h-9 self-start pl-7 text-sm text-primary"
        onClick={() => setOpen(!open)}
        data-testid="overview-not-ordered-show"
      >
        {t(open ? 'orders.overview.hints.hide' : 'orders.overview.hints.show')}
      </button>
      {open && (
        <ul className="flex flex-col gap-1 pl-7 text-sm">
          {idle.items.map((i) => (
            <li key={i.itemId} className="flex justify-between gap-3">
              <span className="min-w-0 break-words">{i.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{quantity(i)}</span>
            </li>
          ))}
          {idle.count > idle.items.length && (
            <li>
              <Link href="/inventory">{t('orders.overview.hints.inventory')}</Link>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
