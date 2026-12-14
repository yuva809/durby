'use client';

import type { PermissionKey } from '@durby/shared';
import { useRouter } from 'next/navigation';
import { useAuth } from '../../app/providers';
import { loadBillingCustomers } from '../../lib/billing/api';
import { loadInvoice } from '../../lib/billing/invoices-api';
import { loadBusinessProfile } from '../../lib/settings/business-api';
import { useResource } from '../../lib/use-resource';
import { Loaded } from '../users/common';
import { BillingFrame } from './billing-frame';
import { InvoiceEditor } from './invoice-editor';
import { InvoiceView } from './invoice-view';

/** /billing/invoices/new (docs/modules/billing.md → Web). */
export function NewInvoicePage() {
  return (
    <BillingFrame title="billing.invoices.create" permission="billing.invoices.create">
      {(can, organizationId) => <Editor can={can} organizationId={organizationId} id={null} />}
    </BillingFrame>
  );
}

/** /billing/invoices/:id: a draft's editor, or what was issued. */
export function InvoicePage({ id }: { id: string }) {
  return (
    <BillingFrame title="billing.invoices.title" permission="billing.invoices.read">
      {(can, organizationId) => <Editor can={can} organizationId={organizationId} id={id} />}
    </BillingFrame>
  );
}

function Editor({
  can,
  organizationId,
  id,
}: {
  can: (key: PermissionKey) => boolean;
  organizationId: string | null;
  id: string | null;
}) {
  const { store, session } = useAuth();
  const router = useRouter();
  const [invoice, reload] = useResource(
    organizationId === null ? null : `${organizationId}:${id}`,
    () =>
      id === null ? Promise.resolve({ ok: true, data: null } as const) : loadInvoice(store, id),
  );
  const canEdit = can('billing.invoices.edit');
  const editing =
    invoice.status === 'ready' &&
    (invoice.data === null || (invoice.data.state === 'draft' && canEdit));
  const [customers, reloadCustomers] = useResource(
    editing && can('billing.customers.read') ? organizationId : null,
    () => loadBillingCustomers(store, false),
  );
  const [profile] = useResource(
    editing && can('platform.businessProfile.read') ? organizationId : null,
    () => loadBusinessProfile(store),
  );
  return (
    <Loaded resource={invoice} reload={reload}>
      {(data) =>
        editing && can('billing.customers.read') ? (
          <Loaded resource={customers} reload={reloadCustomers}>
            {(list) => (
              <InvoiceEditor
                key={data?.id ?? 'new'}
                invoice={data}
                customers={list}
                profile={profile.status === 'ready' ? profile.data : null}
                canEdit={canEdit}
                einvoice={session?.activeFeatures.includes('billing.einvoice') ?? false}
                onSaved={(saved) => {
                  if (data === null) router.replace(`/billing/invoices/${saved.id}`);
                  else reload();
                }}
                onDeleted={() => router.push('/billing')}
              />
            )}
          </Loaded>
        ) : (
          data && (
            <InvoiceView
              invoice={data}
              canSend={canEdit}
              canCredit={can('billing.invoices.delete')}
              canPay={canEdit}
              onChanged={reload}
            />
          )
        )
      }
    </Loaded>
  );
}
