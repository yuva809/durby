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

/** Products running out before "Show all". */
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
  const { quietBranches, runningOut, outOfStock, notOrdered } = hints;
  const quantity = (i: { quantity: string; unit: Product['unit'] }) =>
    `${shortQuantity(i.quantity)} ${t(`inventory.units.${i.unit}`)}`;
  const lasts = (i: Product) => {
    const values = { name: i.name, days: String(i.daysLeft), quantity: quantity(i) };
    if (i.daysLeft === 0) return t('orders.overview.hints.runsOutNow', values);
    return t(
      i.daysLeft === 1 ? 'orders.overview.hints.runsOutOne' : 'orders.overview.hints.runsOut',
      values,
    );
  };
  const soon = all ? runningOut.items : runningOut.items.slice(0, SHORT);
  // What can still be helped first.
  const taps = [
    ...soon.map((i) => ({
      key: i.itemId,
      icon: Hourglass,
      text: lasts(i),
      onTap: () => onItem(i),
    })),
    ...quietBranches.map((b) => ({
      key: b.locationId,
      icon: Store,
      text: t(
        b.usualDays <= 1 ? 'orders.overview.hints.quietDaily' : 'orders.overview.hints.quiet',
        { name: b.name, days: String(b.daysSince), usual: String(b.usualDays) },
      ),
      onTap: () => onBranch({ id: b.locationId, name: b.name }),
    })),
  ];
  const idle = notOrdered && notOrdered.count > 0 ? notOrdered : null;
  if (taps.length === 0 && !idle && outOfStock.count === 0) {
    return <p className="text-sm text-muted-foreground">{t('orders.overview.hints.none')}</p>;
  }
  const unlisted = runningOut.count - runningOut.items.length;
  return (
    <ul className="flex flex-col divide-y">
      {taps.map(({ key, icon, text, onTap }, n) => (
        <li key={key}>
          <button
            type="button"
            onClick={onTap}
            className="flex min-h-11 w-full items-start gap-3 py-2.5 text-left text-sm hover:bg-muted"
            data-testid="overview-hint"
          >
            <Line icon={icon}>{text}</Line>
          </button>
          {n === soon.length - 1 && runningOut.items.length > SHORT && (
            <button
              type="button"
              className="min-h-9 pl-7 text-sm text-primary"
              onClick={() => setAll(!all)}
              data-testid="overview-hints-all"
            >
              {all
                ? t('orders.overview.hints.less')
                : t('orders.overview.hints.all', { count: String(runningOut.items.length) })}
            </button>
          )}
          {n === soon.length - 1 && all && unlisted > 0 && (
            <Link href="/inventory" className="block py-2 pl-7 text-sm">
              {t('orders.overview.hints.moreOut', { count: String(unlisted) })}
            </Link>
          )}
        </li>
      ))}
      {outOfStock.count > 0 && (
        <Group
          icon={PackageX}
          text={
            outOfStock.count === 1
              ? t('orders.overview.hints.outOfStockOne')
              : t('orders.overview.hints.outOfStock', { count: String(outOfStock.count) })
          }
          more={outOfStock.count > outOfStock.items.length}
          rows={outOfStock.items.map((i) => ({
            id: i.itemId,
            name: i.name,
            detail: t('orders.overview.hints.times', { count: String(i.times) }),
            onTap: () => onItem(i),
          }))}
          testId="overview-out-of-stock"
        />
      )}
      {idle && (
        <Group
          icon={PackageOpen}
          text={t(
            idle.value === null
              ? 'orders.overview.hints.notOrdered'
              : 'orders.overview.hints.notOrderedValue',
            {
              count: String(idle.count),
              days: String(idle.days),
              ...(idle.value === null
                ? {}
                : { value: moneyFormat(locale, idle.currency)(idle.value) }),
            },
          )}
          more={idle.count > idle.items.length}
          rows={idle.items.map((i) => ({ id: i.itemId, name: i.name, detail: quantity(i) }))}
          testId="overview-not-ordered"
        />
      )}
    </ul>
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

interface GroupRow {
  id: string;
  name: string;
  detail: string;
  onTap?: () => void;
}

/** One sentence for many products, and the list behind it. */
function Group({
  icon,
  text,
  rows,
  more,
  testId,
}: {
  icon: LucideIcon;
  text: string;
  rows: readonly GroupRow[];
  /** There are more than listed. */
  more: boolean;
  testId: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-col py-2.5" data-testid={testId}>
      <p className="flex items-start gap-3 text-sm">
        <Line icon={icon}>{text}</Line>
      </p>
      <button
        type="button"
        aria-expanded={open}
        className="min-h-9 self-start pl-7 text-sm text-primary"
        onClick={() => setOpen(!open)}
        data-testid={`${testId}-show`}
      >
        {t(open ? 'orders.overview.hints.hide' : 'orders.overview.hints.show')}
      </button>
      {open && (
        <ul className="flex flex-col pl-7 text-sm">
          {rows.map(({ id, name, detail, onTap }) => {
            const line = (
              <>
                <span className="min-w-0 break-words">{name}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">{detail}</span>
              </>
            );
            return (
              <li key={id}>
                {onTap ? (
                  <button
                    type="button"
                    onClick={onTap}
                    className="flex min-h-9 w-full items-center justify-between gap-3 py-1 text-left hover:bg-muted"
                    data-testid={`${testId}-row`}
                  >
                    {line}
                  </button>
                ) : (
                  <div className="flex justify-between gap-3 py-1">{line}</div>
                )}
              </li>
            );
          })}
          {more && (
            <li className="py-1">
              <Link href="/inventory">{t('orders.overview.hints.inventory')}</Link>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
