'use client';

import { dayText, type TipsReportResponse } from '@durby/shared';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { loadTips } from '../../lib/reports/api';
import { useResource } from '../../lib/use-resource';
import { Loaded } from '../users/common';
import { type Column, Figure, type ReportContext, ReportFrame, ReportTable } from './report-frame';

/** Tips by who took the payment, and by day (docs/modules/reports.md, ADR 0108). */
export function TipsReport() {
  return <ReportFrame tab="report-tips">{(context) => <Tips context={context} />}</ReportFrame>;
}

function Tips({ context }: { context: ReportContext }) {
  const t = useT();
  const { store } = useAuth();
  const { filter, key } = context;
  const [report, reload] = useResource(key, () => loadTips(store, filter));

  return (
    <Loaded resource={report} reload={reload}>
      {(data) => {
        const money = context.money(data.currency);
        const figures: Column<TipsReportResponse['totals']>[] = [
          {
            label: 'reports.columns.cashTips',
            cell: (r) => money(r.cash),
            csv: (r) => r.cash,
            number: true,
          },
          {
            label: 'reports.columns.cardTips',
            cell: (r) => money(r.card),
            csv: (r) => r.card,
            number: true,
          },
          {
            label: 'reports.columns.tips',
            cell: (r) => money(r.total),
            csv: (r) => r.total,
            number: true,
          },
          { label: 'reports.columns.tipCount', cell: (r) => String(r.count), number: true },
        ];
        return (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Figure metric="tips.total" value={money(data.totals.total)} />
              <Figure metric="tips.cash" value={money(data.totals.cash)} />
              <Figure metric="tips.card" value={money(data.totals.card)} />
              <Figure metric="tips.count" value={String(data.totals.count)} />
            </div>
            <ReportTable
              title="reports.tips.people"
              note="reports.tips.note"
              fileName="reports.files.tipsPeople"
              filter={filter}
              rows={data.people}
              rowKey={(p) => p.userId}
              columns={[
                {
                  label: 'reports.columns.person',
                  cell: (p) => p.name ?? t('reports.tips.unnamed'),
                },
                ...figures,
              ]}
            />
            <ReportTable
              title="reports.tips.days"
              fileName="reports.files.tipsDays"
              filter={filter}
              rows={data.days}
              rowKey={(d) => d.day}
              columns={[
                {
                  label: 'reports.columns.day',
                  cell: (d) => dayText(context.locale, d.day),
                  csv: (d) => d.day,
                },
                ...figures,
              ]}
            />
          </>
        );
      }}
    </Loaded>
  );
}
