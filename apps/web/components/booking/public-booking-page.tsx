'use client';

import { createTranslator, DEFAULT_LOCALE, isLocale, LOCALES, type Locale } from '@durby/i18n';
import type {
  Hold,
  PublicAvailability,
  PublicBooking,
  PublicBookingPage as PageInfo,
} from '@durby/shared';
import { CalendarX2, CheckCircle2, Minus, Plus } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { type ApiErrorCode, errorLabel } from '../../lib/auth/errors';
import {
  bookHeld,
  holdSlot,
  loadAvailability,
  loadBookingPage,
  manageHref,
  sendRequest,
} from '../../lib/reservations/public-booking';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Label } from '../ui/label';

type Translate = ReturnType<typeof createTranslator>;
type Picked = { start: string; kind: 'available' | 'request'; hold: Hold | null };

/** YYYY-MM-DD of `at` in `timeZone`. */
export function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
}

/**
 * /b/<slug> (docs/modules/reservations.md → R2.6): a guest books a table, phone first and without signing in. Party
 * size, day and a free time; picking a time holds it (R2.2) while the guest fills in the form; larger parties send a
 * request (R2.3b). Afterwards the manage link (`/b/manage#<token>`), the same as in the email. Labels in the
 * restaurant's language (defaults only, like the QR menu); the guest may switch.
 */
/**
 * `embed`: inside the overlay frame of a restaurant's website (`/embed.js`, R2.6b). The done screen then offers Close
 * (tells the overlay to close) and opens the manage link in a tab of its own.
 */
export function PublicBookingPage({ slug, embed = false }: { slug: string; embed?: boolean }) {
  const [page, setPage] = useState<PageInfo | null>(null);
  const [failed, setFailed] = useState<ApiErrorCode | 'unknown' | null>(null);

  useEffect(() => {
    let current = true;
    void loadBookingPage(slug).then((r) => {
      if (!current) return;
      if (r.ok) setPage(r.data);
      else setFailed(r.code);
    });
    return () => {
      current = false;
    };
  }, [slug]);

  if (failed) {
    const t = createTranslator(DEFAULT_LOCALE);
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background px-6 text-center">
        <CalendarX2 aria-hidden className="size-10 text-muted-foreground" />
        <p role="alert" className="max-w-sm text-foreground">
          {t(errorLabel(failed))}
        </p>
      </main>
    );
  }
  if (!page) return <main className="min-h-dvh bg-background" aria-busy="true" />;
  return <Booking slug={slug} page={page} embed={embed} />;
}

