'use client';

import type { Receipt } from '@durby/shared';
import { useEffect, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { loadPublicReceipt } from '../../lib/fiscal/api';
import { FiscalReceipt } from './fiscal-receipt';

type State = { status: 'loading' } | { status: 'ready'; receipt: Receipt } | { status: 'missing' };

/** Takes the token out of the fragment (and the address bar), then loads the receipt. */
async function open(): Promise<State> {
  const token = decodeURIComponent(window.location.hash.replace(/^#/, ''));
  if (window.location.hash) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  if (!token) return { status: 'missing' };
  const receipt = await loadPublicReceipt(token);
  return receipt ? { status: 'ready', receipt } : { status: 'missing' };
}

/**
 * /r#<token> (ADR 0093): the guest's digital receipt from the QR code at the counter. The token lives in the fragment,
 * so no server logs it; the page sends it as a bearer token. The guest can save or print the page.
 */
export function PublicReceiptPage() {
  const t = useT();
  const [state, setState] = useState<State>({ status: 'loading' });
  useEffect(() => {
    let current = true;
    void open().then((next) => current && setState(next));
    return () => {
      current = false;
    };
  }, []);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-4 bg-background px-4 py-8">
      <h1 className="text-center text-lg font-semibold">{t('fiscal.link.title')}</h1>
      {state.status === 'loading' && (
        <p className="text-center text-sm text-muted-foreground">{t('fiscal.link.loading')}</p>
      )}
      {state.status === 'missing' && (
        <p className="text-center text-sm text-destructive" data-testid="public-receipt-missing">
          {t('fiscal.link.notFound')}
        </p>
      )}
      {state.status === 'ready' && (
        <div className="rounded-md border border-border bg-card p-4" data-testid="public-receipt">
          <FiscalReceipt receipt={state.receipt} />
        </div>
      )}
    </main>
  );
}
