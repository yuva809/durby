import type { MouseEvent } from 'react';

/**
 * Changes the address without asking the server for the page (ADR 0098): the floor and its tables are one page, so
 * waiters can move between tables without a connection. Next.js follows `history.pushState` (usePathname).
 */
export function goWithin(href: string): void {
  window.history.pushState(null, '', href);
  window.scrollTo(0, 0);
}

/** For a link's onClick; a new tab or window (modified click) works as usual. */
export const stayWithin = (href: string) => (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  event.preventDefault();
  goWithin(href);
};
