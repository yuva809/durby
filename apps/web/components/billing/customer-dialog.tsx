'use client';

import {
  type BillingCustomer,
  BILLING_NOTE_MAX_LENGTH,
  BILLING_PAYMENT_DAYS_DEFAULT,
  BUSINESS_TEXT_MAX_LENGTH,
  COUNTRY_CODES,
  createBillingCustomerRequestSchema,
  EINVOICE_FORMATS,
} from '@durby/shared';
import { useId, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { createBillingCustomer, updateBillingCustomer } from '../../lib/billing/api';
import { useActionKey } from '../../lib/use-action-key';
import { CountrySelect } from '../country-select';
import { Field, FormDialog } from '../form-dialog';
import { Input } from '../ui/input';
import { Select } from '../ui/select';

const REQUIRED = ['name', 'street', 'postalCode', 'city'] as const;
const OPTIONAL = ['contact', 'vatId', 'email', 'phone', 'buyerReference', 'note'] as const;
const FIELDS = [
  'name',
  'contact',
  'street',
  'postalCode',
  'city',
  'country',
  'vatId',
  'email',
  'phone',
  'buyerReference',
  'paymentDays',
  'einvoiceFormat',
  'note',
] as const;
type Key = (typeof FIELDS)[number];
type Form = Record<Key, string>;

const formOf = (customer: BillingCustomer | undefined): Form => {
  const form = {
    country: customer?.country ?? 'DE',
    paymentDays: String(customer?.paymentDays ?? BILLING_PAYMENT_DAYS_DEFAULT),
    einvoiceFormat: customer?.einvoiceFormat ?? 'zugferd',
  } as Form;
  for (const key of [...REQUIRED, ...OPTIONAL]) form[key] = customer?.[key] ?? '';
  return form;
};

/** Checked by the api's own rules; empty optional text is "none". */
function parse(form: Form) {
  const body: Record<string, unknown> = {
    country: form.country,
    einvoiceFormat: form.einvoiceFormat,
    // '' would become 0.
    paymentDays: form.paymentDays.trim() === '' ? NaN : Number(form.paymentDays),
  };
  for (const key of REQUIRED) body[key] = form[key];
  for (const key of OPTIONAL) body[key] = form[key].trim() || null;
  return createBillingCustomerRequestSchema.safeParse(body);
}

/** Add (no `customer`) or edit a customer (docs/modules/billing.md → Web). */
export function CustomerDialog({
  customer,
  onSaved,
}: {
  customer?: BillingCustomer;
  onSaved: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [form, setForm] = useState(() => formOf(customer));
  const [checked, setChecked] = useState(false);
  const parsed = parse(form);
  const wrong = new Set(
    checked && !parsed.success ? parsed.error.issues.map((issue) => String(issue.path[0])) : [],
  );
  const set = (key: Key, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const problem = (key: Key) => {
    if (!wrong.has(key)) return null;
    if (key === 'vatId') return t('platform.businessPage.vatIdInvalid');
    if (key === 'email') return t('platform.businessPage.emailInvalid');
    if (key === 'paymentDays') return t('billing.customers.paymentDaysInvalid');
    return t('billing.customers.required');
  };

  return (
    <FormDialog
      trigger={t(customer ? 'billing.customers.edit' : 'billing.customers.create')}
      triggerVariant={customer ? 'outline' : 'default'}
      testId={customer ? 'customer-edit' : 'customer-create'}
      title={t(customer ? 'billing.customers.editTitle' : 'billing.customers.create')}
      wide
      onOpen={() => {
        setForm(formOf(customer));
        setChecked(false);
      }}
      submit={() => {
        setChecked(true);
        if (!parsed.success) return null;
        return customer
          ? updateBillingCustomer(store, action, customer.id, parsed.data)
          : createBillingCustomer(store, action, parsed.data);
      }}
      onDone={onSaved}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map((key) => (
          <Field
            key={key}
            id={`${id}-${key}`}
            label={t(`billing.customers.${key}`)}
            problem={problem(key)}
          >
            {key === 'country' ? (
              <CountrySelect
                id={`${id}-country`}
                value={form.country}
                codes={COUNTRY_CODES}
                onChange={(code) => set('country', code)}
              />
            ) : key === 'einvoiceFormat' ? (
              <Select
                id={`${id}-einvoiceFormat`}
                value={form.einvoiceFormat}
                onChange={(e) => set('einvoiceFormat', e.target.value)}
                data-testid="customer-einvoiceFormat"
              >
                {EINVOICE_FORMATS.map((format) => (
                  <option key={format} value={format}>
                    {t(`billing.customers.einvoiceFormats.${format}`)}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                id={`${id}-${key}`}
                data-testid={`customer-${key}`}
                type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'}
                inputMode={key === 'paymentDays' ? 'numeric' : undefined}
                value={form[key]}
                maxLength={key === 'note' ? BILLING_NOTE_MAX_LENGTH : BUSINESS_TEXT_MAX_LENGTH}
                aria-invalid={wrong.has(key) || undefined}
                onChange={(e) => set(key, e.target.value)}
              />
            )}
          </Field>
        ))}
      </div>
    </FormDialog>
  );
}
