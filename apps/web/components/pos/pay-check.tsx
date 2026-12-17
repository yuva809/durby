'use client';

import type { GuestCheck, Receipt } from '@durby/shared';
import { Banknote, CreditCard } from 'lucide-react';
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

type Method = 'cash' | 'card';
const METHODS = ['cash', 'card'] as const;

/**
 * Paying a guest check at the billing counter (docs/modules/fiscal.md → Paying, ADR 0090): tap cash or card, then
 * enter the amount. More cash than due is change; less leaves a rest for the other method. The answer is the
 * TSE-signed receipt, shown and printed at once.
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
  // Nothing chosen at first, so a card payment isn't booked as cash by mistake.
  const [method, setMethod] = useState<Method | null>(null);
  // What was typed for it; null: the whole amount due, which follows tip and voucher.
  const [typed, setTyped] = useState<string | null>(null);
  // The other method pays the rest.
  const [split, setSplit] = useState(false);
  // Cash given for a rest in cash; null: exactly the rest.
  const [restGiven, setRestGiven] = useState<string | null>(null);
  // A tip on top (ADR 0093): the payments then add up to total plus tip.
  const [tip, setTip] = useState('0.00');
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
  const tipCents = cents(tip);
  const voucherCents = voucher?.cents ?? 0;
  const moneyDueCents = totalCents + (tipCents ?? 0) - voucherCents;
  const enteredCents = typed === null ? moneyDueCents : cents(typed);
  const restCents = enteredCents === null ? 0 : Math.max(0, moneyDueCents - enteredCents);
  const other: Method = method === 'cash' ? 'card' : 'cash';
  const splitting = split && restCents > 0;
  const paid = { cash: 0, card: 0 };
  if (method !== null && enteredCents !== null) {
    paid[method] = Math.min(enteredCents, moneyDueCents);
    if (splitting) paid[other] = restCents;
  }
  // What the guest handed over (ADR 0106); only worth noting when there is change.
  const restGivenCents = restGiven === null ? restCents : cents(restGiven);
  const givenCents =
    method === 'cash' ? enteredCents : splitting && method === 'card' ? restGivenCents : null;
  const changeCents = givenCents === null ? 0 : Math.max(0, givenCents - paid.cash);
  const problem =
    enteredCents === null || (enteredCents === 0 && moneyDueCents > 0)
      ? t('fiscal.pay.enterAmount')
      : method === 'card' && enteredCents > moneyDueCents
        ? t('fiscal.pay.cardTooMuch', { total: amount(moneyDueCents) })
        : null;
  const restProblem =
    splitting && method === 'card' && (restGivenCents === null || restGivenCents < restCents)
      ? t('fiscal.errors.cashGivenTooLow')
      : null;
  // A voucher can pay for everything; then there is no method to choose.
  const ready =
    tipCents !== null &&
    (moneyDueCents === 0 ||
      (method !== null &&
        problem === null &&
        restProblem === null &&
        paid.cash + paid.card === moneyDueCents));

  function choose(next: Method) {
    setMethod(next);
    setTyped(null);
    setSplit(false);
    setRestGiven(null);
  }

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
  }

  function removeVoucher() {
    setVoucher(null);
  }

  useEffect(() => {
    if (receipt) onPrint(receipt);
  }, [receipt, onPrint]);

  async function pay() {
    if (!ready) return;
    setBusy(true);
    setFailure(null);
    const payments = METHODS.filter((m) => paid[m] > 0).map((m) => ({
      method: m,
      amount: amount(paid[m]),
    }));
    const r = await checkout(store, action, {
      guestCheckId: check.id,
      payments,
      ...(training ? { training: true } : {}),
      ...(tipCents ? { tip: amount(tipCents) } : {}),
      ...(voucher ? { vouchers: [{ code: voucher.code, amount: amount(voucher.cents) }] } : {}),
      ...(changeCents > 0 ? { cashGiven: amount(paid.cash + changeCents) } : {}),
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
      {moneyDueCents > 0 && (
        <div className="grid grid-cols-2 gap-3" role="group" aria-label={t('fiscal.pay.method')}>
          {METHODS.map((m) => {
            const Icon = m === 'cash' ? Banknote : CreditCard;
            return (
              <Button
                key={m}
                type="button"
                variant={method === m || (splitting && other === m) ? 'default' : 'outline'}
                aria-pressed={method === m || (splitting && other === m)}
                className="min-h-14 gap-2 text-base"
                onClick={() => choose(m)}
                data-testid={`pay-method-${m}`}
              >
                <Icon aria-hidden />
                {t(`fiscal.receipt.method.${m}`)}
              </Button>
            );
          })}
        </div>
      )}
      {moneyDueCents > 0 && method !== null && (
        <>
          <Field
            id={`${id}-amount`}
            label={t(method === 'cash' ? 'fiscal.pay.cashGiven' : 'fiscal.pay.cardAmount')}
            problem={problem}
          >
            <Input
              // Another method starts over, ready to be typed over.
              key={method}
              id={`${id}-amount`}
              autoFocus
              inputMode="decimal"
              autoComplete="off"
              value={typed ?? amount(moneyDueCents)}
              onFocus={(e) => e.target.select()}
              onChange={(e) => {
                setTyped(e.target.value);
                setRestGiven(null);
              }}
              data-testid="pay-amount"
            />
          </Field>
          {problem === null && restCents > 0 && !splitting && (
            <div className="flex flex-col gap-2">
              <p className="text-sm" data-testid="pay-rest">
                {t('fiscal.pay.rest', { amount: amount(restCents) })}
              </p>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => setSplit(true)}
                data-testid="pay-rest-other"
              >
                {t(other === 'cash' ? 'fiscal.pay.restCash' : 'fiscal.pay.restCard', {
                  amount: amount(restCents),
                })}
              </Button>
            </div>
          )}
          {splitting && (
            <p className="font-medium tabular-nums" data-testid="pay-split">
              {t(`fiscal.receipt.method.${other}`)}: {amount(restCents)}
            </p>
          )}
          {splitting && method === 'card' && (
            <Field id={`${id}-given`} label={t('fiscal.pay.cashGiven')} problem={restProblem}>
              <Input
                id={`${id}-given`}
                inputMode="decimal"
                autoComplete="off"
                value={restGiven ?? amount(restCents)}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setRestGiven(e.target.value)}
                data-testid="pay-given"
              />
            </Field>
          )}
          {changeCents > 0 && (
            <p className="text-base font-semibold tabular-nums" data-testid="pay-change">
              {t('fiscal.pay.changeDue', { amount: amount(changeCents) })}
            </p>
          )}
        </>
      )}
      <Field id={`${id}-tip`} label={t('fiscal.pay.tip')} problem={null}>
        <Input
          id={`${id}-tip`}
          inputMode="decimal"
          value={tip}
          onChange={(e) => setTip(e.target.value)}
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
      <Button onClick={() => void pay()} disabled={busy || !ready} data-testid="pay-submit">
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