function Booking({ slug, page, embed }: { slug: string; page: PageInfo; embed: boolean }) {
  const [locale, setLocale] = useState<Locale>(
    isLocale(page.locale) ? page.locale : DEFAULT_LOCALE,
  );
  const t = createTranslator(locale);
  const today = localDate(new Date(), page.timeZone);
  const [party, setParty] = useState(2);
  const [date, setDate] = useState(today);
  // Availability per (date, party, reload): a stale answer never shows for a new choice.
  const [reload, setReload] = useState(0);
  const key = `${date}|${party}|${reload}`;
  const [loaded, setLoaded] = useState<{ key: string; data: PublicAvailability } | null>(null);
  const times = loaded?.key === key ? loaded.data : null;
  const [picked, setPicked] = useState<Picked | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState<PublicBooking | null>(null);
  const holdRef = useRef<string | undefined>(undefined);

  const when = (iso: string, style: 'time' | 'full' = 'full') =>
    new Intl.DateTimeFormat(
      locale,
      style === 'time'
        ? { timeStyle: 'short', timeZone: page.timeZone }
        : { dateStyle: 'full', timeStyle: 'short', timeZone: page.timeZone },
    ).format(new Date(iso));

  const refresh = useCallback(() => setReload((n) => n + 1), []);

  useEffect(() => {
    let current = true;
    void loadAvailability(slug, date, party).then((r) => {
      if (!current) return;
      if (r.ok) setLoaded({ key, data: r.data });
      else setMessage(t(errorLabel(r.code)));
    });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `t` follows the language only; `key` covers the rest
  }, [slug, key]);

  // The hold runs out: back to the times.
  useEffect(() => {
    if (!picked?.hold) return;
    const ms = Date.parse(picked.hold.expiresAt) - Date.now();
    const timer = setTimeout(
      () => {
        setPicked(null);
        setMessage(t('reservations.public.holdExpired'));
        refresh();
      },
      // setTimeout fires at once past 2^31-1 ms; holds last minutes anyway.
      Math.min(Math.max(ms, 0), 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-armed per hold only
  }, [picked?.hold]);

  async function pick(start: string, kind: 'available' | 'request') {
    setMessage(null);
    if (kind === 'request') {
      setPicked({ start, kind, hold: null });
      return;
    }
    const r = await holdSlot(slug, {
      startsAt: start,
      partySize: party,
      replaceHoldId: holdRef.current,
    });
    if (!r.ok) {
      setMessage(t(errorLabel(r.code)));
      refresh();
      return;
    }
    holdRef.current = r.data.holdId;
    setPicked({ start, kind, hold: r.data });
  }

  if (done) return <Done booking={done} t={t} when={when} locale={locale} embed={embed} />;

  return (
    <main className="min-h-dvh bg-background text-foreground" lang={locale}>
      <Header page={page} t={t} locale={locale} setLocale={setLocale} />
      <div className="mx-auto flex max-w-md flex-col gap-6 px-4 py-6">
        {message && (
          <p role="alert" className="rounded-md border border-border bg-muted px-3 py-2 text-sm">
            {message}
          </p>
        )}
        {picked ? (
          <Details
            slug={slug}
            page={page}
            party={party}
            picked={picked}
            locale={locale}
            t={t}
            when={when}
            onBack={() => {
              setPicked(null);
              refresh();
            }}
            onDone={setDone}
            onTaken={(text) => {
              setPicked(null);
              setMessage(text);
              refresh();
            }}
          />
        ) : (
          <>
            <PartySize party={party} setParty={setParty} t={t} />
            <div className="flex flex-col gap-2">
              <Label htmlFor="booking-date">{t('reservations.public.date')}</Label>
              <Input
                id="booking-date"
                type="date"
                value={date}
                min={today}
                max={page.lastBookableDate}
                onChange={(e) => e.target.value && setDate(e.target.value)}
              />
            </div>
            <Times
              times={times}
              t={t}
              when={when}
              onPick={(start, kind) => void pick(start, kind)}
            />
          </>
        )}
      </div>
    </main>
  );
}

function Header({
  page,
  t,
  locale,
  setLocale,
}: {
  page: PageInfo;
  t: Translate;
  locale: Locale;
  setLocale: (l: Locale) => void;
}) {
  return (
    <header className="flex flex-col items-center gap-1 border-b border-border bg-card px-4 pt-6 pb-4 text-center">
      <h1 className="text-2xl font-bold">{page.restaurant}</h1>
      {page.location !== page.restaurant && (
        <p className="text-sm text-muted-foreground">{page.location}</p>
      )}
      <div role="group" aria-label={t('reservations.public.language')} className="mt-2 flex gap-1">
        {LOCALES.map((l) => (
          <button
            key={l}
            type="button"
            aria-pressed={l === locale}
            onClick={() => setLocale(l)}
            className={cn(
              'rounded px-2 py-1 text-xs uppercase',
              l === locale ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
            )}
          >
            {l}
          </button>
        ))}
      </div>
    </header>
  );
}

function PartySize({
  party,
  setParty,
  t,
}: {
  party: number;
  setParty: (n: number) => void;
  t: Translate;
}) {
  return (
    <div className="flex items-center justify-between">
      <span className="font-medium" id="party-label">
        {t('reservations.public.guests')}
      </span>
      <div className="flex items-center gap-3" role="group" aria-labelledby="party-label">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t('reservations.public.fewer')}
          disabled={party <= 1}
          onClick={() => setParty(party - 1)}
        >
          <Minus aria-hidden />
        </Button>
        <output aria-live="polite" data-testid="party-size" className="w-24 text-center">
          {t('reservations.public.guestCount', { count: party })}
        </output>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t('reservations.public.more')}
          disabled={party >= 30}
          onClick={() => setParty(party + 1)}
        >
          <Plus aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function Times({
  times,
  t,
  when,
  onPick,
}: {
  times: PublicAvailability | null;
  t: Translate;
  when: (iso: string, style?: 'time' | 'full') => string;
  onPick: (start: string, kind: 'available' | 'request') => void;
}) {
  if (!times) return <div aria-busy="true" className="h-24" />;
  if (times.closed) return <p>{t('reservations.public.closed')}</p>;
  const open = times.slots.filter((s) => s.status !== 'full');
  if (open.length === 0) return <p>{t('reservations.public.noTimes')}</p>;
  const anyRequest = open.some((s) => s.status === 'request');
  return (
    <section aria-labelledby="times-heading" className="flex flex-col gap-2">
      <h2 id="times-heading" className="font-medium">
        {t('reservations.public.times')}
      </h2>
      <ul className="grid grid-cols-3 gap-2">
        {open.map((s) => (
          <li key={s.start}>
            <Button
              type="button"
              variant={s.status === 'request' ? 'outline' : 'default'}
              className="w-full"
              onClick={() => onPick(s.start, s.status as 'available' | 'request')}
            >
              {s.status === 'request'
                ? t('reservations.public.requestTime', { time: when(s.start, 'time') })
                : when(s.start, 'time')}
            </Button>
          </li>
        ))}
      </ul>
      {anyRequest && (
        <p className="text-sm text-muted-foreground">{t('reservations.public.requestHint')}</p>
      )}
    </section>
  );
}

function Details({
  slug,
  page,
  party,
  picked,
  locale,
  t,
  when,
  onBack,
  onDone,
  onTaken,
}: {
  slug: string;
  page: PageInfo;
  party: number;
  picked: Picked;
  locale: Locale;
  t: Translate;
  when: (iso: string, style?: 'time' | 'full') => string;
  onBack: () => void;
  onDone: (b: PublicBooking) => void;
  onTaken: (message: string) => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [marketing, setMarketing] = useState(false);
  useEffect(() => heading.current?.focus(), []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const text = (k: string) => {
      const raw = form.get(k);
      const v = typeof raw === 'string' ? raw.trim() : '';
      return v === '' ? undefined : v;
    };
    const guest = {
      name: text('name') ?? '',
      email: text('email') ?? '',
      phone: text('phone'),
      locale,
    };
    const common = {
      guest,
      guestNote: text('note'),
      marketingOptIn: marketing,
      website: text('website'),
    };
    setBusy(true);
    setError(null);
    const r =
      picked.kind === 'request'
        ? await sendRequest(slug, { ...common, startsAt: picked.start, partySize: party })
        : await bookHeld(slug, { ...common, holdId: picked.hold!.holdId });
    setBusy(false);
    if (r.ok) return onDone(r.data);
    if (r.code === 'reservations.hold_not_found') return onTaken(t(errorLabel(r.code)));
    setError(t(errorLabel(r.code)));
  }

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-4"
      aria-labelledby={`${id}-h`}
    >
      <h2 id={`${id}-h`} ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
        {t('reservations.public.details')}
      </h2>
      <p aria-live="polite" className="text-sm" data-testid="picked">
        {t('reservations.public.summary', { party, when: when(picked.start) })}
        <br />
        {picked.hold
          ? t('reservations.public.heldUntil', { time: when(picked.hold.expiresAt, 'time') })
          : t('reservations.public.requestChosen', { when: when(picked.start) })}
      </p>
      <Field
        id={`${id}-name`}
        name="name"
        label={t('reservations.public.name')}
        required
        autoComplete="name"
      />
      <Field
        id={`${id}-email`}
        name="email"
        type="email"
        label={t('reservations.public.email')}
        required
        autoComplete="email"
      />
      <Field
        id={`${id}-phone`}
        name="phone"
        type="tel"
        label={t('reservations.public.phone')}
        autoComplete="tel"
      />
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-note`}>{t('reservations.public.note')}</Label>
        <textarea
          id={`${id}-note`}
          name="note"
          maxLength={500}
          rows={3}
          className="rounded-md border border-input bg-card px-3 py-2 text-sm"
        />
      </div>
      {/* Honeypot: people never see it (R2.2). */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label htmlFor={`${id}-website`}>Website</label>
        <input id={`${id}-website`} name="website" tabIndex={-1} autoComplete="off" />
      </div>
      <div className="flex items-start gap-2">
        <Checkbox
          id={`${id}-marketing`}
          checked={marketing}
          onCheckedChange={(v) => setMarketing(v === true)}
        />
        <Label htmlFor={`${id}-marketing`} className="font-normal">
          {t('reservations.public.marketing', { restaurant: page.restaurant })}
        </Label>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={onBack}>
          {t('reservations.public.changeTime')}
        </Button>
        <Button type="submit" className="flex-1" disabled={busy}>
          {picked.kind === 'request'
            ? t('reservations.public.sendRequest')
            : t('reservations.public.book')}
        </Button>
      </div>
    </form>
  );
}

function Field({
  id,
  label,
  ...props
}: { id: string; label: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...props} />
    </div>
  );
}

function Done({
  booking,
  t,
  when,
  locale,
  embed,
}: {
  booking: PublicBooking;
  t: Translate;
  when: (iso: string, style?: 'time' | 'full') => string;
  locale: Locale;
  embed: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const title =
    booking.status === 'booked'
      ? t('reservations.public.bookedTitle')
      : booking.status === 'pending'
        ? t('reservations.public.pendingTitle')
        : t('reservations.public.requestedTitle');
  const extra =
    booking.status === 'pending'
      ? t('reservations.public.pendingText')
      : booking.status === 'requested'
        ? t('reservations.public.requestedText')
        : null;
  return (
    <main
      className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground"
      lang={locale}
    >
      <CheckCircle2 aria-hidden className="size-10 text-primary" />
      <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold outline-none">
        {title}
      </h1>
      <p>{booking.restaurant}</p>
      <p>
        {t('reservations.public.summary', {
          party: booking.partySize,
          when: when(booking.startsAt),
        })}
      </p>
      <p className="text-sm text-muted-foreground">
        {t('reservations.public.number', { number: booking.number })}
      </p>
      {extra && <p>{extra}</p>}
      <p className="text-sm">{t('reservations.public.emailOnItsWay')}</p>
      <a
        href={manageHref(booking.manageToken)}
        className="text-primary underline"
        {...(embed && { target: '_blank', rel: 'noopener' })}
      >
        {t('reservations.public.manageLink')}
      </a>
      {embed && (
        <Button
          variant="outline"
          // No data in the message, so any parent may read it; embed.js checks it comes from here.
          onClick={() => window.parent.postMessage({ type: 'durby:close' }, '*')}
        >
          {t('reservations.public.close')}
        </Button>
      )}
    </main>
  );
}
