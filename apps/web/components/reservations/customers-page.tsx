'use client';

import { RESERVATION_GUESTS_PAGE, type ReservationGuestSummary } from '@durby/shared';
import { useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { localeOf } from '../../lib/labels/labels';
import { loadGuest, loadGuests } from '../../lib/reservations/api';
import { useResource } from '../../lib/use-resource';
import { loadLocations } from '../../lib/users/api';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Loaded, NoAccess } from '../users/common';
import { STATUS_LABEL } from './reservations-page';

const READ = 'reservations.bookings.read';

/**
 * /reservations/customers (docs/modules/reservations.md → Customers): the guests who booked where the user may read
 * bookings, last visit first, with a search. Read-only; erasure stays on the booking.
 */
export function CustomersPage() {
  const { session } = useAuth();
  if (!session) return null;
  if (
    !session.activePermissions.includes(READ) ||
    !session.activeFeatures.includes('reservations')
  ) {
    return <NoAccess title="reservations.nav.customers" />;
  }
  return <Customers locale={localeOf(session)} />;
}

function Customers({ locale }: { locale: string }) {
  const t = useT();
  const { store } = useAuth();
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  // One request for every page shown so far: a search starts again at the first page.
  const [guests, reload] = useResource(`${search}|${pages}`, async () => {
    const all: ReservationGuestSummary[] = [];
    let hasMore = false;
    for (let page = 0; page < pages; page++) {
      const result = await loadGuests(store, search, page * RESERVATION_GUESTS_PAGE);
      if (!result.ok) return result;
      all.push(...result.data.data);
      hasMore = result.data.hasMore;
    }
    return { ok: true as const, data: { data: all, hasMore } };
  });
  const date = (iso: string | null) =>
    iso === null
      ? t('reservations.customers.never')
      : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('reservations.nav.customers')}</h1>
        <p className="max-w-2xl text-muted-foreground">{t('reservations.customers.intro')}</p>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setPages(1);
          setSearch(query);
        }}
      >
        <div className="grid min-w-64 gap-1.5">
          <Label htmlFor="customers-search">{t('reservations.customers.search')}</Label>
          <Input
            id="customers-search"
            data-testid="customers-search"
            type="search"
            maxLength={100}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <Button type="submit" variant="outline">
          {t('reservations.customers.find')}
        </Button>
      </form>
      <Loaded resource={guests} reload={reload}>
        {({ data, hasMore }) =>
          data.length === 0 ? (
            <p className="text-muted-foreground" data-testid="customers-empty">
              {t(search ? 'reservations.customers.noMatch' : 'reservations.customers.empty')}
            </p>
          ) : (
            <Card className="p-0">
              <ul className="divide-y divide-border">
                {data.map((guest) => (
                  <li key={guest.id}>
                    <button
                      type="button"
                      data-testid="customer-row"
                      className="flex min-h-14 w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-muted"
                      onClick={() => setOpen(guest.id)}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="font-medium">
                          {guest.name ?? t('reservations.host.noName')}
                        </span>
                        <span className="text-sm text-muted-foreground">
                          {[guest.phone, guest.email].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {t('reservations.customers.summary', {
                          count: String(guest.bookings),
                          date: date(guest.lastVisitAt),
                        })}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {hasMore && (
                <div className="border-t p-3">
                  <Button
                    variant="ghost"
                    data-testid="customers-more"
                    onClick={() => setPages((p) => p + 1)}
                  >
                    {t('reservations.customers.more')}
                  </Button>
                </div>
              )}
            </Card>
          )
        }
      </Loaded>
      <Dialog open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <DialogContent closeLabel={t('platform.common.close')}>
          {open !== null && <CustomerDetail id={open} locale={locale} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CustomerDetail({ id, locale }: { id: string; locale: string }) {
  const t = useT();
  const { store } = useAuth();
  const [guest, reload] = useResource(id, () => loadGuest(store, id));
  const [locations] = useResource('locations', () => loadLocations(store));
  const names = new Map(
    locations.status === 'ready' ? locations.data.map((l) => [l.id, l.name]) : [],
  );
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Loaded resource={guest} reload={reload}>
      {(g) => (
        <div className="flex flex-col gap-4" data-testid="customer-detail">
          <div className="flex flex-col gap-1">
            <DialogTitle>{g.name ?? t('reservations.host.noName')}</DialogTitle>
            <DialogDescription>
              {[g.phone, g.email].filter(Boolean).join(' · ') ||
                t('reservations.customers.noContact')}
            </DialogDescription>
          </div>
          <h3 className="text-sm font-medium">
            {t('reservations.customers.history', { count: String(g.bookings) })}
          </h3>
          <ul className="flex max-h-80 flex-col divide-y divide-border overflow-y-auto">
            {g.history.map((b) => (
              <li
                key={b.id}
                className="flex flex-wrap justify-between gap-2 py-2 text-sm"
                data-testid="customer-booking"
              >
                <span>
                  {when.format(new Date(b.startsAt))}
                  {names.size > 1 && names.get(b.locationId) ? ` · ${names.get(b.locationId)}` : ''}
                </span>
                <span className="text-muted-foreground">
                  {t('reservations.customers.party', { count: String(b.partySize) })} ·{' '}
                  {t(STATUS_LABEL[b.status])}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Loaded>
  );
}
