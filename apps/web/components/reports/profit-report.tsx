'use client';

import { useState } from 'react';
import { dayText, type ProfitReportResponse } from '@durby/shared';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { loadProfit } from '../../lib/reports/api';
import { useResource } from '../../lib/use-resource';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { Loaded } from '../users/common';
import { Figure, type ReportContext, ReportFrame, ReportTable } from './report-frame';

type Dish = ProfitReportResponse['dishes'][number];
const SORTS = ['profit', 'costPercent'] as const;
type Sort = (typeof SORTS)[number];

/** Sales without VAT against the ingredient cost booked when sold (docs/modules/reports.md, ADR 0107). */
export function ProfitReport() {
  return <ReportFrame tab="report-profit">{(context) => <Profit context={context} />}</ReportFrame>;
}

function Profit({ context }: { context: ReportContext }) {
  const t = useT();
  const { store } = useAuth();
  const { filter, key } = context;
  const [report, reload] = useResource(key, () => loadProfit(store, filter));
  const [sort, setSort] = useState<Sort>('profit');

  return (
    <Loaded resource={report} reload={reload}>
      {(data) => {
        const money = context.money(data.currency);
        const pct = (value: string | null) => (value === null ? '' : context.percent(value));
        const target = data.targetCostPercent;
        const status = (row: Dish) =>
          row.costPerPortion === null
            ? t('reports.profit.noCost')
            : // Above the target food cost: said in words, never by colour alone.
              row.aboveTarget
              ? t('reports.profit.aboveTarget')
              : '';
        const dishes =
          sort === 'profit'
            ? data.dishes
            : [...data.dishes].sort(
                (a, b) =>
                  Number(a.costPercent === null) - Number(b.costPercent === null) ||
                  Number(b.costPercent ?? 0) - Number(a.costPercent ?? 0),
              );
        return (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Figure metric="profit.net" value={money(data.totals.net)} />
              <Figure metric="profit.cost" value={money(data.totals.cost)} />
              <Figure metric="profit.profit" value={money(data.totals.profit)} />
              <Figure
                metric="profit.costPercent"
                value={data.totals.costPercent === null ? null : pct(data.totals.costPercent)}
                note={t('reports.profit.target', { percent: String(target) })}
              />
            </div>
            {data.totals.uncostedNet === '0.00' ? null : (
              <p className="text-sm text-muted-foreground" data-testid="profit-uncosted">
                {t('reports.profit.uncosted', { amount: money(data.totals.uncostedNet) })}
              </p>
            )}
            <ReportTable
              title="reports.profit.days"
              fileName="reports.files.profitDays"
              filter={filter}
              rows={data.days}
              rowKey={(d) => d.day}
              columns={[
                {
                  label: 'reports.columns.day',
                  cell: (d) => dayText(context.locale, d.day),
                  csv: (d) => d.day,
                },
                {
                  label: 'reports.columns.net',
                  cell: (d) => money(d.net),
                  csv: (d) => d.net,
                  number: true,
                },
                {
                  label: 'reports.columns.cost',
                  cell: (d) => money(d.cost),
                  csv: (d) => d.cost,
                  number: true,
                },
                {
                  label: 'reports.columns.profit',
                  cell: (d) => money(d.profit),
                  csv: (d) => d.profit,
                  number: true,
                },
                {
                  label: 'reports.columns.costPercent',
                  cell: (d) => pct(d.costPercent),
                  csv: (d) => d.costPercent ?? '',
                  number: true,
                },
              ]}
            />
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="profit-sort">{t('reports.profit.sort')}</Label>
                <Select
                  id="profit-sort"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as Sort)}
                  data-testid="profit-sort"
                >
                  {SORTS.map((s) => (
                    <option key={s} value={s}>
                      {t(`reports.profit.sortBy.${s}`)}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <ReportTable
              title="reports.profit.dishes"
              fileName="reports.files.profitDishes"
              filter={filter}
              rows={dishes}
              rowKey={(d) => d.productId}
              columns={[
                {
                  label: 'reports.columns.product',
                  cell: (d) => d.name ?? t('reports.page.removedProduct'),
                },
                {
                  label: 'reports.columns.quantity',
                  cell: (d) => String(d.quantity),
                  number: true,
                },
                {
                  label: 'reports.columns.net',
                  cell: (d) => money(d.net),
                  csv: (d) => d.net,
                  number: true,
                },
                {
                  label: 'reports.columns.costPerPortion',
                  cell: (d) => (d.costPerPortion === null ? '' : money(d.costPerPortion)),
                  csv: (d) => d.costPerPortion ?? '',
                  number: true,
                },
                {
                  label: 'reports.columns.profit',
                  cell: (d) => money(d.profit),
                  csv: (d) => d.profit,
                  number: true,
                },
                {
                  label: 'reports.columns.costPercent',
                  cell: (d) => pct(d.costPercent),
                  csv: (d) => d.costPercent ?? '',
                  number: true,
                },
                { label: 'reports.columns.status', cell: status },
              ]}
            />
          </>
        );
      }}
    </Loaded>
  );
}
