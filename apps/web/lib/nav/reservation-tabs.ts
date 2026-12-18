import type { LabelKey } from '@durby/i18n';
import { CalendarClock } from 'lucide-react';
import type { NavItem } from './registry';

/**
 * The tabs of Reservations (one sidebar item, docs/modules/reservations.md → Web): the door, the bookings over a few
 * days and the guests. All need the module and reservations.bookings.read.
 */
const tab = (id: string, href: string, label: LabelKey): NavItem => ({
  id,
  href,
  label,
  icon: CalendarClock,
  group: 'modules',
  feature: 'reservations',
  permission: 'reservations.bookings.read',
});

export const RESERVATION_TABS: readonly NavItem[] = [
  tab('host', '/host', 'reservations.nav.host'),
  tab('bookings', '/reservations', 'reservations.nav.bookings'),
  tab('customers', '/reservations/customers', 'reservations.nav.customers'),
];
