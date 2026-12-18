'use client';

import type { Reservation, ReservationsFloorTable } from '@durby/shared';
import { Users } from 'lucide-react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { errorLabel } from '../../lib/auth/errors';
import { actionsFor, clockTime, walkInFacts } from '../../lib/reservations/host';
import { joinedWith, lookOf } from '../../lib/reservations/host-map';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../ui/sheet';
import { StatusActions, useBookingActions } from './booking-actions';
import { LOOKS } from './host-map';

/**
 * A table of the host map (docs/modules/reservations.md → Host map → Table panel): what is on it now and next, with
 * the existing actions. Away from Now the panel shows the moment and offers no actions: they act on now.
 */
export function HostTablePanel({
  table,
  tables,
  bookings,
  timeZone,
  viewingAt,
  now,
  horizonMinutes,
  canManage,
  onClose,
  onDone,
  onChangeTables,
  onWalkIn,
  onShowFit,
}: {
  /** null: closed. */
  table: ReservationsFloorTable | null;
  tables: readonly ReservationsFloorTable[];
  bookings: readonly Reservation[];
  timeZone: string;
  /** The moment shown when it isn't Now (HH:mm at the location); null at Now. */
  viewingAt: string | null;
  now: number;
  horizonMinutes: number;
  canManage: boolean;
  onClose: () => void;
  onDone: (booking: Reservation) => void;
  onChangeTables: (booking: Reservation, mode: 'move' | 'seat') => void;
  /** Left out when the caller's role doesn't see Walk-in (reservations.walkInHiddenRoles). */
  onWalkIn?: (tableId: string) => void;
  onShowFit: (booking: Reservation) => void;
}) {
  const t = useT();
  return (
    <Sheet open={table !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        closeLabel={t('reservations.host.map.close')}
        data-testid="host-panel"
        // A bottom sheet on phones, a side panel from md up.
        className={cn(
          'inset-x-0 top-auto bottom-0 max-h-[85dvh] w-full max-w-none overflow-y-auto rounded-t-2xl border-t',
          'md:inset-x-auto md:top-0 md:right-0 md:bottom-0 md:max-h-none md:w-96 md:rounded-none md:border-t-0',
        )}
      >
        {table && (
          <PanelBody
            table={table}
            tables={tables}
            bookings={bookings}
            timeZone={timeZone}
            viewingAt={viewingAt}
            now={now}
            horizonMinutes={horizonMinutes}
            canManage={canManage}
            onDone={onDone}
            onChangeTables={onChangeTables}
            onWalkIn={onWalkIn}
            onShowFit={onShowFit}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function PanelBody({
  table,
  tables,
  bookings,
  timeZone,
  viewingAt,
  now,
  horizonMinutes,
  canManage,
  onDone,
  onChangeTables,
  onWalkIn,
  onShowFit,
}: {
  table: ReservationsFloorTable;
  tables: readonly ReservationsFloorTable[];
  bookings: readonly Reservation[];
  timeZone: string;
  viewingAt: string | null;
  now: number;
  horizonMinutes: number;
  canManage: boolean;
  onDone: (booking: Reservation) => void;
  onChangeTables: (booking: Reservation, mode: 'move' | 'seat') => void;
  /** Left out when the caller's role doesn't see Walk-in (reservations.walkInHiddenRoles). */
  onWalkIn?: (tableId: string) => void;
  onShowFit: (booking: Reservation) => void;
}) {
  const t = useT();
  const look = lookOf(table);
  const { icon: Icon, label } = LOOKS[look];
  const atNow = viewingAt === null;
  const byId = new Map(bookings.map((b) => [b.id, b]));
  const current = table.current;
  const walkIn = walkInFacts(table, now, timeZone, t);
  const currentBooking = current?.reservationId ? byId.get(current.reservationId) : undefined;
  const nextBooking = table.next ? byId.get(table.next.reservationId) : undefined;
  const joined = joinedWith(table, tables, bookings);
  const seatable =
    atNow && canManage && (table.state === 'free' || table.state === 'reserved_soon');
  const card = {
    timeZone,
    now,
    horizonMinutes,
    actions: atNow && canManage,
    onDone,
    onChangeTables,
    onShowFit,
  };

  return (
    <div className="flex flex-col gap-4 p-5 pr-14">
      <div className="flex flex-col gap-1">
        <SheetTitle className="not-sr-only text-xl font-semibold">
          {t('reservations.host.map.table', { name: table.name })}
        </SheetTitle>
        <SheetDescription className="not-sr-only flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span
            className="inline-flex items-center gap-1 font-medium text-foreground"
            data-testid="panel-state"
          >
            <Icon aria-hidden className="size-4" />
            {t(label)}
          </span>
          <span className="inline-flex items-center gap-1">
            <Users aria-hidden className="size-3.5" />
            {t('reservations.host.seats', { count: String(table.seats) })}
          </span>
          {joined.length > 0 && (
            <span data-testid="panel-joined">
              {t('reservations.host.map.joined', { tables: joined.join(' + ') })}
            </span>
          )}
        </SheetDescription>
      </div>

      {viewingAt !== null && (
        <p className="rounded-md bg-muted px-3 py-2 text-sm" data-testid="panel-viewing">
          {t('reservations.host.map.viewing', { time: viewingAt })}
        </p>
      )}

      {current && (
        <section className="flex flex-col gap-2" data-testid="panel-current">
          <h3 className="text-sm font-medium text-muted-foreground">
            {t('reservations.host.map.current')}
          </h3>
          {currentBooking ? (
            <BookingCard booking={currentBooking} {...card} />
          ) : (
            <p className="flex flex-wrap gap-x-2 text-sm" data-testid="panel-walk-in">
              {/* A till order shows no amounts or items: Host holds no pos order key. */}
              <span className="font-medium">
                {walkIn?.since ?? current.guestName ?? t('reservations.host.noName')}
              </span>
              {current.partySize !== null && (
                <span className="text-muted-foreground">
                  {t('reservations.host.partyOf', { count: String(current.partySize) })}
                </span>
              )}
              {walkIn ? (
                <span className="text-muted-foreground tabular-nums">{walkIn.minutes}</span>
              ) : (
                <span className="text-muted-foreground">
                  {t('reservations.host.since', { time: clockTime(current.since, timeZone) })}
                </span>
              )}
              {walkIn?.turn && (
                <span className={cn('text-muted-foreground', table.overrun && 'text-destructive')}>
                  {walkIn.turn}
                </span>
              )}
            </p>
          )}
          {current.servedBy && (
            <p className="text-sm text-muted-foreground" data-testid="panel-served-by">
              {t('reservations.host.servedBy', { name: current.servedBy })}
            </p>
          )}
        </section>
      )}

      {table.next && (
        <section className="flex flex-col gap-2" data-testid="panel-next">
          <h3 className="text-sm font-medium text-muted-foreground">
            {t('reservations.host.map.next')}
          </h3>
          {nextBooking ? (
            <BookingCard booking={nextBooking} {...card} />
          ) : (
            <p className="text-sm">
              {t('reservations.host.nextBooking', {
                time: clockTime(table.next.startsAt, timeZone),
                guest: table.next.guestName ?? t('reservations.host.noName'),
                count: String(table.next.partySize),
              })}
            </p>
          )}
        </section>
      )}

      {!current && !table.next && (
        <p className="text-sm text-muted-foreground">{t('reservations.host.map.noBooking')}</p>
      )}

      {seatable && onWalkIn && (
        <Button variant="outline" data-testid="panel-walk-in" onClick={() => onWalkIn(table.id)}>
          {t('reservations.host.seatWalkIn')}
        </Button>
      )}
    </div>
  );
}

function BookingCard({
  booking,
  timeZone,
  now,
  horizonMinutes,
  actions: withActions,
  onDone,
  onChangeTables,
  onShowFit,
}: {
  booking: Reservation;
  timeZone: string;
  now: number;
  horizonMinutes: number;
  /** At Now with the edit key: the status actions and Change tables. */
  actions: boolean;
  onDone: (booking: Reservation) => void;
  onChangeTables: (booking: Reservation, mode: 'move' | 'seat') => void;
  onShowFit: (booking: Reservation) => void;
}) {
  const t = useT();
  const state = useBookingActions(booking, onDone, onChangeTables);
  const guest =
    booking.guest.anonymisedAt !== null
      ? t('reservations.guest.erased')
      : (booking.guest.name ?? t('reservations.host.noName'));
  const actions = actionsFor(booking, now, horizonMinutes);
  const open = actions.length > 0;
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
      data-testid="panel-booking"
      data-guest={booking.guest.name ?? ''}
    >
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-lg font-semibold tabular-nums">
          {clockTime(booking.startsAt, timeZone)}–{clockTime(booking.endsAt, timeZone)}
        </span>
        <span className="font-medium">{guest}</span>
        <span className="text-sm text-muted-foreground">
          {t('reservations.host.partyOf', { count: String(booking.partySize) })}
        </span>
      </p>
      {booking.guestNote && (
        <p className="text-sm" data-testid="panel-guest-note">
          {t('reservations.host.map.guestNote', { note: booking.guestNote })}
        </p>
      )}
      {booking.staffNote && (
        <p className="text-sm" data-testid="panel-staff-note">
          {t('reservations.host.map.staffNote', { note: booking.staffNote })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {withActions && (
          <>
            <StatusActions actions={actions} live guest={guest} testPrefix="panel" state={state} />
            {open && (
              <Button
                variant="outline"
                disabled={state.busy}
                data-testid="panel-move"
                onClick={() => onChangeTables(booking, 'move')}
              >
                {t('reservations.host.changeTables')}
              </Button>
            )}
          </>
        )}
        {booking.status !== 'seated' && open && (
          <Button variant="ghost" data-testid="panel-fit" onClick={() => onShowFit(booking)}>
            {t('reservations.host.map.showFit')}
          </Button>
        )}
      </div>
      <Notice text={state.failure ? t(errorLabel(state.failure)) : null} tone="error" />
    </div>
  );
}
