'use client';

import { type BillingCustomer, missingBusinessDetails } from '@durby/shared';
import { Building2 } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import {
  loadBillingCustomers,
  matchesCustomer,
  updateBillingCustomer,
} from '../../lib/billing/api';
import { loadBusinessProfile } from '../../lib/settings/business-api';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { ArchiveToggle } from '../form-dialog';
import { ModulePlaceholder } from '../module-placeholder';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Loaded, NoAccess } from '../users/common';
import { CustomerDialog } from './customer-dialog';

/** /billing (docs/modules/billing.md → Web, ADR 0101): the businesses invoices go to. */
export function BillingCustomersPage() {
  const { session } = useAuth();
  if (!session) return null;
  if (!session.activeFeatures.includes('billing'))
    return <ModulePlaceholder feature="billing" title="billing.nav.title" />;
  const permissions = new Set(session.activePermissions);
  if (!permissions.has('billing.customers.read'))
    return <NoAccess title="billing.customers.title" />;
  const canEdit = permissions.has('billing.customers.edit');
  return (
    <Customers
      organizationId={session.activeOrganizationId}
      canCreate={permissions.has('billing.customers.create')}
      canEdit={canEdit}
      // Archiving goes through the edit route and also needs the Delete box.
      canArchive={canEdit && permissions.has('billing.customers.delete')}
      canReadProfile={permissions.has('platform.businessProfile.read')}
    />
  );
}

function Customers({
  organizationId,
  canCreate,
  canEdit,
  canArchive,
  canReadProfile,
}: {
  organizationId: string | null;
  canCreate: boolean;
  canEdit: boolean;
  canArchive: boolean;
  canReadProfile: boolean;
}) {
  const t = useT();
  const { store } = useAuth();
  const id = useId();
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [customers, reload] = useResource(
    organizationId === null ? null : `${organizationId}:${showArchived}`,
    () => loadBillingCustomers(store, showArchived),
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">{t('billing.customers.title')}</h1>
          <p className="text-muted-foreground">{t('billing.customers.intro')}</p>
        </div>
        {canCreate && <CustomerDialog onSaved={reload} />}
      </div>
      {canReadProfile && <ProfileNotice organizationId={organizationId} />}
      <div className="flex flex-wrap items-center gap-4">
        <Input
          type="search"
          className="max-w-sm"
          aria-label={t('billing.customers.search')}
          placeholder={t('billing.customers.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          data-testid="customer-search"
        />
        <div className="flex min-h-11 items-center gap-3">
          <Checkbox
            id={`${id}-archived`}
            checked={showArchived}
            onCheckedChange={(next) => setShowArchived(next === true)}
          />
          <Label htmlFor={`${id}-archived`} className="font-normal">
            {t('billing.customers.showArchived')}
          </Label>
        </div>
      </div>
      <Loaded resource={customers} reload={reload}>
        {(list) => {
          const shown = list.filter((customer) => matchesCustomer(customer, search.trim()));
          return shown.length === 0 ? (
            <Card
              className="flex flex-col items-center gap-2 px-6 py-12 text-center"
              data-testid="customers-empty"
            >
              <Building2 aria-hidden className="size-8 text-muted-foreground" />
              <p className="text-muted-foreground">
                {t(list.length === 0 ? 'billing.customers.empty' : 'billing.customers.noMatch')}
              </p>
            </Card>
          ) : (
            <Card className="p-0">
              <ul className="divide-y divide-border">
                {shown.map((customer) => (
                  <CustomerRow
                    key={customer.id}
                    customer={customer}
                    canEdit={canEdit}
                    canArchive={canArchive}
                    onDone={reload}
                  />
                ))}
              </ul>
            </Card>
          );
        }}
      </Loaded>
    </div>
  );
}

/** Invoices need the organization's own details first. A failed read shows nothing: it is only a hint. */
function ProfileNotice({ organizationId }: { organizationId: string | null }) {
  const t = useT();
  const { store } = useAuth();
  const [profile] = useResource(organizationId, () => loadBusinessProfile(store));
  if (profile.status !== 'ready' || missingBusinessDetails(profile.data).length === 0) return null;
  return (
    <p
      className="rounded-md border border-border bg-muted px-4 py-3 text-sm"
      data-testid="profile-missing"
    >
      {t('billing.customers.profileMissing')}{' '}
      <Link href="/settings/business" className="font-medium underline">
        {t('billing.customers.profileLink')}
      </Link>
    </p>
  );
}

function CustomerRow({
  customer,
  canEdit,
  canArchive,
  onDone,
}: {
  customer: BillingCustomer;
  canEdit: boolean;
  canArchive: boolean;
  onDone: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const contact = [customer.contact, customer.phone, customer.email].filter(Boolean).join(' · ');
  return (
    <li
      className="flex flex-wrap items-center gap-3 px-4 py-3"
      data-testid="customer-row"
      data-name={customer.name}
    >
      <span className="flex min-w-0 flex-1 flex-col text-sm break-words text-muted-foreground">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-base font-medium text-foreground">{customer.name}</span>
          <Badge>{customer.number}</Badge>
          {customer.archivedAt && <Badge>{t('billing.customers.archived')}</Badge>}
        </span>
        <span>{`${customer.street}, ${customer.postalCode} ${customer.city}`}</span>
        {contact && <span>{contact}</span>}
        <span>{t('billing.customers.pays', { days: customer.paymentDays })}</span>
      </span>
      {canEdit && (
        <span className="flex shrink-0 gap-2">
          <CustomerDialog customer={customer} onSaved={onDone} />
          {canArchive && (
            <ArchiveToggle
              archived={customer.archivedAt !== null}
              labels={{
                archive: t('billing.customers.archive'),
                unarchive: t('billing.customers.unarchive'),
                title: t('billing.customers.archiveTitle'),
                description: t('billing.customers.archiveDescription', { name: customer.name }),
              }}
              run={(archived) => updateBillingCustomer(store, action, customer.id, { archived })}
              onDone={onDone}
            />
          )}
        </span>
      )}
    </li>
  );
}
