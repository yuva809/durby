'use client';

import type { EmailReceiptResponse } from '@durby/shared';
import { type FormEvent, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { createReceiptLink, emailReceipt } from '../../lib/fiscal/api';
import { localeOf } from '../../lib/labels/labels';
import { qrDataUrl } from '../../lib/pos/qr';
import { useActionKey } from '../../lib/use-action-key';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

/** The guest's page of a receipt link: the token in the fragment, so no server logs it (ADR 0093). */
export function receiptLinkUrl(origin: string, token: string): string {
  return `${origin}/r#${encodeURIComponent(token)}`;
}

/**
 * "Digital receipt" (ADR 0093): makes a link to the receipt and shows it as a QR code for the guest to scan.
 */
export function ReceiptLinkButton({ receiptId }: { receiptId: string }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const [qr, setQr] = useState<{ url: string; image: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function make() {
    setBusy(true);
    setFailure(null);
    const r = await createReceiptLink(store, action, receiptId);
    if (r.ok && r.data) {
      const url = receiptLinkUrl(window.location.origin, r.data.token);
      setQr({ url, image: await qrDataUrl(url) });
    } else if (!r.ok) setFailure(t(errorLabel(r.code)));
    setBusy(false);
  }

  if (qr) {
    return (
      <div className="flex flex-col items-center gap-2" data-testid="receipt-link">
        {/* A data URL made here from the link. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr.image} alt={t('fiscal.link.create')} className="size-40" />
        <p className="text-center text-xs text-muted-foreground">{t('fiscal.link.hint')}</p>
        <ReceiptEmail receiptId={receiptId} />
      </div>
    );
  }
  return (
    <>
      <Button
        variant="outline"
        onClick={() => void make()}
        disabled={busy}
        data-testid="receipt-link-create"
      >
        {t('fiscal.link.create')}
      </Button>
      <Notice text={failure} tone="error" />
    </>
  );
}

/** "Or send it by email": the address goes into one mail and is not saved (ADR 0093). */
function ReceiptEmail({ receiptId }: { receiptId: string }) {
  const t = useT();
  const { store, session } = useAuth();
  const action = useActionKey();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<EmailReceiptResponse['outcome'] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function send(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    setOutcome(null);
    const r = await emailReceipt(store, action, receiptId, {
      email: email.trim(),
      ...(session && { locale: localeOf(session) }),
    });
    if (r.ok && r.data) setOutcome(r.data.outcome);
    else if (!r.ok) setFailure(t(errorLabel(r.code)));
    setBusy(false);
  }

  return (
    <form className="flex w-full flex-col gap-2" onSubmit={(e) => void send(e)}>
      <label htmlFor="receipt-email" className="text-sm font-medium">
        {t('fiscal.email.label')}
      </label>
      <div className="flex gap-2">
        <Input
          id="receipt-email"
          type="email"
          required
          autoComplete="off"
          maxLength={254}
          placeholder={t('fiscal.email.placeholder')}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          data-testid="receipt-email"
        />
        <Button type="submit" disabled={busy || !email.trim()} data-testid="receipt-email-send">
          {t('fiscal.email.send')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('fiscal.email.privacy')}</p>
      {outcome === 'sent' && (
        <p className="text-sm" role="status" data-testid="receipt-email-sent">
          {t('fiscal.email.sent')}
        </p>
      )}
      {outcome === 'pending' && (
        <p className="text-sm" role="status" data-testid="receipt-email-pending">
          {t('fiscal.email.pending')}
        </p>
      )}
      <Notice text={outcome === 'failed' ? t('fiscal.email.failed') : failure} tone="error" />
    </form>
  );
}
