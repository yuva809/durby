'use client';

import {
  INVOICE_STATES,
  PAYMENT_STATES,
  type PaymentState,
  type InvoiceListResponse,
  type InvoiceState,
  type InvoiceSummary,
} from '@durby/shared';
import { Receipt } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { type InvoiceFilter, loadInvoices } from '../../lib/billing/invoices-api';
import { useResource } from '../../lib/use-resource';
import { useMoney } from '../pos/money';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { Loaded } from '../users/common';
import { BillingFrame } from './billing-frame';
import { ProfileNotice } from './customers-page';

/** /billing (docs/modules/billing.md → Web, ADR 0102): invoices and credit notes, newest first. */
export function InvoicesPage() {
  return (
    <BillingFrame title="billing.invoices.title" permission="billing.invoices.read" tab="/billing">
      {(can, organizationId) => (
        <Invoices
          organizationId={organizationId}
          canCreate={can('billing.invoices.create')}
          canReadProfile={can('platform.businessProfile.read')}
        />
      )}
    </BillingFrame>
  );
}

const SEARCH_DELAY_MS = 300;

function Invoices({
  organizationId,
  canCreate,
  canReadProfile,
}: {
  organizationId: string | null;
  canCreate: boolean;
  canReadProfile: boolean;
}) {
  const t = useT();
  const { store } = useAuth();
  const [state, setState] = useState<InvoiceState | ''>('');
  const [payment, setPayment] = useState<PaymentState | ''>('');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const filter: InvoiceFilter = {
    ...(state && { state }),
    ...(payment && { payment }),
    ...(search && { search }),
  };
  const key = `${organizationId}:${JSON.stringify(filter)}`;
  const [first, reload] = useResource(organizationId === null ? null : key, () =>
    loadInvoices(store, filter),
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">{t('billing.invoices.title')}</h1>
          <p className="text-muted-foreground">{t('billing.invoices.intro')}</p>
          <p className="text-sm text-muted-foreground">{t('billing.invoices.tillWarning')}</p>
        </div>
        {canCreate && (
          <Button asChild>
            <Link href="/billing/invoices/new" data-testid="invoice-create">
              {t('billing.invoices.create')}
            </Link>
          </Button>
        )}
      </div>
      {canReadProfile && <ProfileNotice organizationId={organizationId} />}
      <div className="flex flex-wrap gap-4">
        <Input
          type="search"
          className="max-w-sm"
          aria-label={t('billing.invoices.search')}
          placeholder={t('billing.invoices.search')}
          value={typed}
          maxLength={100}
          onChange={(e) => setTyped(e.target.value)}
          data-testid="invoice-search"
        />
        <Select
          className="w-auto"
          aria-label={t('billing.invoices.filter')}
          value={state}
          onChange={(e) => setState(e.target.value as InvoiceState | '')}
          data-testid="invoice-filter"
        >
          <option value="">{t('billing.invoices.all')}</option>
          {INVOICE_STATES.map((s) => (
            <option key={s} value={s}>
              {t(`billing.invoices.states.${s}`)}
            </option>
          ))}
        </Select>
        <Select
          className="w-auto"
          aria-label={t('billing.invoices.paymentFilter')}
          value={payment}
          onChange={(e) => setPayment(e.target.value as PaymentState | '')}
          data-testid="invoice-payment-filter"
        >
          <option value="">{`${t('billing.invoices.paymentFilter')}: ${t('billing.invoices.paymentAll')}`}</option>
          {PAYMENT_STATES.map((s) => (
            <option key={s} value={s}>
              {t(`billing.invoices.payment.${s}`)}
            </option>
          ))}
        </Select>
      </div>
      <Loaded resource={first} reload={reload}>
        {(page) => (
          <InvoiceTable
            // Another filter starts again at the first page.
            key={key}
            first={page}
            filter={filter}
          />
        )}
      </Loaded>
    </div>
  );
}

