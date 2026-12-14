'use client';

import {
  type Invoice,
  INVOICE_NOTE_MAX_LENGTH,
  INVOICE_TEXT_MAX_LENGTH,
  recordPaymentRequestSchema,
  sendInvoiceRequestSchema,
} from '@durby/shared';
import Link from 'next/link';
import { useId, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import {
  creditInvoice,
  downloadInvoice,
  recordPayment,
  reversePayment,
  sendInvoice,
} from '../../lib/billing/invoices-api';
import { rate } from '../../lib/pos/format';
import { useActionKey } from '../../lib/use-action-key';
import { Field, FormDialog } from '../form-dialog';
import { useMoney } from '../pos/money';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input } from '../ui/input';
import { InvoiceTotals } from './invoice-totals';
import { formatDay, PaymentBadge } from './invoices-page';

/** An issued invoice or credit note, or somebody else's draft (docs/modules/billing.md → Web). */
export function InvoiceView({
  invoice,
  canSend,
  canCredit,
  canPay,
  onChanged,
}: {
  invoice: Invoice;
  canSend: boolean;
  canCredit: boolean;
  canPay: boolean;
  onChanged: () => void;
}) {
  const t = useT();
  const money = useMoney();
  const { store } = useAuth();
  const [failed, setFailed] = useState(false);
  const credit = invoice.kind === 'credit_note';
  const sign = credit ? '-' : '';
  const issued = invoice.number !== null;
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const facts: [string, string][] = [
    [t('billing.invoices.customer'), invoice.customer.name],
    [t('billing.invoices.date'), formatDay(invoice.issueDate)],
    [
      t('billing.pdf.service'),
      [invoice.serviceFrom, invoice.serviceTo]
        .filter((day) => day !== null)
        .map(formatDay)
        .join(' – '),
    ],
    [t('billing.invoices.due'), formatDay(invoice.dueDate)],
    [t('billing.invoices.paid'), invoice.paymentState ? money(invoice.paidGross) : ''],
    [t('billing.invoices.owed'), invoice.paymentState ? money(invoice.owed) : ''],
    [t('billing.invoices.reason'), credit ? (invoice.note ?? '') : ''],
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold" data-testid="invoice-title">
            {t(credit ? 'billing.invoices.creditNote' : 'billing.invoices.invoice')}{' '}
            {invoice.number}
          </h1>
          {!credit && (
            <span>
              <Badge data-testid="invoice-state">
                {t(`billing.invoices.states.${invoice.state}`)}
              </Badge>{' '}
              {invoice.paymentState && <PaymentBadge state={invoice.paymentState} />}
            </span>
          )}
        </div>
        {issued && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() =>
                void downloadInvoice(store, invoice.id, invoice.number!).then((ok) =>
                  setFailed(!ok),
                )
              }
              data-testid="invoice-pdf"
            >
              {t('billing.invoices.pdf')}
            </Button>
            {invoice.xml && (
              <Button
                variant="outline"
                onClick={() =>
                  void downloadInvoice(store, invoice.id, invoice.number!, 'xml').then((ok) =>
                    setFailed(!ok),
                  )
                }
                data-testid="invoice-xml"
              >
                {t('billing.invoices.xml')}
              </Button>
            )}
            {canPay && invoice.paymentState !== null && invoice.paymentState !== 'paid' && (
              <PaymentDialog invoice={invoice} onDone={onChanged} />
            )}
            {canSend && <SendDialog invoice={invoice} onDone={onChanged} />}
            {canCredit && !credit && invoice.state === 'issued' && (
              <CreditDialog invoice={invoice} onDone={onChanged} />
            )}
          </div>
        )}
      </div>
      <Notice text={failed ? t('billing.invoices.pdfFailed') : null} tone="error" />

      <Card className="p-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
          {facts
            .filter(([, value]) => value !== '')
            .map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words">{value}</dd>
              </div>
            ))}
          {invoice.corrects && (
            <>
              <dt className="text-muted-foreground">{t('billing.invoices.corrects')}</dt>
              <dd>
                <Link href={`/billing/invoices/${invoice.corrects.id}`}>
                  {invoice.corrects.number}
                </Link>
              </dd>
            </>
          )}
        </dl>
      </Card>

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground uppercase">
                <th className="px-4 py-2 font-medium">{t('billing.invoices.description')}</th>
                <th className="px-4 py-2 text-right font-medium">
                  {t('billing.invoices.quantity')}
                </th>
                <th className="px-4 py-2 text-right font-medium">
                  {t('billing.invoices.unitPrice')}
                </th>
                {!invoice.smallBusiness && (
                  <th className="px-4 py-2 text-right font-medium">
                    {t('billing.invoices.taxRate')}
                  </th>
                )}
                <th className="px-4 py-2 text-right font-medium">{t('billing.invoices.net')}</th>
              </tr>
            </thead>
            <tbody>
              {invoice.lines.map((line) => (
                <tr key={line.id} className="border-b tabular-nums last:border-0">
                  <td className="px-4 py-2">{line.description}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {`${line.quantity} ${t(`billing.units.${line.unit}`)}`}
                  </td>
                  <td className="px-4 py-2 text-right">{money(line.unitPrice)}</td>
                  {!invoice.smallBusiness && (
                    <td className="px-4 py-2 text-right">{`${rate(line.taxRate)} %`}</td>
                  )}
                  <td className="px-4 py-2 text-right">{money(`${sign}${line.net}`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-4 text-sm">
          {!credit && invoice.note && <p className="whitespace-pre-line">{invoice.note}</p>}
          {invoice.creditNotes.length > 0 && (
            <section className="flex flex-col gap-1">
              <h2 className="font-medium">{t('billing.invoices.creditNotes')}</h2>
              {invoice.creditNotes.map((note) => (
                <Link
                  key={note.id}
                  href={`/billing/invoices/${note.id}`}
                  className="inline-flex min-h-11 items-center"
                  data-testid="credit-note"
                >
                  {`${note.number} · ${formatDay(note.issueDate)} · ${money(`-${note.gross}`)}`}
                </Link>
              ))}
            </section>
          )}
          {invoice.payments.length > 0 && (
            <section className="flex flex-col gap-1">
              <h2 className="font-medium">{t('billing.invoices.payments')}</h2>
              {invoice.payments.map((payment) => (
                <div
                  key={payment.id}
                  className="flex flex-wrap items-center gap-2"
                  data-testid="invoice-payment"
                >
                  <span className={payment.reversedAt ? 'line-through' : undefined}>
                    {t('billing.invoices.paymentLine', {
                      amount: money(payment.amount),
                      date: formatDay(payment.paidOn),
                    })}
                    {payment.note && ` · ${payment.note}`}
                  </span>
                  {payment.reversedAt ? (
                    <span className="text-muted-foreground">
                      {t('billing.invoices.reversed', { reason: payment.reversalReason ?? '' })}
                    </span>
                  ) : (
                    canPay && (
                      <ReverseDialog
                        invoiceId={invoice.id}
                        paymentId={payment.id}
                        onDone={onChanged}
                      />
                    )
                  )}
                </div>
              ))}
            </section>
          )}
          {invoice.sends.length > 0 && (
            <section className="flex flex-col gap-1">
              <h2 className="font-medium">{t('billing.invoices.sends')}</h2>
              {invoice.sends.map((send) => (
                <p key={send.requestedAt} data-testid="invoice-sent">
                  {send.sentAt
                    ? t('billing.invoices.sentAt', {
                        email: send.email,
                        time: time.format(new Date(send.sentAt)),
                      })
                    : t('billing.invoices.sending', { email: send.email })}
                </p>
              ))}
            </section>
          )}
        </div>
        <InvoiceTotals sums={invoice} smallBusiness={invoice.smallBusiness} sign={sign} />
      </div>
    </div>
  );
}

/** Today on the viewer's calendar, as YYYY-MM-DD. */
function localToday(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function PaymentDialog({ invoice, onDone }: { invoice: Invoice; onDone: () => void }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [amount, setAmount] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState(false);
  const value = amount.trim().replace(',', '.');
  const parsed = recordPaymentRequestSchema.safeParse({
    amount: value,
    paidOn,
    note: note.trim() || null,
  });
  const amountBad =
    !/^\d{1,7}(\.\d{1,2})?$/.test(value) ||
    Number(value) <= 0 ||
    Number(value) > Number(invoice.owed);
  return (
    <FormDialog
      trigger={t('billing.invoices.recordPayment')}
      triggerVariant="outline"
      testId="invoice-pay"
      title={t('billing.invoices.recordPayment')}
      submitLabel={t('billing.invoices.recordPaymentAction')}
      onOpen={() => {
        setAmount(invoice.owed);
        setPaidOn(localToday());
        setNote('');
        setChecked(false);
      }}
      submit={() => {
        setChecked(true);
        if (amountBad || !parsed.success) return null;
        return recordPayment(store, action, invoice.id, parsed.data);
      }}
      onDone={onDone}
    >
      <Field
        id={`${id}-amount`}
        label={t('billing.invoices.paymentAmount')}
        problem={checked && amountBad ? t('billing.invoices.amountInvalid') : null}
      >
        <Input
          id={`${id}-amount`}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          data-testid="payment-amount"
        />
      </Field>
      <Field
        id={`${id}-date`}
        label={t('billing.invoices.paymentDate')}
        problem={checked && paidOn === '' ? t('billing.invoices.dateInvalid') : null}
      >
        <Input
          id={`${id}-date`}
          type="date"
          value={paidOn}
          onChange={(e) => setPaidOn(e.target.value)}
          data-testid="payment-date"
        />
      </Field>
      <Field id={`${id}-note`} label={t('billing.invoices.paymentNote')} problem={null}>
        <Input
          id={`${id}-note`}
          value={note}
          maxLength={INVOICE_TEXT_MAX_LENGTH}
          onChange={(e) => setNote(e.target.value)}
          data-testid="payment-note"
        />
      </Field>
    </FormDialog>
  );
}

function ReverseDialog({
  invoiceId,
  paymentId,
  onDone,
}: {
  invoiceId: string;
  paymentId: string;
  onDone: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  return (
    <FormDialog
      trigger={t('billing.invoices.reversePayment')}
      triggerVariant="ghost"
      testId="payment-reverse"
      title={t('billing.invoices.reverseTitle')}
      submitLabel={t('billing.invoices.reversePayment')}
      onOpen={() => {
        setReason('');
        setChecked(false);
      }}
      submit={() => {
        setChecked(true);
        if (reason.trim() === '') return null;
        return reversePayment(store, action, invoiceId, paymentId, reason.trim());
      }}
      onDone={onDone}
    >
      <p className="text-sm text-muted-foreground">{t('billing.invoices.reverseDescription')}</p>
      <Field
        id={id}
        label={t('billing.invoices.reverseReason')}
        problem={checked && reason.trim() === '' ? t('billing.invoices.required') : null}
      >
        <Input
          id={id}
          value={reason}
          maxLength={INVOICE_TEXT_MAX_LENGTH}
          onChange={(e) => setReason(e.target.value)}
          data-testid="reverse-reason"
        />
      </Field>
    </FormDialog>
  );
}

function SendDialog({ invoice, onDone }: { invoice: Invoice; onDone: () => void }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [email, setEmail] = useState('');
  const [wrong, setWrong] = useState(false);
  return (
    <FormDialog
      trigger={t('billing.invoices.send')}
      triggerVariant="default"
      testId="invoice-send"
      title={t('billing.invoices.send')}
      submitLabel={t('billing.invoices.sendAction')}
      onOpen={() => {
        setEmail(invoice.customer.email ?? '');
        setWrong(false);
      }}
      submit={() => {
        const parsed = sendInvoiceRequestSchema.safeParse({ email: email.trim() });
        setWrong(!parsed.success);
        return parsed.success ? sendInvoice(store, action, invoice.id, parsed.data.email) : null;
      }}
      onDone={onDone}
    >
      <Field
        id={id}
        label={t('billing.invoices.sendTo')}
        problem={wrong ? t('billing.invoices.emailInvalid') : null}
      >
        <Input
          id={id}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          data-testid="send-email"
        />
      </Field>
    </FormDialog>
  );
}

/** Three decimals are exact here: quantities have no more. */
const left = (line: Invoice['lines'][number]) =>
  Math.round((Number(line.quantity) - Number(line.creditedQuantity)) * 1000) / 1000;

function CreditDialog({ invoice, onDone }: { invoice: Invoice; onDone: () => void }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const open = invoice.lines.filter((line) => left(line) > 0);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);

  const value = (lineId: string) => (quantities[lineId] ?? '').trim().replace(',', '.') || '0';
  const bad = (line: Invoice['lines'][number]) =>
    !/^\d{1,5}(\.\d{1,3})?$/.test(value(line.id)) || Number(value(line.id)) > left(line);
  const taken = open.filter((line) => Number(value(line.id)) > 0);

  return (
    <FormDialog
      trigger={t('billing.invoices.credit')}
      triggerVariant="outline"
      testId="invoice-credit"
      title={t('billing.invoices.credit')}
      submitLabel={t('billing.invoices.creditIssue')}
      wide
      onOpen={() => {
        setQuantities(Object.fromEntries(open.map((line) => [line.id, String(left(line))])));
        setReason('');
        setChecked(false);
      }}
      submit={() => {
        setChecked(true);
        if (open.some(bad) || taken.length === 0 || reason.trim() === '') return null;
        return creditInvoice(store, action, invoice.id, {
          reason: reason.trim(),
          lines: taken.map((line) => ({ lineId: line.id, quantity: value(line.id) })),
        });
      }}
      onDone={onDone}
    >
      <p className="text-sm text-muted-foreground">{t('billing.invoices.creditIntro')}</p>
      {open.map((line) => (
        <Field
          key={line.id}
          id={`${id}-${line.id}`}
          label={t('billing.invoices.creditQuantity', {
            description: line.description,
            quantity: String(left(line)),
          })}
          problem={checked && bad(line) ? t('billing.invoices.quantityInvalid') : null}
        >
          <Input
            id={`${id}-${line.id}`}
            inputMode="decimal"
            value={quantities[line.id] ?? ''}
            onChange={(e) => setQuantities((q) => ({ ...q, [line.id]: e.target.value }))}
            data-testid="credit-quantity"
          />
        </Field>
      ))}
      <Notice
        text={checked && taken.length === 0 ? t('billing.invoices.nothing') : null}
        tone="error"
      />
      <Field
        id={`${id}-reason`}
        label={t('billing.invoices.creditReason')}
        problem={checked && reason.trim() === '' ? t('billing.invoices.required') : null}
      >
        <Input
          id={`${id}-reason`}
          value={reason}
          maxLength={INVOICE_NOTE_MAX_LENGTH}
          onChange={(e) => setReason(e.target.value)}
          data-testid="credit-reason"
        />
      </Field>
    </FormDialog>
  );
}
