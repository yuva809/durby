'use client';

import {
  INVOICE_FOOTER_LINE_MAX_LENGTH,
  INVOICE_FOOTER_MAX_LINES,
  invoiceFooterSchema,
  invoiceLogoSchema,
  type ResolvedSetting,
} from '@durby/shared';
import { ImageUp } from 'lucide-react';
import { type FormEvent, useId, useRef, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { invoiceLogoDataUrl } from '../../lib/pos/bill-logo';
import { loadSettings, putSetting } from '../../lib/settings/api';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Label } from '../ui/label';
import { Loaded } from '../users/common';

/**
 * "On your invoices" on /settings/business (docs/modules/billing.md → PDF): the logo and the closing text of invoices
 * and credit notes issued from now on. Needs billing, and platform.settings.read; saving platform.settings.manage.
 */
export function InvoiceLayout() {
  const { store, session } = useAuth();
  const shown =
    session !== null &&
    session.activeFeatures.includes('billing') &&
    session.activePermissions.includes('platform.settings.read');
  const [settings, reload] = useResource(shown ? session.activeOrganizationId : null, () =>
    loadSettings(store),
  );
  if (!shown) return null;
  return (
    <Loaded resource={settings} reload={reload}>
      {(list) => (
        <Editor
          key={session.activeOrganizationId}
          settings={list}
          canManage={session.activePermissions.includes('platform.settings.manage')}
        />
      )}
    </Loaded>
  );
}

function Editor({ settings, canManage }: { settings: ResolvedSetting[]; canManage: boolean }) {
  const t = useT();
  const id = useId();
  const { store } = useAuth();
  const logoAction = useActionKey();
  const footerAction = useActionKey();
  const fileInput = useRef<HTMLInputElement>(null);
  const value = (key: ResolvedSetting['key']) => settings.find((s) => s.key === key)?.value;
  const [logo, setLogo] = useState(
    () => invoiceLogoSchema.safeParse(value('billing.invoiceLogo')).data?.image ?? null,
  );
  const [text, setText] = useState(() =>
    (invoiceFooterSchema.safeParse(value('billing.invoiceFooter')).data?.lines ?? []).join('\n'),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const change = (next: () => void) => {
    setSaved(false);
    setError(null);
    next();
  };

  async function pick(file: File | undefined) {
    if (!file) return;
    const url = await invoiceLogoDataUrl(file);
    change(() => (url ? setLogo(url) : setError(t('pos.billSettings.logoInvalid'))));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const footer = invoiceFooterSchema.safeParse({
      lines: text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== ''),
    });
    setSaved(false);
    if (!footer.success) {
      setError(
        t('platform.businessPage.invoiceTextInvalid', {
          lines: String(INVOICE_FOOTER_MAX_LINES),
          max: String(INVOICE_FOOTER_LINE_MAX_LENGTH),
        }),
      );
      return;
    }
    setBusy(true);
    setError(null);
    const results = [
      await putSetting(store, logoAction, 'billing.invoiceLogo', { image: logo }),
      await putSetting(store, footerAction, 'billing.invoiceFooter', footer.data),
    ];
    setBusy(false);
    const failed = results.find((r) => !r.ok);
    if (failed && !failed.ok) setError(t(errorLabel(failed.code)));
    else setSaved(true);
  }

  return (
    <form onSubmit={(e) => void save(e)} noValidate data-testid="invoice-layout">
      <Card className="flex max-w-3xl flex-col gap-4 p-6">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-medium">{t('platform.businessPage.invoiceLayout')}</h2>
          <p className="text-sm text-muted-foreground">
            {t('platform.businessPage.invoiceLayoutHint')}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Label>{t('pos.billSettings.logo')}</Label>
          <div className="flex flex-wrap items-center gap-3">
            {logo && (
              // A data URL from the setting; next/image can't optimize it.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logo}
                alt=""
                className="max-h-20 max-w-52 rounded border border-border object-contain"
                data-testid="invoice-logo-preview"
              />
            )}
            {canManage && (
              <>
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  data-testid="invoice-logo-input"
                  onChange={(e) => {
                    void pick(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="gap-2"
                  onClick={() => fileInput.current?.click()}
                >
                  <ImageUp aria-hidden />
                  {t(logo ? 'pos.billSettings.logoReplace' : 'pos.billSettings.logoUpload')}
                </Button>
                {logo && (
                  <Button
                    type="button"
                    variant="ghost"
                    data-testid="invoice-logo-remove"
                    onClick={() => change(() => setLogo(null))}
                  >
                    {t('pos.billSettings.logoRemove')}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-text`}>{t('platform.businessPage.invoiceText')}</Label>
          <textarea
            className="min-h-24 rounded-md border bg-background px-3 py-2 text-sm disabled:opacity-60"
            id={`${id}-text`}
            rows={INVOICE_FOOTER_MAX_LINES}
            value={text}
            disabled={!canManage}
            aria-describedby={`${id}-hint`}
            onChange={(e) => change(() => setText(e.target.value))}
            data-testid="invoice-text"
          />
          <p id={`${id}-hint`} className="text-sm text-muted-foreground">
            {t('platform.businessPage.invoiceTextHint', {
              lines: String(INVOICE_FOOTER_MAX_LINES),
            })}
          </p>
        </div>
        <Notice text={error} tone="error" />
        <Notice text={saved ? t('platform.businessPage.saved') : null} tone="info" />
        {canManage && (
          <div>
            <Button type="submit" disabled={busy} data-testid="invoice-layout-save">
              {t('platform.common.save')}
            </Button>
          </div>
        )}
      </Card>
    </form>
  );
}
