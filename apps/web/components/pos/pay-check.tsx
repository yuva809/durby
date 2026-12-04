'use client';

import type { GuestCheck, Receipt } from '@durby/shared';
import { useEffect, useId, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { checkout } from '../../lib/fiscal/api';
import { useActionKey } from '../../lib/use-action-key';
import { Field } from '../form-dialog';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { FiscalReceipt } from './fiscal-receipt';
import { ReceiptLinkButton } from './receipt-link';

const cents = (text: string) => {
  const value = text.trim().replace(',', '.');
  return /^\d{1,8}(\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : null;
};
const amount = (c: number) => (c / 100).toFixed(2);

/**
 * Paying a guest check at the billing counter (docs/modules/fiscal.md, ADR 0090): cash and card amounts that add up
 * to the check's total; the answer is the TSE-signed receipt, shown and printed at once.
 */
export function PayCheck({
  check,
  onPrint,
}: {
  check: GuestCheck;
  /** Prints the receipt (the page's print root). */
  onPrint: (receipt: Receipt) => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const totalCents = Math.round(Number(check.totals.gross) * 100);
  const [cash, setCash] = useState(amount(totalCents));
  const [card, setCard] = useState('0.00');
  // A tip on top (ADR 0093): the payments then add up to total plus tip.
  const [tip, setTip] = useState('0.00');
  // A training booking (ADR 0091): signed as TRAINING, printed as such.
  const [training, setTraining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const cashCents = cents(cash);
  const cardCents = cents(card);
  const tipCents = cents(tip);
  const dueCents = totalCents + (tipCents ?? 0);
  const matches =
    cashCents !== null &&
    cardCents !== null &&
    tipCents !== null &&
    cashCents + cardCents === dueCents;

  useEffect(() => {
    if (receipt) onPrint(receipt);
  }, [receipt, onPrint]);

  async function pay() {
    if (!matches) return;
    setBusy(true);
    setFailure(null);
    const payments = [
      ...(cashCents > 0 ? [{ method: 'cash' as const, amount: amount(cashCents) }] : []),
      ...(cardCents > 0 ? [{ method: 'card' as const, amount: amount(cardCents) }] : []),
    ];
    const r = await checkout(store, action, {
      guestCheckId: check.id,
      payments,
      ...(training ? { training: true } : {}),
      ...(tipCents ? { tip: amount(tipCents) } : {}),
    });
    setBusy(false);
    if (r.ok && r.data) setReceipt(r.data);
    else if (!r.ok) setFailure(t(errorLabel(r.code)));
  }

  if (receipt) {
    return (
      <div className="flex flex-col gap-3" data-testid="pay-done">
        <div className="rounded-md border border-border bg-background p-3">
          <FiscalReceipt receipt={receipt} />
        </div>
        <Button variant="outline" onClick={() => onPrint(receipt)} data-testid="pay-reprint">
          {t('fiscal.pay.print')}
        </Button>
        <ReceiptLinkButton receiptId={receipt.id} />
      </div>
    );
  }
  return (
    <div
      className="flex flex-col gap-3 rounded-md border border-border p-3"
      data-testid="pay-check"
    >
      <div className="grid grid-cols-2 gap-3">
        <Field id={`${id}-cash`} label={t('fiscal.receipt.method.cash')} problem={null}>
          <Input
            id={`${id}-cash`}
            inputMode="decimal"
            value={cash}
            onChange={(e) => setCash(e.target.value)}
            data-testid="pay-cash"
          />
        </Field>
        <Field id={`${id}-card`} label={t('fiscal.receipt.method.card')} problem={null}>
          <Input
            id={`${id}-card`}
            inputMode="decimal"
            value={card}
            onChange={(e) => setCard(e.target.value)}
            data-testid="pay-card"
          />
        </Field>
      </div>
      <Field id={`${id}-tip`} label={t('fiscal.pay.tip')} problem={null}>
        <Input
          id={`${id}-tip`}
          inputMode="decimal"
          value={tip}
          onChange={(e) => {
            const next = cents(e.target.value);
            // Cash follows the tip while there is no card amount, so the usual case needs one field.
            if (next !== null && cardCents === 0) setCash(amount(totalCents + next));
            setTip(e.target.value);
          }}
          data-testid="pay-tip"
        />
      </Field>
      {!matches && (
        <p className="text-sm text-destructive">
          {tipCents
            ? t('fiscal.pay.mismatchTip', { total: amount(dueCents) })
            : t('fiscal.pay.mismatch', { total: amount(totalCents) })}
        </p>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={training}
          onChange={(e) => setTraining(e.target.checked)}
          data-testid="pay-training"
        />
        {t('fiscal.pay.training')}
      </label>
      <Notice text={failure} tone="error" />
      <Button onClick={() => void pay()} disabled={busy || !matches} data-testid="pay-submit">
        {t('fiscal.pay.submit', { total: amount(dueCents) })}
      </Button>
    </div>
  );
}
