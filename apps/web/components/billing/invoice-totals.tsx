'use client';

import type { InvoiceSums } from '@durby/shared';
import { useT } from '../../app/labels-provider';
import { rate } from '../../lib/pos/format';
import { useMoney } from '../pos/money';
import { Card } from '../ui/card';

/** Net, VAT per rate and total. `sign`: "-" on a credit note. */
export function InvoiceTotals({
  sums,
  smallBusiness,
  sign = '',
}: {
  sums: Omit<InvoiceSums, 'lineNets'>;
  smallBusiness: boolean;
  sign?: '' | '-';
}) {
  const t = useT();
  const money = useMoney();
  const rows: [string, string][] = smallBusiness
    ? [[t('billing.invoices.smallBusiness'), '']]
    : [
        [t('billing.invoices.net'), sums.net],
        ...sums.byRate.map((r): [string, string] => [
          t('billing.invoices.vat', { rate: rate(r.taxRate) }),
          r.vat,
        ]),
      ];
  return (
    <Card className="gap-2 self-start p-4" data-testid="invoice-totals">
      <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm tabular-nums">
        {rows.map(([label, amount]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right">{amount && money(`${sign}${amount}`)}</dd>
          </div>
        ))}
        <dt className="text-base font-semibold">{t('billing.invoices.gross')}</dt>
        <dd className="text-right text-base font-semibold" data-testid="invoice-gross">
          {money(`${sign}${sums.gross}`)}
        </dd>
      </dl>
    </Card>
  );
}
