'use client';

import { BILL_CANCEL_REASON_MAX_LENGTH } from '@durby/shared';
import { useId, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { cancelBill } from '../../lib/pos/bills';
import { useActionKey } from '../../lib/use-action-key';
import { Field, FormDialog } from '../form-dialog';
import { Input } from '../ui/input';

/** Cancels a bill with a reason (`pos.bills.cancel`): at Checkout and on the table's order page. */
export function CancelBill({
  billId,
  number,
  onCancelled,
  testId = 'checkout-cancel-bill',
  compact = false,
}: {
  billId: string;
  /** The check number in the title. */
  number: string;
  onCancelled: () => void;
  testId?: string;
  /** A small trigger, for a row. */
  compact?: boolean;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <FormDialog
      trigger={t('pos.checkout.cancelBill')}
      triggerVariant={compact ? 'ghost' : 'outline'}
      triggerClassName={compact ? 'h-8 px-2' : undefined}
      testId={testId}
      title={t('pos.checkout.cancelTitle', { number })}
      onOpen={() => {
        setReason('');
        setProblem(null);
      }}
      submit={() => {
        if (!reason.trim()) {
          setProblem(t('pos.checkout.reasonRequired'));
          return null;
        }
        return cancelBill(store, action, billId, { reason: reason.trim() });
      }}
      onDone={onCancelled}
    >
      <p className="text-sm text-muted-foreground">{t('pos.checkout.cancelDescription')}</p>
      <Field id={`${id}-reason`} label={t('pos.checkout.cancelReason')} problem={problem}>
        <Input
          id={`${id}-reason`}
          value={reason}
          maxLength={BILL_CANCEL_REASON_MAX_LENGTH}
          onChange={(e) => setReason(e.target.value)}
          data-testid="checkout-cancel-reason"
        />
      </Field>
    </FormDialog>
  );
}
