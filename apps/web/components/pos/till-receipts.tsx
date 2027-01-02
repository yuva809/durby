'use client';

import {
  FISCAL_REASON_MAX_LENGTH,
  type PosCashDirection,
  type Receipt,
  type ReceiptSummary,
} from '@durby/shared';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import {
  cancelReceipt,
  loadReceipt,
  loadReceipts,
  moveCash,
  refundReceipt,
  sellVoucher,
} from '../../lib/fiscal/api';
import { printAs } from '../../lib/pos/print';
import { qrDataUrl } from '../../lib/pos/qr';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { Field, FormDialog } from '../form-dialog';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { Loaded } from '../users/common';
import { FiscalReceipt } from './fiscal-receipt';
import { ReceiptLinkButton } from './receipt-link';
import { PrintRoot } from './kitchen-ticket';
import { useMoney } from './money';
import { useNativeReceiptPrint } from './native-print';

/** Prints a signed receipt on the roll, its QR code drawn first (ADR 0090). */
function useReceiptPrinter(locationId: string) {
  const { session } = useAuth();
  const [job, setJob] = useState<{ receipt: Receipt; qrUrl: string | null; seq: number } | null>(
    null,
  );
  const organizationName =
    session?.organizations.find((o) => o.id === session.activeOrganizationId)?.name ?? '';
  // In our Android app straight to the receipt printer (ADR 0032, 0033); elsewhere the print screen.
  const native = useNativeReceiptPrint(locationId, () => printAs(organizationName));
  const printNow = useEffectEvent(() => {
    if (!native.print('[data-testid="printed-receipt"]')) printAs(organizationName);
  });
  useEffect(() => {
    if (job) void Promise.resolve().then(printNow);
  }, [job]);
  const print = (receipt: Receipt) => {
    const code = receipt.tse?.qrCodeData;
    void (code ? qrDataUrl(code) : Promise.resolve(null)).then((qrUrl) =>
      setJob((prev) => ({ receipt, qrUrl, seq: (prev?.seq ?? 0) + 1 })),
    );
  };
  const root = (
    <>
      {native.status}
      {job && (
        <PrintRoot>
          <div key={job.seq} data-testid="printed-receipt">
            <FiscalReceipt receipt={job.receipt} qrUrl={job.qrUrl} />
          </div>
        </PrintRoot>
      )}
    </>
  );
  return { print, root };
}

/**
 * The location's latest receipts at the counter (ADR 0091): reprint one, or with `pos.bills.cancel` cancel it with a
 * reason; the storno is a signed receipt of its own and prints at once.
 */
