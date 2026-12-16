'use client';

import type { Reservation } from '@durby/shared';
import type { LabelKey } from '@durby/i18n';
import { useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import type { ApiErrorCode } from '../../lib/auth/errors';
import { type HostAction, runAction, undoChange } from '../../lib/reservations/host';
import { useActionKey } from '../../lib/use-action-key';
import { Button } from '../ui/button';
import { ConfirmAction } from '../users/common';

/**
 * A booking's status actions, shared by the timeline rows and the host map's table panel (docs/modules/reservations.md
 * → Web, Host map): one place runs them, handles a table taken out of service and undoes.
 */

export const ACTION_LABEL: Record<HostAction, LabelKey> = {
  arrive: 'reservations.host.actions.arrive',
  seat: 'reservations.host.actions.seat',
  finish: 'reservations.host.actions.finish',
  'no-show': 'reservations.host.actions.noShow',
  cancel: 'reservations.host.actions.cancel',
};

export interface BookingActions {
  busy: boolean;
  failure: ApiErrorCode | 'unknown' | null;
  run: (what: HostAction) => Promise<void>;
  /** For ConfirmAction (cancel, no-show): its onDone gets no answer, so this passes it on. */
  confirmed: (what: 'cancel' | 'no-show') => () => ReturnType<typeof runAction>;
  undo: () => Promise<void>;
}

export function useBookingActions(
  booking: Reservation,
  onDone: (booking: Reservation) => void,
  onChangeTables: (booking: Reservation, mode: 'move' | 'seat') => void,
): BookingActions {
  const { store } = useAuth();
  const action = useActionKey();
  const [failure, setFailure] = useState<ApiErrorCode | 'unknown' | null>(null);
  const [busy, setBusy] = useState(false);

  const confirmed = (what: 'cancel' | 'no-show') => async () => {
    const result = await runAction(store, action, booking.id, what);
    if (result.ok && result.data) onDone(result.data);
    return result;
  };

  async function run(what: HostAction) {
    setBusy(true);
    setFailure(null);
    const result = await runAction(store, action, booking.id, what);
    setBusy(false);
    if (result.ok && result.data) return onDone(result.data);
    const code = result.ok ? 'unknown' : result.code;
    // The booking's own table was archived since: seat it elsewhere.
    if (what === 'seat' && code === 'reservations.table_not_in_service') {
      return onChangeTables(booking, 'seat');
    }
    setFailure(code);
  }

  const undo = async () => {
    setBusy(true);
    setFailure(null);
    const result = await undoChange(store, action, booking.id, booking.lastChange.id);
    setBusy(false);
    if (result.ok && result.data) onDone(result.data);
    else setFailure(result.ok ? 'unknown' : result.code);
  };

  return { busy, failure, run, confirmed, undo };
}

/** The status buttons: Arrive, Seat, Finish, then No-show and Cancel (both confirm first). */
export function StatusActions({
  actions,
  live,
  guest,
  testPrefix,
  state,
}: {
  actions: readonly HostAction[];
  /** Today's floor at Now: arrive, seat, finish and no-show only then. */
  live: boolean;
  guest: string;
  testPrefix: string;
  state: BookingActions;
}) {
  const t = useT();
  return (
    <>
      {live &&
        actions
          .filter((a) => a !== 'cancel' && a !== 'no-show')
          .map((a) => (
            <Button
              key={a}
              variant={a === 'seat' ? 'default' : 'outline'}
              disabled={state.busy}
              data-testid={`${testPrefix}-${a}`}
              onClick={() => void state.run(a)}
            >
              {t(ACTION_LABEL[a])}
            </Button>
          ))}
      {live && actions.includes('no-show') && (
        <ConfirmAction
          trigger={t('reservations.host.actions.noShow')}
          title={t('reservations.host.confirmNoShow.title', { guest })}
          description={t('reservations.host.confirmNoShow.description')}
          confirm={t('reservations.host.actions.noShow')}
          testId={`${testPrefix}-no-show`}
          run={state.confirmed('no-show')}
          onDone={() => undefined}
        />
      )}
      {actions.includes('cancel') && (
        <ConfirmAction
          trigger={t('reservations.host.actions.cancel')}
          title={t('reservations.host.confirmCancel.title', { guest })}
          description={t('reservations.host.confirmCancel.description')}
          confirm={t('reservations.host.actions.cancel')}
          testId={`${testPrefix}-cancel`}
          run={state.confirmed('cancel')}
          onDone={() => undefined}
        />
      )}
    </>
  );
}
