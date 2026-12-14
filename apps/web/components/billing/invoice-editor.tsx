'use client';

import {
  type BillingCustomer,
  type BusinessProfile,
  type Invoice,
  INVOICE_LANGUAGES,
  INVOICE_MAX_LINES,
  INVOICE_NOTE_MAX_LENGTH,
  INVOICE_TAX_RATES,
  INVOICE_TEXT_MAX_LENGTH,
  INVOICE_UNITS,
  type InvoiceLineInput,
  invoiceLineInputSchema,
  missingBusinessDetails,
  missingEinvoiceDetails,
  saveInvoiceRequestSchema,
  sumInvoice,
} from '@durby/shared';
import { Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { deleteInvoice, issueInvoice, saveInvoice } from '../../lib/billing/invoices-api';
import { useActionKey } from '../../lib/use-action-key';
import { Field } from '../form-dialog';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { ConfirmAction } from '../users/common';
import { InvoiceTotals } from './invoice-totals';

interface LineForm extends InvoiceLineInput {
  /** Keeps React's rows apart. */
  key: string;
}

interface Form {
  customerId: string;
  language: Invoice['language'];
  serviceFrom: string;
  serviceTo: string;
  note: string;
  lines: LineForm[];
}

const emptyLine = (): LineForm => ({
  key: crypto.randomUUID(),
  description: '',
  quantity: '1',
  unit: 'piece',
  unitPrice: '',
  taxRate: '19.00',
});

const formOf = (invoice: Invoice | null): Form => ({
  customerId: invoice?.customer.id ?? '',
  language: invoice?.language ?? 'de',
  serviceFrom: invoice?.serviceFrom ?? '',
  serviceTo: invoice?.serviceTo ?? '',
  note: invoice?.note ?? '',
  lines: invoice
    ? invoice.lines.map(({ id, description, quantity, unit, unitPrice, taxRate }) => ({
        key: id,
        description,
        quantity,
        unit,
        unitPrice,
        taxRate: taxRate as InvoiceLineInput['taxRate'],
      }))
    : [emptyLine()],
});

const number = (value: string) => value.trim().replace(',', '.');

const lineOf = ({ description, quantity, unit, unitPrice, taxRate }: LineForm) => ({
  description,
  quantity: number(quantity),
  unit,
  unitPrice: number(unitPrice),
  taxRate,
});

/** Checked by the api's own rules. */
const parse = (form: Form) =>
  saveInvoiceRequestSchema.safeParse({
    customerId: form.customerId,
    language: form.language,
    serviceFrom: form.serviceFrom || null,
    serviceTo: form.serviceTo || null,
    note: form.note.trim() || null,
    lines: form.lines.map(lineOf),
  });

/** Write or change a draft (docs/modules/billing.md → Web, ADR 0102), with totals while typing. */
export function InvoiceEditor({
  invoice,
  customers,
  profile,
  canEdit,
  einvoice,
  onSaved,
  onDeleted,
}: {
  /** null: a new one. */
  invoice: Invoice | null;
  customers: BillingCustomer[];
  /** null: not loaded, or not for this viewer. */
  profile: BusinessProfile | null;
  canEdit: boolean;
  /** Issuing makes an e-invoice (`billing.einvoice`). */
  einvoice: boolean;
  onSaved: (invoice: Invoice) => void;
  onDeleted: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const saveKey = useActionKey();
  const issueKey = useActionKey();
  const deleteKey = useActionKey();
  const id = useId();
  const [form, setForm] = useState(() => formOf(invoice));
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const smallBusiness = profile?.smallBusiness ?? invoice?.smallBusiness ?? false;
  const parsed = parse(form);
  const wrong = new Set(
    checked && !parsed.success ? parsed.error.issues.map((issue) => issue.path.join('.')) : [],
  );
  const problem = (path: string) => (wrong.has(path) ? t('billing.invoices.required') : null);

  const set = (patch: Partial<Form>) => {
    setNotice(null);
    setForm((f) => ({ ...f, ...patch }));
  };
  const setLine = (key: string, patch: Partial<LineForm>) =>
    set({ lines: form.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)) });

  const sums = sumInvoice(
    form.lines
      .map((line) => invoiceLineInputSchema.safeParse({ ...lineOf(line), description: 'x' }))
      .flatMap((line) => (line.success ? [line.data] : []))
      .map((line) => (smallBusiness ? { ...line, taxRate: '0.00' } : line)),
  );

  // The customer of an older draft may be archived by now; it stays selectable.
  const options = [...customers];
  if (invoice && !customers.some((c) => c.id === invoice.customer.id))
    options.unshift({ ...invoice.customer } as BillingCustomer);

  async function save() {
    setChecked(true);
    if (!parsed.success) {
      setNotice({ text: t('billing.invoices.problem'), tone: 'error' });
      return;
    }
    setBusy(true);
    const result = await saveInvoice(store, saveKey, invoice?.id ?? null, parsed.data);
    setBusy(false);
    if (result.ok) {
      setNotice({ text: t('billing.invoices.saved'), tone: 'info' });
      onSaved(result.data!);
    } else setNotice({ text: t(errorLabel(result.code)), tone: 'error' });
  }

  /** Saves what is on the screen, then issues it. */
  async function issue(draft: Invoice) {
    if (!parsed.success) return { ok: false, code: 'unknown' } as const;
    const saved = await saveInvoice(store, saveKey, draft.id, parsed.data);
    return saved.ok ? issueInvoice(store, issueKey, draft.id) : saved;
  }

  const profileMissing = profile !== null && missingBusinessDetails(profile).length > 0;
  // What the e-invoice still needs, by name; the api checks the same on issuing (ADR 0103).
  const customer = options.find((c) => c.id === form.customerId);
  const einvoiceMissing =
    einvoice && profile !== null && customer?.einvoiceFormat !== undefined
      ? missingEinvoiceDetails({
          format: customer.einvoiceFormat,
          smallBusiness,
          seller: profile,
          customer,
          taxRates: form.lines.map((line) => line.taxRate),
          note: form.note,
        })
      : [];
  const blocker = !parsed.success
    ? 'billing.invoices.problem'
    : profileMissing
      ? 'billing.customers.profileMissing'
      : !form.serviceFrom
        ? 'billing.invoices.needsDate'
        : form.lines.length === 0
          ? 'billing.invoices.needsLines'
          : einvoiceMissing.length > 0
            ? 'billing.invoices.einvoiceMissing'
            : null;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">
        {t(invoice ? 'billing.invoices.draft' : 'billing.invoices.create')}
      </h1>
      <p className="text-sm text-muted-foreground">{t('billing.invoices.tillWarning')}</p>
      <Card className="grid gap-4 p-4 sm:grid-cols-2">
        <Field
          id={`${id}-customer`}
          label={t('billing.invoices.customer')}
          problem={problem('customerId')}
        >
          <Select
            id={`${id}-customer`}
            value={form.customerId}
            onChange={(e) => set({ customerId: e.target.value })}
            data-testid="invoice-customer"
          >
            <option value="">{t('billing.invoices.chooseCustomer')}</option>
            {options.map((customer) => (
              <option key={customer.id} value={customer.id}>
                {customer.name}
              </option>
            ))}
          </Select>
          {options.length === 0 && (
            <Link href="/billing/customers" className="text-sm underline">
              {t('billing.invoices.noCustomers')}
            </Link>
          )}
        </Field>
        <Field id={`${id}-language`} label={t('billing.invoices.language')} problem={null}>
          <Select
            id={`${id}-language`}
            value={form.language}
            onChange={(e) => set({ language: e.target.value as Form['language'] })}
          >
            {INVOICE_LANGUAGES.map((language) => (
              <option key={language} value={language}>
                {t(`billing.invoices.languages.${language}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id={`${id}-from`}
          label={t('billing.invoices.serviceFrom')}
          problem={problem('serviceFrom')}
        >
          <Input
            id={`${id}-from`}
            type="date"
            value={form.serviceFrom}
            onChange={(e) => set({ serviceFrom: e.target.value })}
            data-testid="invoice-serviceFrom"
          />
        </Field>
        <Field
          id={`${id}-to`}
          label={t('billing.invoices.serviceTo')}
          problem={problem('serviceTo')}
        >
          <Input
            id={`${id}-to`}
            type="date"
            value={form.serviceTo}
            min={form.serviceFrom || undefined}
            onChange={(e) => set({ serviceTo: e.target.value })}
            data-testid="invoice-serviceTo"
          />
        </Field>
      </Card>

      <section className="flex flex-col gap-3" aria-label={t('billing.invoices.lines')}>
        <h2 className="text-lg font-medium">{t('billing.invoices.lines')}</h2>
        {form.lines.map((line, i) => {
          const lineId = `${id}-${line.key}`;
          const at = (field: string) => problem(`lines.${i}.${field}`);
          return (
            <Card
              key={line.key}
              role="group"
              aria-label={t('billing.invoices.line', { number: String(i + 1) })}
              data-testid="invoice-line"
              className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,3fr)_repeat(4,minmax(0,1fr))_auto] lg:items-start"
            >
              <Field
                id={`${lineId}-description`}
                label={t('billing.invoices.description')}
                problem={at('description')}
              >
                <Input
                  id={`${lineId}-description`}
                  value={line.description}
                  maxLength={INVOICE_TEXT_MAX_LENGTH}
                  onChange={(e) => setLine(line.key, { description: e.target.value })}
                  data-testid="line-description"
                />
              </Field>
              <Field
                id={`${lineId}-quantity`}
                label={t('billing.invoices.quantity')}
                problem={at('quantity')}
              >
                <Input
                  id={`${lineId}-quantity`}
                  inputMode="decimal"
                  value={line.quantity}
                  onChange={(e) => setLine(line.key, { quantity: e.target.value })}
                  data-testid="line-quantity"
                />
              </Field>
              <Field id={`${lineId}-unit`} label={t('billing.invoices.unit')} problem={null}>
                <Select
                  id={`${lineId}-unit`}
                  value={line.unit}
                  onChange={(e) => setLine(line.key, { unit: e.target.value as LineForm['unit'] })}
                >
                  {INVOICE_UNITS.map((unit) => (
                    <option key={unit} value={unit}>
                      {t(`billing.units.${unit}`)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                id={`${lineId}-price`}
                label={t('billing.invoices.unitPrice')}
                problem={at('unitPrice')}
              >
                <Input
                  id={`${lineId}-price`}
                  inputMode="decimal"
                  value={line.unitPrice}
                  onChange={(e) => setLine(line.key, { unitPrice: e.target.value })}
                  data-testid="line-price"
                />
              </Field>
              {!smallBusiness && (
                <Field id={`${lineId}-tax`} label={t('billing.invoices.taxRate')} problem={null}>
                  <Select
                    id={`${lineId}-tax`}
                    value={line.taxRate}
                    onChange={(e) =>
                      setLine(line.key, { taxRate: e.target.value as LineForm['taxRate'] })
                    }
                    data-testid="line-tax"
                  >
                    {INVOICE_TAX_RATES.map((rate) => (
                      <option key={rate} value={rate}>
                        {`${Number(rate)} %`}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="self-end lg:mt-5 lg:self-start"
                aria-label={t('billing.invoices.removeLine', { number: String(i + 1) })}
                onClick={() => set({ lines: form.lines.filter((l) => l.key !== line.key) })}
              >
                <Trash2 aria-hidden />
              </Button>
            </Card>
          );
        })}
        {!smallBusiness && form.lines.some((line) => line.taxRate === '0.00') && (
          <p className="text-sm text-muted-foreground">{t('billing.invoices.zeroRate')}</p>
        )}
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={form.lines.length >= INVOICE_MAX_LINES}
          onClick={() => set({ lines: [...form.lines, emptyLine()] })}
          data-testid="line-add"
        >
          {t('billing.invoices.addLine')}
        </Button>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="grid content-start gap-1.5">
          <Label htmlFor={`${id}-note`}>{t('billing.invoices.note')}</Label>
          <textarea
            id={`${id}-note`}
            className="min-h-24 rounded-md border bg-background px-3 py-2 text-sm"
            value={form.note}
            maxLength={INVOICE_NOTE_MAX_LENGTH}
            onChange={(e) => set({ note: e.target.value })}
          />
        </div>
        <InvoiceTotals sums={sums} smallBusiness={smallBusiness} />
      </div>

      <Notice text={notice?.text ?? null} tone={notice?.tone ?? 'error'} />
      {invoice && blocker && (
        <p className="text-sm text-muted-foreground" data-testid="invoice-blocker">
          {blocker === 'billing.invoices.einvoiceMissing'
            ? t(blocker, {
                items: einvoiceMissing.map((m) => t(`billing.invoices.missing.${m}`)).join(', '),
              })
            : t(blocker)}{' '}
          {blocker === 'billing.customers.profileMissing' && (
            <Link href="/settings/business" className="underline">
              {t('billing.customers.profileLink')}
            </Link>
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void save()}
          data-testid="invoice-save"
        >
          {t('billing.invoices.save')}
        </Button>
        {invoice && canEdit && (
          <>
            {blocker === null && (
              <ConfirmAction
                trigger={t('billing.invoices.issue')}
                title={t('billing.invoices.issueTitle')}
                description={t('billing.invoices.issueDescription')}
                confirm={t('billing.invoices.issue')}
                run={() => issue(invoice)}
                onDone={() => onSaved(invoice)}
                testId="invoice-issue"
                variant="default"
              />
            )}
            <ConfirmAction
              trigger={t('billing.invoices.delete')}
              title={t('billing.invoices.deleteTitle')}
              description={t('billing.invoices.deleteDescription')}
              confirm={t('billing.invoices.delete')}
              run={() => deleteInvoice(store, deleteKey, invoice.id)}
              onDone={onDeleted}
              testId="invoice-delete"
            />
          </>
        )}
      </div>
    </div>
  );
}
