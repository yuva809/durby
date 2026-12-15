'use client';

import { Menu } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { navLayout } from '../../lib/nav/layouts';
import { activeNavItem, type NavAccess, type NavItem, visibleNav } from '../../lib/nav/registry';
import { cn } from '../../lib/utils';
import { useNavLayout } from '../theme-provider';

/** What a waiter switches between during service, in this order; the rest is behind More. */
const QUICK = ['service', 'checkout', 'reservations'];

/**
 * The pages of the bottom bar on phones (docs/modules/pos.md → Phones): for people who work in Service, those they may
 * open. None on a table's order page, where the order bar has that place.
 */
export function useBottomNav(): { items: NavItem[]; current: string | undefined } | null {
  const { session } = useAuth();
  const pathname = usePathname();
  const access: NavAccess = {
    activeFeatures: session?.activeFeatures ?? [],
    activePermissions: session?.activePermissions ?? [],
  };
  const visible = visibleNav(navLayout(useNavLayout(), access).items, access);
  const items = QUICK.flatMap((id) => visible.find((item) => item.id === id) ?? []);
  if (items[0]?.id !== 'service' || pathname.startsWith('/service/')) return null;
  return { items, current: activeNavItem(visible, pathname)?.id };
}

const ITEM_CLASS =
  'flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 text-xs font-medium no-underline hover:no-underline';

/** Below 640 px only. `onMore` opens the whole menu. */
export function BottomNav({
  nav,
  onMore,
}: {
  nav: NonNullable<ReturnType<typeof useBottomNav>>;
  onMore: () => void;
}) {
  const t = useT();
  return (
    <nav
      aria-label={t('platform.shell.quickNav')}
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-card pb-[env(safe-area-inset-bottom)] sm:hidden"
      data-testid="bottom-nav"
    >
      {nav.items.map((item) => {
        const active = item.id === nav.current;
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            data-testid={`bottom-${item.id}`}
            className={cn(
              ITEM_CLASS,
              active ? 'text-primary-text' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <item.icon aria-hidden className="size-5 shrink-0" />
            <span className="max-w-full truncate">{t(item.label)}</span>
          </Link>
        );
      })}
      <button
        type="button"
        onClick={onMore}
        data-testid="bottom-more"
        className={cn(ITEM_CLASS, 'text-muted-foreground hover:text-foreground')}
      >
        <Menu aria-hidden className="size-5 shrink-0" />
        <span>{t('platform.shell.more')}</span>
      </button>
    </nav>
  );
}
