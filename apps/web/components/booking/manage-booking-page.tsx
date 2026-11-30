'use client';

import {
  createTranslator,
  DEFAULT_LOCALE,
  isLocale,
  type LabelKey,
  type Locale,
} from '@durby/i18n';
import type { ManageBooking } from '@durby/shared';
import { CalendarX2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorLabel } from '../../lib/auth/errors';
import { cancelManaged, loadManaged } from '../../lib/reservations/public-booking';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../ui/alert-dialog';
import { Button } from '../ui/button';

type State =
  | { status: 'loading' }
  | { status: 'ready'; booking: ManageBooking; token: string }
  | { status: 'error'; label: LabelKey };

const STATUS: Record<ManageBooking['status'], LabelKey> = {
  requested: 'reservations.status.requested',
  pending: 'reservations.status.pending',
  booked: 'reservations.status.booked',
  arrived: 'reservations.status.arrived',
  seated: 'reservations.status.seated',
  finished: 'reservations.status.finished',
  no_show: 'reservations.status.noShow',
  cancelled: 'reservations.status.cancelled',
  declined: 'reservations.status.declined',
  expired: 'reservations.status.expired',
};

/** Takes the token out of the fragment (and the address bar), then loads the booking. */
async function open(): Promise<{ state: State; lang: Locale }> {
  const token = decodeURIComponent(window.location.hash.replace(/^#/, ''));
  // Out of the address bar (and history): a shared screenshot or copied URL no longer carries it.
  if (window.location.hash) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  const nav = navigator.language.slice(0, 2);
  const lang = isLocale(nav) ? nav : DEFAULT_LOCALE;
  if (!token) return { lang, state: { status: 'error', label: 'reservations.public.noLink' } };
  const r = await loadManaged(token);
  return {
    lang,
    state: r.ok
      ? { status: 'ready', booking: r.data, token }
      : { status: 'error', label: errorLabel(r.code) },
  };
}

/**
 * /b/manage#<token> (docs/modules/reservations.md → R2.6): the guest's booking from the link in the email or on the
 * booking page. The token lives in the fragment, so no server ever logs it; the page takes it out of the address bar
 * and sends it as a bearer token. Cancel until the cut-off; "change" is cancel and book again.
 */
export function ManageBookingPage() {
  const [state, setState] = useState<State>({ status: 'loading' });
  // The guest's browser language: the manage answer doesn't carry the restaurant's.
  const [lang, setLang] = useState<Locale>(DEFAULT_LOCALE);

  useEffect(() => {
    let current = true;
    void open().then((next) => {
      if (!current) return;
      setLang(next.lang);
      setState(next.state);
    });
    return () => {
      current = false;
    };
  }, []);

  const t = createTranslator(lang);
  if (state.status === 'loading')
    return <main className="min-h-dvh bg-background" aria-busy="true" />;
  if (state.status === 'error') {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background px-6 text-center">
        <CalendarX2 aria-hidden className="size-10 text-muted-foreground" />
        <p role="alert" className="max-w-sm text-foreground">
          {t(state.label)}
        </p>
      </main>
    );
  }
  return (
    <Booking
      booking={state.booking}
      lang={lang}
      onCancel={async () => {
        const r = await cancelManaged(state.token);
        if (r.ok) setState({ ...state, booking: r.data });
        return r.ok ? null : t(errorLabel(r.code));
      }}
    />
  );
}

function Booking({
  booking,
  lang,
  onCancel,
}: {
  booking: ManageBooking;
  lang: Locale;
  onCancel: () => Promise<string | null>;
}) {
  const t = createTranslator(lang);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const format = (iso: string, full = true) =>
    new Intl.DateTimeFormat(lang, {
      ...(full ? { dateStyle: 'full' } : { dateStyle: 'medium' }),
      timeStyle: 'short',
      timeZone: booking.timeZone,
    }).format(new Date(iso));
  const when = format(booking.startsAt);
  const active = ['requested', 'pending', 'booked'].includes(booking.status);

  return (
    <main className="min-h-dvh bg-background text-foreground" lang={lang}>
      <header className="flex flex-col items-center gap-1 border-b border-border bg-card px-4 pt-6 pb-4 text-center">
        <h1 className="text-2xl font-bold">{t('reservations.public.manageTitle')}</h1>
        <p className="text-sm text-muted-foreground">
          {booking.restaurant}
          {booking.location !== booking.restaurant && ` · ${booking.location}`}
        </p>
      </header>
      <div className="mx-auto flex max-w-md flex-col gap-4 px-4 py-6">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          <dt className="text-muted-foreground">{t('reservations.public.date')}</dt>
          <dd>{when}</dd>
          <dt className="text-muted-foreground">{t('reservations.public.guests')}</dt>
          <dd>{booking.partySize}</dd>
          <dt className="sr-only">#</dt>
          <dd className="col-span-2 text-sm text-muted-foreground">
            {t('reservations.public.number', { number: booking.number })}
          </dd>
        </dl>
        <p data-testid="manage-status" aria-live="polite" className="font-medium">
          {booking.status === 'cancelled'
            ? t('reservations.public.cancelled')
            : t(STATUS[booking.status])}
        </p>
        {active &&
          (booking.canCancel ? (
            <>
              <p className="text-sm text-muted-foreground">
                {t('reservations.public.cancelUntil', { time: format(booking.cancelUntil, false) })}
              </p>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="destructive" disabled={busy}>
                    {t('reservations.public.cancel')}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogTitle>{t('reservations.public.cancel')}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t('reservations.public.cancelConfirm', { when })}
                  </AlertDialogDescription>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('reservations.public.keep')}</AlertDialogCancel>
                    <Button
                      variant="destructive"
                      onClick={() => {
                        setBusy(true);
                        void onCancel().then((e) => {
                          setError(e);
                          setBusy(false);
                        });
                      }}
                    >
                      {t('reservations.public.cancel')}
                    </Button>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          ) : (
            <p className="text-sm">{t('reservations.public.tooLate')}</p>
          ))}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {booking.pageSlug && (
          <p className="text-sm">
            {active && booking.canCancel && <>{t('reservations.public.change')} </>}
            <a href={`/b/${booking.pageSlug}`} className="text-primary underline">
              {t('reservations.public.bookAgain')}
            </a>
          </p>
        )}
      </div>
    </main>
  );
}
