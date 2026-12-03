'use client';

import { useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { createReceiptLink } from '../../lib/fiscal/api';
import { qrDataUrl } from '../../lib/pos/qr';
import { useActionKey } from '../../lib/use-action-key';
import { Button } from '../ui/button';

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