export function TillReceipts({ locationId }: { locationId: string }) {
  const t = useT();
  const money = useMoney();
  const { store, session } = useAuth();
  const [receipts, reload] = useResource(`receipts:${locationId}`, () =>
    loadReceipts(store, locationId),
  );
  const { print, root } = useReceiptPrinter(locationId);
  const canCancel = session?.activePermissions.includes('pos.receipts.refund') ?? false;

  async function reprint(id: string) {
    const r = await loadReceipt(store, id);
    if (r.ok) print(r.data);
  }

  return (
    <>
      <Loaded resource={receipts} reload={reload}>
        {(list) =>
          list.length === 0 ? (
            <Card className="px-6 py-10 text-center text-muted-foreground">
              {t('fiscal.receipts.empty')}
            </Card>
          ) : (
            <Card className="divide-y divide-border p-0" data-testid="till-receipts">
              {list.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center gap-3 px-4 py-3"
                  data-testid="till-receipt"
                  data-number={r.number}
                >
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {r.number}
                      {r.kind === 'cancellation' && (
                        <Badge className="bg-destructive text-primary-foreground">
                          {t('fiscal.receipts.storno')}
                        </Badge>
                      )}
                      {r.kind === 'voucher_sale' && (
                        <Badge className="border border-border bg-transparent text-foreground">
                          {t('fiscal.voucher.badge')}
                        </Badge>
                      )}
                      {r.kind === 'refund' && (
                        <Badge className="border border-border bg-transparent text-foreground">
                          {t('fiscal.receipts.refundBadge')}
                        </Badge>
                      )}
                      {r.training && (
                        <Badge className="border border-border bg-transparent text-foreground">
                          {t('fiscal.receipts.training')}
                        </Badge>
                      )}
                      {r.cancelledBy && (
                        <span className="text-xs font-normal text-muted-foreground">
                          {t('fiscal.receipts.cancelledBy', { number: r.cancelledBy })}
                        </span>
                      )}
                      {Number(r.refunded) > 0 && (
                        <span
                          className="text-xs font-normal text-muted-foreground"
                          data-testid="till-receipt-refunded"
                        >
                          {t('fiscal.receipts.refunded', { amount: money(r.refunded) })}
                        </span>
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {r.guestCheckNumber ? `${r.guestCheckNumber} · ` : ''}
                      {new Date(r.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <span className="tabular-nums">{money(r.gross)}</span>
                  <Button
                    variant="outline"
                    onClick={() => void reprint(r.id)}
                    data-testid="till-receipt-print"
                  >
                    {t('fiscal.pay.print')}
                  </Button>
                  <ReceiptLinkButton receiptId={r.id} />
                  {canCancel && r.kind === 'sale' && !r.cancelledBy && !r.training && (
                    <RefundReceipt
                      receipt={r}
                      onDone={(refund) => {
                        reload();
                        print(refund);
                      }}
                    />
                  )}
                  {canCancel &&
                    (r.kind === 'sale' || r.kind === 'voucher_sale') &&
                    !r.cancelledBy && (
                      <CancelReceipt
                        receipt={r}
                        onDone={(storno) => {
                          reload();
                          print(storno);
                        }}
                      />
                    )}
                </div>
              ))}
            </Card>
          )
        }
      </Loaded>
      {root}
    </>
  );
}

function CancelReceipt({
  receipt,
  onDone,
}: {
  receipt: ReceiptSummary;
  onDone: (storno: Receipt) => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const storno = useRef<Receipt | null>(null);
  return (
    <FormDialog
      trigger={t('fiscal.receipts.cancel')}
      triggerVariant="outline"
      testId="till-receipt-cancel"
      title={t('fiscal.receipts.cancelTitle', { number: receipt.number })}
      submitLabel={t('fiscal.receipts.cancel')}
      onOpen={() => {
        setReason('');
        setProblem(null);
        storno.current = null;
      }}
      submit={() => {
        if (!reason.trim()) {
          setProblem(t('pos.checkout.reasonRequired'));
          return null;
        }
        return cancelReceipt(store, action, receipt.id, { reason: reason.trim() }).then((r) => {
          if (r.ok && r.data) storno.current = r.data;
          return r;
        });
      }}
      onDone={() => storno.current && onDone(storno.current)}
    >
      <p className="text-sm text-muted-foreground">{t('fiscal.receipts.cancelDescription')}</p>
      <Field id={`${id}-reason`} label={t('pos.checkout.cancelReason')} problem={problem}>
        <Input
          id={`${id}-reason`}
          value={reason}
          maxLength={FISCAL_REASON_MAX_LENGTH}
          onChange={(e) => setReason(e.target.value)}
          data-testid="till-receipt-reason"
        />
      </Field>
    </FormDialog>
  );
}

const REFUND_RATES = ['19', '7', '0'] as const;

/** Partial refund of a sale (ADR 0093): one VAT rate, a gross amount, cash or card, and a reason. */
function RefundReceipt({
  receipt,
  onDone,
}: {
  receipt: ReceiptSummary;
  onDone: (refund: Receipt) => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [rate, setRate] = useState<string>('19');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'card'>('cash');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const refund = useRef<Receipt | null>(null);
  return (
    <FormDialog
      trigger={t('fiscal.receipts.refund')}
      triggerVariant="outline"
      testId="till-receipt-refund"
      title={t('fiscal.receipts.refundTitle', { number: receipt.number })}
      submitLabel={t('fiscal.receipts.refund')}
      onOpen={() => {
        setRate('19');
        setAmount('');
        setMethod('cash');
        setReason('');
        setProblem(null);
        refund.current = null;
      }}
      submit={() => {
        const value = amount.trim().replace(',', '.');
        if (!/^\d{1,8}(\.\d{1,2})?$/.test(value) || Number(value) <= 0) {
          setProblem(t('fiscal.cash.amountInvalid'));
          return null;
        }
        if (!reason.trim()) {
          setProblem(t('pos.checkout.reasonRequired'));
          return null;
        }
        return refundReceipt(store, action, receipt.id, {
          amounts: [{ taxRate: rate, gross: Number(value).toFixed(2) }],
          method,
          reason: reason.trim(),
        }).then((r) => {
          if (r.ok && r.data) refund.current = r.data;
          return r;
        });
      }}
      onDone={() => refund.current && onDone(refund.current)}
    >
      <p className="text-sm text-muted-foreground">{t('fiscal.receipts.refundDescription')}</p>
      <div className="grid grid-cols-2 gap-3">
        <Field id={`${id}-rate`} label={t('fiscal.receipts.refundRate')} problem={null}>
          <Select
            id={`${id}-rate`}
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            data-testid="till-refund-rate"
          >
            {REFUND_RATES.map((r) => (
              <option key={r} value={r}>
                {r} %
              </option>
            ))}
          </Select>
        </Field>
        <Field id={`${id}-method`} label={t('fiscal.receipts.refundMethod')} problem={null}>
          <Select
            id={`${id}-method`}
            value={method}
            onChange={(e) => setMethod(e.target.value as 'cash' | 'card')}
            data-testid="till-refund-method"
          >
            <option value="cash">{t('fiscal.receipt.method.cash')}</option>
            <option value="card">{t('fiscal.receipt.method.card')}</option>
          </Select>
        </Field>
      </div>
      <Field id={`${id}-amount`} label={t('fiscal.receipts.refundAmount')} problem={null}>
        <Input
          id={`${id}-amount`}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          data-testid="till-refund-amount"
        />
      </Field>
      <Field id={`${id}-reason`} label={t('pos.checkout.cancelReason')} problem={problem}>
        <Input
          id={`${id}-reason`}
          value={reason}
          maxLength={FISCAL_REASON_MAX_LENGTH}
          onChange={(e) => setReason(e.target.value)}
          data-testid="till-refund-reason"
        />
      </Field>
    </FormDialog>
  );
}

/** Cash put into or taken out of the till (ADR 0091), signed by the TSE. */
export function CashMovementDialog({ locationId }: { locationId: string }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [direction, setDirection] = useState<PosCashDirection>('in');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <FormDialog
      trigger={t('fiscal.cash.open')}
      triggerVariant="outline"
      testId="till-cash"
      title={t('fiscal.cash.title')}
      submitLabel={t('fiscal.cash.submit')}
      onOpen={() => {
        setDirection('in');
        setAmount('');
        setReason('');
        setProblem(null);
      }}
      submit={() => {
        const value = amount.trim().replace(',', '.');
        if (!/^\d{1,8}(\.\d{1,2})?$/.test(value) || Number(value) <= 0) {
          setProblem(t('fiscal.cash.amountInvalid'));
          return null;
        }
        if (!reason.trim()) {
          setProblem(t('pos.checkout.reasonRequired'));
          return null;
        }
        return moveCash(store, action, {
          locationId,
          direction,
          amount: Number(value).toFixed(2),
          reason: reason.trim(),
        });
      }}
      onDone={() => undefined}
    >
      <Field id={`${id}-direction`} label={t('fiscal.cash.direction')} problem={null}>
        <Select
          id={`${id}-direction`}
          value={direction}
          onChange={(e) => setDirection(e.target.value as PosCashDirection)}
          data-testid="till-cash-direction"
        >
          <option value="in">{t('fiscal.cash.in')}</option>
          <option value="out">{t('fiscal.cash.out')}</option>
        </Select>
      </Field>
      <Field id={`${id}-amount`} label={t('fiscal.cash.amount')} problem={null}>
        <Input
          id={`${id}-amount`}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          data-testid="till-cash-amount"
        />
      </Field>
      <Field id={`${id}-reason`} label={t('fiscal.cash.reason')} problem={problem}>
        <Input
          id={`${id}-reason`}
          value={reason}
          maxLength={FISCAL_REASON_MAX_LENGTH}
          onChange={(e) => setReason(e.target.value)}
          data-testid="till-cash-reason"
        />
      </Field>
    </FormDialog>
  );
}

/** Sell a multi-purpose voucher (ADR 0095): its receipt prints at once, with the code. */
export function SellVoucherDialog({ locationId }: { locationId: string }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const { print, root } = useReceiptPrinter(locationId);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'card'>('cash');
  const [training, setTraining] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sold = useRef<Receipt | null>(null);
  return (
    <>
      <FormDialog
        trigger={t('fiscal.voucher.sell')}
        triggerVariant="outline"
        testId="till-voucher-sell"
        title={t('fiscal.voucher.sellTitle')}
        submitLabel={t('fiscal.voucher.sell')}
        onOpen={() => {
          setAmount('');
          setMethod('cash');
          setTraining(false);
          setProblem(null);
          sold.current = null;
        }}
        submit={() => {
          const value = amount.trim().replace(',', '.');
          if (
            !/^\d{1,8}(\.\d{1,2})?$/.test(value) ||
            Number(value) <= 0 ||
            Number(value) > 10_000
          ) {
            setProblem(t('fiscal.voucher.amountInvalid'));
            return null;
          }
          const total = Number(value).toFixed(2);
          return sellVoucher(store, action, {
            locationId,
            amount: total,
            payments: [{ method, amount: total }],
            ...(training ? { training: true } : {}),
          }).then((r) => {
            if (r.ok && r.data) sold.current = r.data;
            return r;
          });
        }}
        onDone={() => sold.current && print(sold.current)}
      >
        <p className="text-sm text-muted-foreground">{t('fiscal.voucher.sellDescription')}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field id={`${id}-amount`} label={t('fiscal.voucher.amount')} problem={problem}>
            <Input
              id={`${id}-amount`}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              data-testid="till-voucher-amount"
            />
          </Field>
          <Field id={`${id}-method`} label={t('fiscal.voucher.method')} problem={null}>
            <Select
              id={`${id}-method`}
              value={method}
              onChange={(e) => setMethod(e.target.value as 'cash' | 'card')}
              data-testid="till-voucher-method"
            >
              <option value="cash">{t('fiscal.receipt.method.cash')}</option>
              <option value="card">{t('fiscal.receipt.method.card')}</option>
            </Select>
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={training}
            onChange={(e) => setTraining(e.target.checked)}
            data-testid="till-voucher-training"
          />
          {t('fiscal.pay.training')}
        </label>
      </FormDialog>
      {root}
    </>
  );
}