function InvoiceTable({ first, filter }: { first: InvoiceListResponse; filter: InvoiceFilter }) {
  const t = useT();
  const { store } = useAuth();
  const [more, setMore] = useState<InvoiceListResponse[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pages = [first, ...more];
  const invoices = pages.flatMap((page) => page.data);
  const cursor = pages[pages.length - 1]!.nextCursor;

  if (invoices.length === 0)
    return (
      <Card
        className="flex flex-col items-center gap-2 px-6 py-12 text-center"
        data-testid="invoices-empty"
      >
        <Receipt aria-hidden className="size-8 text-muted-foreground" />
        <p className="text-muted-foreground">
          {t(
            filter.state || filter.payment || filter.search
              ? 'billing.invoices.noMatch'
              : 'billing.invoices.empty',
          )}
        </p>
      </Card>
    );

  async function loadMore(after: string) {
    setBusy(true);
    const result = await loadInvoices(store, filter, after);
    setBusy(false);
    setProblem(result.ok ? null : t(errorLabel(result.code)));
    if (result.ok) setMore((list) => [...list, result.data]);
  }

  return (
    <Card className="gap-0 p-0">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[40rem] text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground uppercase">
              <th className="px-4 py-2 font-medium">{t('billing.invoices.number')}</th>
              <th className="px-4 py-2 font-medium">{t('billing.invoices.customer')}</th>
              <th className="px-4 py-2 font-medium">{t('billing.invoices.date')}</th>
              <th className="px-4 py-2 font-medium">{t('billing.invoices.due')}</th>
              <th className="px-4 py-2 text-right font-medium">{t('billing.invoices.total')}</th>
              <th className="px-4 py-2 text-right font-medium">{t('billing.invoices.owed')}</th>
              <th className="px-4 py-2 font-medium">{t('billing.invoices.state')}</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((invoice) => (
              <InvoiceRow key={invoice.id} invoice={invoice} />
            ))}
          </tbody>
        </table>
      </div>
      {(cursor || problem) && (
        <div className="flex flex-col items-center gap-2 border-t p-4">
          <Notice text={problem} tone="error" />
          {cursor && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void loadMore(cursor)}
              data-testid="invoices-more"
            >
              {t('billing.invoices.more')}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function InvoiceRow({ invoice }: { invoice: InvoiceSummary }) {
  const t = useT();
  const money = useMoney();
  const credit = invoice.kind === 'credit_note';
  return (
    <tr className="border-b last:border-0 hover:bg-muted/50" data-testid="invoice-row">
      <td className="px-4 py-2">
        <Link
          href={`/billing/invoices/${invoice.id}`}
          className="inline-flex min-h-11 items-center font-medium"
        >
          {invoice.number ?? t('billing.invoices.draft')}
        </Link>
      </td>
      <td className="px-4 py-2">{invoice.customer.name}</td>
      <td className="px-4 py-2 whitespace-nowrap">{formatDay(invoice.issueDate)}</td>
      <td className="px-4 py-2 whitespace-nowrap">{formatDay(invoice.dueDate)}</td>
      <td className="px-4 py-2 text-right tabular-nums">
        {money(credit ? `-${invoice.gross}` : invoice.gross)}
      </td>
      <td className="px-4 py-2 text-right tabular-nums">
        {invoice.paymentState === null ? '' : money(invoice.owed)}
      </td>
      <td className="px-4 py-2">
        <span className="flex flex-wrap gap-1">
          <Badge>
            {t(credit ? 'billing.invoices.creditNote' : `billing.invoices.states.${invoice.state}`)}
          </Badge>
          {invoice.paymentState && <PaymentBadge state={invoice.paymentState} />}
        </span>
      </td>
    </tr>
  );
}

/** The payment state; overdue stands out, and always says so in words. */
export function PaymentBadge({ state }: { state: PaymentState }) {
  const t = useT();
  return (
    <Badge
      className={state === 'overdue' ? 'border-destructive text-destructive' : undefined}
      data-testid="invoice-payment-state"
    >
      {t(`billing.invoices.payment.${state}`)}
    </Badge>
  );
}

/** A calendar day in the viewer's format. */
export const formatDay = (day: string | null): string =>
  day === null
    ? ''
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(
        new Date(`${day}T00:00:00Z`),
      );
