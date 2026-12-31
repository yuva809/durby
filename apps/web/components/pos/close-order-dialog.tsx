'use client';

import type { LabelKey } from '@durby/i18n';
import { type CloseUnpaidMode, type Order, unpaidGross } from '@durby/shared';
import { useId, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { closeOrder } from '../../lib/pos/api';
import { useActionKey } from '../../lib/use-action-key';
import { Field, FormDialog } from '../form-dialog';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../ui/dialog';
import { Select } from '../ui/select';
import { ConfirmAction } from '../users/common';
import { useMoney } from './money';

/** The built-in reasons, offered while the setting `pos.closeUnpaidReasons` is empty (ADR 0111). */
export const STANDARD_CLOSE_REASONS = [
  'pos.closeUnpaid.reasons.left',
  'pos.closeUnpaid.reasons.paidOutside',
  'pos.closeUnpaid.reasons.onTheHouse',
  'pos.closeUnpaid.reasons.enteredTwice',
  'pos.closeUnpaid.reasons.test',
] as const satisfies readonly LabelKey[];

/**
 * Closes the order. With something unpaid on it, `pos.closeUnpaid` at the location decides: warn shows the amount and
 * asks for a reason, block says what to do instead, allow closes as when everything is paid (ADR 0111).
 */
export function CloseOrderDialog({
  order,
  mode,
  reasons: own,
  onClosed,
}: {
  order: Order;
  mode: CloseUnpaidMode;
  /** `pos.closeUnpaidReasons` at the table's location; empty: the built-in ones. */
  reasons: readonly string[];
  onClosed: () => void;
}) {
  const t = useT();
  const money = useMoney();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const reasons = own.length > 0 ? own : STANDARD_CLOSE_REASONS.map((label) => t(label));
  const [chosen, setChosen] = useState('');
  // The list may change while the page is open: never send a reason it doesn't show.
  const reason = reasons.includes(chosen) ? chosen : '';
  const [problem, setProblem] = useState<string | null>(null);

  const unpaid = unpaidGross(order);
  const title = t('pos.order.closeTitle', { number: order.number });

  if (mode === 'allow' || Number(unpaid) <= 0) {
    return (
      <ConfirmAction
        testId="close-order"
        trigger={t('pos.order.close')}
        title={title}
        description={t('pos.order.closeDescription')}
        confirm={t('pos.order.close')}
        run={() => closeOrder(store, action, order.id)}
        onDone={onClosed}
      />
    );
  }

  const owed = (
    <p className="font-medium" data-testid="close-unpaid-amount">
      {t('pos.closeUnpaid.amount', { amount: money(unpaid) })}
    </p>
  );

  if (mode === 'block') {
    return (
      <Dialog>
        <DialogTrigger asChild>
          <Button type="button" variant="outline" data-testid="close-order">
            {t('pos.order.close')}
          </Button>
        </DialogTrigger>
        <DialogContent closeLabel={t('platform.common.close')} aria-describedby={undefined}>
          <DialogTitle>{title}</DialogTitle>
          {owed}
          <p className="text-sm text-muted-foreground">{t('pos.closeUnpaid.blocked')}</p>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <FormDialog
      trigger={t('pos.order.close')}
      triggerVariant="outline"
      testId="close-order"
      title={title}
      submitLabel={t('pos.closeUnpaid.confirm')}
      onOpen={() => {
        setChosen('');
        setProblem(null);
      }}
      submit={() => {
        if (!reason) {
          setProblem(t('pos.order.voidReasonRequired'));
          return null;
        }
        setProblem(null);
        return closeOrder(store, action, order.id, { reason });
      }}
      onDone={onClosed}
    >
      {owed}
      <p className="text-sm text-muted-foreground">{t('pos.closeUnpaid.hint')}</p>
      <Field id={`${id}-reason`} label={t('pos.order.voidReason')} problem={problem}>
        <Select
          id={`${id}-reason`}
          value={reason}
          onChange={(e) => setChosen(e.target.value)}
          data-testid="close-reason"
        >
          <option value="">{t('pos.order.voidReasonChoose')}</option>
          {reasons.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
      </Field>
    </FormDialog>
  );
}
