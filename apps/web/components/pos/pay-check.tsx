'use client';

import type { GuestCheck, Receipt } from '@durby/shared';
import { useEffect, useId, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { checkout, loadReceipt, lookUpVoucher } from '../../lib/fiscal/api';
import { useResource } from '../../lib/use-resource';
import { Loaded } from '../users/common';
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
  // What the guest handed over (ADR 0106): only for the change; empty when not needed.
  const [given, setGiven] = useState('');
  // A training booking (ADR 0091): signed as TRAINING, printed as such.
  const [training, setTraining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  // A multi-purpose voucher (ADR 0095): pays up to the check total, not the tip.
  const [voucherCode, setVoucherCode] = useState('');
  const [voucher, setVoucher] = useState<{ code: string; cents: number; balance: string } | null>(
    null,
  );
  const [voucherProblem, setVoucherProblem] = useState<string | null>(null);
  const cashCents = cents(cash);
  const cardCents = cents(card);
  const tipCents = cents(tip);
  const voucherCents = voucher?.cents ?? 0;
  const dueCents = totalCents + (tipCents ?? 0);
  const moneyDueCents = dueCents - voucherCents;
  const matches =
    cashCents !== null &&
    cardCents !== null &&
    tipCents !== null &&
    cashCents + cardCents === moneyDueCents;
  const givenCents = given.trim() === '' ? null : cents(given);
  const givenBad =
    given.trim() !== '' &&
    (givenCents === null || cashCents === null || cashCents === 0 || givenCents < cashCents);
  const changeCents =
    !givenBad && givenCents !== null && cashCents !== null ? givenCents - cashCents : null;

  async function applyVoucher() {
    setVoucherProblem(null);
    const r = await lookUpVoucher(store, voucherCode);
    if (!r.ok) {
      setVoucherProblem(t(errorLabel(r.code)));
      return;
    }
    if (!r.data.usable) {
      setVoucherProblem('unusable');
      return;
    }
    const use = Math.min(Math.round(Number(r.data.balance) * 100), totalCents);
    setVoucher({
      code: r.data.code,
      cents: use,
      balance: amount(Math.round(Number(r.data.balance) * 100) - use),
    });
    // Cash follows while there is no card amount, as with the tip.
    if (cardCents === 0) setCash(amount(dueCents - use));
  }

  function removeVoucher() {
    setVoucher(null);
    if (cardCents === 0) setCash(amount(dueCents));
  }

  useEffect(() => {
    if (receipt) onPrint(receipt);
  }, [receipt, onPrint]);

  async function pay() {
    if (!matches || givenBad) return;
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
      ...(voucher ? { vouchers: [{ code: voucher.code, amount: amount(voucher.cents) }] } : {}),
      ...(givenCents !== null ? { cashGiven: amount(givenCents) } : {}),
    });
    setBusy(false);
    if (r.ok && r.data) setReceipt(r.data);
    else if (!r.ok) setFailure(t(errorLabel(r.code)));
  }

  if (receipt) return <ReceiptView receipt={receipt} onPrint={onPrint} testId="pay-done" />;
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
      <Field
        id={`${id}-given`}
        label={t('fiscal.pay.cashGiven')}
        problem={givenBad ? t('fiscal.errors.cashGivenTooLow') : null}
      >
        <Input
          id={`${id}-given`}
          inputMode="decimal"
          autoComplete="off"
          value={given}
          onChange={(e) => setGiven(e.target.value)}
          data-testid="pay-given"
        />
      </Field>
      {changeCents !== null && (
        <p className="text-2xl font-semibold tabular-nums" data-testid="pay-change">
          {t('fiscal.pay.changeDue', { amount: amount(changeCents) })}
        </p>
      )}
      <Field id={`${id}-tip`} label={t('fiscal.pay.tip')} problem={null}>
        <Input
          id={`${id}-tip`}
          inputMode="decimal"
          value={tip}
          onChange={(e) => {
            const next = cents(e.target.value);
            // Cash follows the tip while there is no card amount, so the usual case needs one field.
            if (next !== null && cardCents === 0) setCash(amount(totalCents + next - voucherCents));
            setTip(e.target.value);
          }}
          data-testid="pay-tip"
        />
      </Field>
      {voucher ? (
        <div className="flex items-center justify-between gap-2 text-sm" data-testid="pay-voucher">
          <span>
            {t('fiscal.voucher.applied', {
              code: voucher.code,
              amount: amount(voucher.cents),
              balance: voucher.balance,
            })}
          </span>
          <Button variant="outline" onClick={removeVoucher} data-testid="pay-voucher-remove">
            {t('fiscal.voucher.remove')}
          </Button>
        </div>
      ) : (
        <Field id={`${id}-voucher`} label={t('fiscal.voucher.code')} problem={null}>
          <div className="flex gap-2">
            <Input
              id={`${id}-voucher`}
              autoComplete="off"
              maxLength={20}
              value={voucherCode}
              onChange={(e) => setVoucherCode(e.target.value)}
              data-testid="pay-voucher-code"
            />
            <Button
              variant="outline"
              onClick={() => void applyVoucher()}
              disabled={voucherCode.trim().length < 8}
              data-testid="pay-voucher-apply"
            >
              {t('fiscal.voucher.apply')}
            </Button>
          </div>
        </Field>
      )}
      {voucherProblem === 'unusable' ? (
        <p className="text-sm text-destructive" data-testid="pay-voucher-unusable">
          {t('fiscal.voucher.unusable')}
        </p>
      ) : (
        <Notice text={voucherProblem} tone="error" />
      )}
      {!matches && (
        <p className="text-sm text-destructive">
          {tipCents || voucherCents
            ? t('fiscal.pay.mismatchTip', { total: amount(moneyDueCents) })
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
      <Button
        onClick={() => void pay()}
        disabled={busy || !matches || givenBad}
        data-testid="pay-submit"
      >
        {t('fiscal.pay.submit', { total: amount(moneyDueCents) })}
      </Button>
    </div>
  );
}

/** A signed receipt on screen: print it again, or hand the guest the digital receipt. */
function ReceiptView({
  receipt,
  onPrint,
  testId,
}: {
  receipt: Receipt;
  onPrint: (receipt: Receipt) => void;
  testId: string;
}) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      {receipt.change !== null && (
        <p className="text-2xl font-semibold tabular-nums" data-testid="pay-done-change">
          {t('fiscal.pay.changeDue', { amount: receipt.change })}
        </p>
      )}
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

/**
 * A guest check as far as paying goes (ADR 0090): its signed receipt once paid, wherever the check is opened
 * (service, checkout); the pay form while unpaid.
 */
export function CheckPayment({
  check,
  onPrint,
}: {
  check: GuestCheck;
  onPrint: (receipt: Receipt) => void;
}) {
  const { store } = useAuth();
  const receiptId = check.receiptId ?? null;
  const [receipt, reload] = useResource(receiptId, () => loadReceipt(store, receiptId!));
  if (!receiptId) return <PayCheck check={check} onPrint={onPrint} />;
  return (
    <Loaded resource={receipt} reload={reload}>
      {(data) => <ReceiptView receipt={data} onPrint={onPrint} testId="check-receipt-paid" />}
    </Loaded>
  );
}
