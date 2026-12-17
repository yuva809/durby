'use client';

import {
  type BusinessProfile,
  BUSINESS_TEXT_MAX_LENGTH,
  COUNTRY_CODES,
  EMPTY_BUSINESS_PROFILE,
  missingBusinessDetails,
  type UpdateBusinessProfileRequest,
  updateBusinessProfileRequestSchema,
} from '@durby/shared';
import { type FormEvent, useId, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { loadBusinessProfile, saveBusinessProfile } from '../../lib/settings/business-api';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { CountrySelect } from '../country-select';
import { Field } from '../form-dialog';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Loaded, NoAccess } from '../users/common';
import { InvoiceLayout } from './invoice-layout';

type TextKey = Exclude<keyof BusinessProfile, 'country' | 'smallBusiness'>;
type Form = Record<TextKey | 'country', string> & { smallBusiness: boolean };

const TEXT_KEYS = (Object.keys(EMPTY_BUSINESS_PROFILE) as (keyof BusinessProfile)[]).filter(
  (key): key is TextKey => key !== 'country' && key !== 'smallBusiness',
);

const GROUPS = {
  company: ['legalName', 'street', 'postalCode', 'city', 'country', 'register', 'directors'],
  tax: ['vatId', 'taxNumber'],
  contact: ['email', 'phone'],
  bank: ['bankHolder', 'iban', 'bic'],
} as const satisfies Record<string, readonly (keyof BusinessProfile)[]>;

/** Fields that can hold a typing mistake. */
const CHECKED = ['vatId', 'iban', 'bic', 'email'] as const;

const formOf = (profile: BusinessProfile): Form => {
  const form = { country: profile.country, smallBusiness: profile.smallBusiness } as Form;
  for (const key of TEXT_KEYS) form[key] = profile[key] ?? '';
  return form;
};

/** What the form says now; empty text is "none". */
function bodyOf(form: Form): Record<string, unknown> {
  const body: Record<string, unknown> = {
    country: form.country,
    smallBusiness: form.smallBusiness,
  };
  for (const key of TEXT_KEYS) body[key] = form[key].trim() || null;
  return body;
}

/** /settings/business (docs/modules/billing.md → Business details, ADR 0101): what invoices say about the seller. */
export function BusinessPage() {
  const t = useT();
  const { store, session } = useAuth();
  const canRead = session?.activePermissions.includes('platform.businessProfile.read') ?? false;
  const [profile, reload] = useResource(
    canRead ? (session?.activeOrganizationId ?? null) : null,
    () => loadBusinessProfile(store),
  );
  if (!session) return null;
  if (!canRead) return <NoAccess title="platform.businessPage.title" />;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('platform.businessPage.title')}</h1>
        <p className="max-w-2xl text-muted-foreground">{t('platform.businessPage.intro')}</p>
      </div>
      <Loaded resource={profile} reload={reload}>
        {(loaded) => (
          <BusinessForm
            key={session.activeOrganizationId}
            loaded={loaded}
            canEdit={session.activePermissions.includes('platform.businessProfile.edit')}
          />
        )}
      </Loaded>
      <InvoiceLayout />
    </div>
  );
}

function BusinessForm({ loaded, canEdit }: { loaded: BusinessProfile; canEdit: boolean }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [stored, setStored] = useState(loaded);
  const [form, setForm] = useState(() => formOf(loaded));
  const [wrong, setWrong] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const missing = missingBusinessDetails(stored);

  const change = (next: Partial<Form>) => {
    setForm((f) => ({ ...f, ...next }));
    setSaved(false);
  };

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    setError(null);
    const parsed = updateBusinessProfileRequestSchema.safeParse(bodyOf(form));
    if (!parsed.success) {
      setWrong(new Set(parsed.error.issues.map((issue) => String(issue.path[0]))));
      return;
    }
    setWrong(new Set());
    // Only what changed, so two people editing different fields don't undo each other.
    const body = Object.fromEntries(
      Object.entries(parsed.data).filter(([key, value]) => value !== stored[key as TextKey]),
    ) as UpdateBusinessProfileRequest;
    if (Object.keys(body).length === 0) {
      setSaved(true);
      return;
    }
    setBusy(true);
    const result = await saveBusinessProfile(store, action, body);
    setBusy(false);
    if (!result.ok) {
      setError(t(errorLabel(result.code)));
    } else if (result.data) {
      setStored(result.data);
      setForm(formOf(result.data));
      setSaved(true);
    }
  }

  const problem = (key: keyof BusinessProfile) => {
    const checked = CHECKED.find((c) => c === key);
    return checked && wrong.has(checked) ? t(`platform.businessPage.${checked}Invalid`) : null;
  };

  const field = (key: keyof BusinessProfile) => {
    if (key === 'smallBusiness') return null;
    const name = `${id}-${key}`;
    return (
      <Field key={key} id={name} label={t(`platform.businessPage.${key}`)} problem={problem(key)}>
        {key === 'country' ? (
          <CountrySelect
            id={name}
            value={form.country}
            codes={COUNTRY_CODES}
            onChange={(country) => change({ country })}
          />
        ) : (
          <Input
            id={name}
            data-testid={`business-${key}`}
            type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'}
            value={form[key]}
            maxLength={BUSINESS_TEXT_MAX_LENGTH}
            aria-invalid={wrong.has(key) || undefined}
            onChange={(e) => change({ [key]: e.target.value })}
          />
        )}
      </Field>
    );
  };

  return (
    <form className="flex max-w-3xl flex-col gap-6" onSubmit={(e) => void onSubmit(e)} noValidate>
      <p
        className="rounded-md border border-border bg-muted px-4 py-3 text-sm"
        data-testid="business-missing"
      >
        {missing.length === 0
          ? t('platform.businessPage.complete')
          : t('platform.businessPage.missing', {
              fields: missing.map((key) => t(`platform.businessPage.${key}`)).join(', '),
            })}
      </p>
      <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-6">
        {(Object.keys(GROUPS) as (keyof typeof GROUPS)[]).map((group) => (
          <Card key={group} className="flex flex-col gap-4 p-6">
            <h2 className="text-lg font-medium">{t(`platform.businessPage.${group}`)}</h2>
            <div className="grid gap-4 sm:grid-cols-2">{GROUPS[group].map(field)}</div>
            {group === 'tax' && (
              <div className="flex min-h-11 items-center gap-3">
                <Checkbox
                  id={`${id}-small`}
                  data-testid="business-smallBusiness"
                  checked={form.smallBusiness}
                  onCheckedChange={(next) => change({ smallBusiness: next === true })}
                />
                <Label htmlFor={`${id}-small`} className="font-normal">
                  {t('platform.businessPage.smallBusiness')}
                </Label>
              </div>
            )}
          </Card>
        ))}
      </fieldset>
      <Notice text={error} tone="error" />
      <Notice text={saved ? t('platform.businessPage.saved') : null} tone="info" />
      {canEdit ? (
        <div>
          <Button type="submit" disabled={busy} data-testid="business-save">
            {t('platform.common.save')}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('platform.businessPage.readOnly')}</p>
      )}
    </form>
  );
}
