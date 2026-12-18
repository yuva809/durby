'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { activeNavItem, visibleNav } from '../../lib/nav/registry';
import { RESERVATION_TABS } from '../../lib/nav/reservation-tabs';
import { cn } from '../../lib/utils';

/**
 * The tab bar above Host, Bookings and Customers (one sidebar item, docs/modules/reservations.md → Web). UI hints
 * only: every page and the api check again. Scrolls sideways on narrow screens like the settings tabs.
 */
export function ReservationTabs() {
  const t = useT();
  const pathname = usePathname();
  const { session } = useAuth();
  if (!session) return null;
  const tabs = visibleNav(RESERVATION_TABS, session);
  if (tabs.length < 2) return null;
  const current = activeNavItem(tabs, pathname);
  return (
    <nav aria-label={t('reservations.nav.tabsLabel')} className="-mx-4 mb-4 border-b sm:-mx-8">
      <ul className="flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] sm:px-8 [&::-webkit-scrollbar]:hidden">
        {tabs.map((tab) => {
          const active = tab.id === current?.id;
          return (
            <li key={tab.id} className="shrink-0">
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                data-testid={`reservation-tab-${tab.id}`}
                className={cn(
                  '-mb-px flex min-h-11 items-center border-b-2 px-3 text-sm font-medium whitespace-nowrap no-underline hover:no-underline',
                  active
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {t(tab.label)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
