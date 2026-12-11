'use client';

import type { LabelKey } from '@durby/i18n';
import type { PermissionKey } from '@durby/shared';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { cn } from '../../lib/utils';
import { ModulePlaceholder } from '../module-placeholder';
import { MoneyProvider } from '../pos/money';
import { NoAccess } from '../users/common';

const TABS = [
  { href: '/billing', label: 'billing.invoices.title', permission: 'billing.invoices.read' },
  {
    href: '/billing/customers',
    label: 'billing.customers.title',
    permission: 'billing.customers.read',
  },
] as const satisfies readonly { href: string; label: LabelKey; permission: PermissionKey }[];

/** Every billing page: needs the feature and `permission`; `tab` shows the tabs with it open. */
export function BillingFrame({
  title,
  permission,
  tab,
  children,
}: {
  title: LabelKey;
  permission: PermissionKey;
  tab?: (typeof TABS)[number]['href'];
  children: (
    can: (key: PermissionKey) => boolean,
    /** The active organization. */
    organizationId: string | null,
  ) => ReactNode;
}) {
  const t = useT();
  const { session } = useAuth();
  if (!session) return null;
  if (!session.activeFeatures.includes('billing'))
    return <ModulePlaceholder feature="billing" title="billing.nav.title" />;
  const permissions = new Set<string>(session.activePermissions);
  if (!permissions.has(permission)) return <NoAccess title={title} />;
  const tabs = TABS.filter((item) => permissions.has(item.permission));
  return (
    <MoneyProvider>
      {tab && tabs.length > 1 && (
        <nav aria-label={t('billing.nav.title')} className="mb-6 border-b">
          <ul className="flex gap-1">
            {tabs.map(({ href, label }) => (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={href === tab ? 'page' : undefined}
                  className={cn(
                    '-mb-px flex min-h-11 items-center border-b-2 px-3 text-sm font-medium no-underline hover:no-underline',
                    href === tab
                      ? 'border-primary text-foreground'
                      : 'border-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t(label)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {children((key) => permissions.has(key), session.activeOrganizationId)}
    </MoneyProvider>
  );
}
