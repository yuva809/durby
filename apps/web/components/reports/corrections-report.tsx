'use client';

import {
  CORRECTION_KINDS,
  type CorrectionKind,
  type CorrectionsReportResponse,
  dayText,
} from '@durby/shared';
import { useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { loadCorrections } from '../../lib/reports/api';
import { useResource } from '../../lib/use-resource';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { Loaded } from '../users/common';
import { type Column, Figure, type ReportContext, ReportFrame, ReportTable } from './report-frame';

/** Rows of the list on the page; the export has all. */
const LISTED = 200;
/** The person filter's value for corrections nobody is recorded for. */
const NOBODY = 'nobody';

const METRIC_OF = {
  unpaid: 'corrections.unpaid',
  item: 'corrections.items',
  bill: 'corrections.bills',
  discount: 'corrections.discounts',
  refund: 'corrections.refunds',
} as const satisfies Record<CorrectionKind, string>;

/** What was cancelled, given away, paid back or left unpaid, by whom and why (docs/modules/reports.md, ADR 0111). */
export function CorrectionsReport() {
  return (
    <ReportFrame tab="report-corrections">
      {(context) => <Corrections context={context} />}
    </ReportFrame>
  );
}

function Corrections({ context }: { context: ReportContext }) {
  const { store } = useAuth();
  const { filter, key } = context;
  const [report, reload] = useResource(key, () => loadCorrections(store, filter));
  return (
    <Loaded resource={report} reload={reload}>
      {(data) => <Report data={data} context={context} />}
    </Loaded>
  );
}

function Report({ data, context }: { data: CorrectionsReportResponse; context: ReportContext }) {
  const t = useT();
  const [kind, setKind] = useState<CorrectionKind | ''>('');
  const [person, setPerson] = useState('');
  const money = context.money(data.currency);
  const nameOf = (row: { name: string | null }) => row.name ?? t('reports.tips.unnamed');
  const personKey = (row: { userId: string | null }) => row.userId ?? NOBODY;
  // Another period may not have the person chosen before.
  const chosen = data.people.some((p) => personKey(p) === person) ? person : '';
  const rows = data.entries.filter(
    (e) => (!kind || e.kind === kind) && (!chosen || personKey(e) === chosen),
  );
  const amounts = CORRECTION_KINDS.map(
    (k): Column<CorrectionsReportResponse['people'][number]> => ({
      label: `reports.corrections.kinds.${k}`,
      cell: (p) => `${money(p[k].amount)} (${p[k].count})`,
      csv: (p) => p[k].amount,
      number: true,
    }),
  );

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {CORRECTION_KINDS.map((k) => (
          <Figure
            key={k}
            metric={METRIC_OF[k]}
            value={money(data.totals[k].amount)}
            note={t('reports.corrections.count', { count: String(data.totals[k].count) })}
          />
        ))}
      </div>
      <ReportTable
        title="reports.corrections.people"
        fileName="reports.files.correctionsPeople"
        filter={context.filter}
        rows={data.people}
        rowKey={personKey}
        columns={[{ label: 'reports.columns.person', cell: nameOf }, ...amounts]}
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex w-full flex-col gap-1 sm:w-56">
          <Label htmlFor="corrections-kind">{t('reports.columns.kind')}</Label>
          <Select
            id="corrections-kind"
            value={kind}
            onChange={(e) => setKind(CORRECTION_KINDS.find((k) => k === e.target.value) ?? '')}
            data-testid="corrections-kind"
          >
            <option value="">{t('reports.corrections.allKinds')}</option>
            {CORRECTION_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`reports.corrections.kinds.${k}`)}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex w-full flex-col gap-1 sm:w-56">
          <Label htmlFor="corrections-person">{t('reports.columns.person')}</Label>
          <Select
            id="corrections-person"
            value={chosen}
            onChange={(e) => setPerson(e.target.value)}
            data-testid="corrections-person"
          >
            <option value="">{t('reports.corrections.allPeople')}</option>
            {data.people.map((p) => (
              <option key={personKey(p)} value={personKey(p)}>
                {nameOf(p)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <ReportTable
        title="reports.corrections.entries"
        note={
          rows.length > LISTED
            ? 'reports.corrections.entriesCut'
            : 'reports.corrections.entriesNote'
        }
        fileName="reports.files.corrections"
        filter={context.filter}
        rows={rows}
        shown={LISTED}
        rowKey={(e) => `${e.kind}-${e.id}`}
        columns={[
          {
            label: 'reports.columns.day',
            cell: (e) => dayText(context.locale, e.date),
            csv: (e) => e.date,
          },
          { label: 'reports.columns.time', cell: (e) => e.time },
          ...(context.manyLocations
            ? [
                {
                  label: 'reports.columns.location' as const,
                  cell: (e: CorrectionsReportResponse['entries'][number]) =>
                    context.locationName(e.locationId) ?? '',
                },
              ]
            : []),
          { label: 'reports.columns.table', cell: (e) => e.table ?? '' },
          { label: 'reports.columns.kind', cell: (e) => t(`reports.corrections.kinds.${e.kind}`) },
          {
            label: 'reports.columns.subject',
            cell: (e) =>
              e.subject === null
                ? e.kind === 'discount'
                  ? t('reports.corrections.wholeOrder')
                  : ''
                : e.quantity === null
                  ? e.subject
                  : `${e.quantity} × ${e.subject}`,
          },
          {
            label: 'reports.columns.amount',
            cell: (e) => money(e.amount),
            csv: (e) => e.amount,
            number: true,
          },
          {
            label: 'reports.columns.reason',
            cell: (e) => e.reason ?? t('reports.corrections.noReason'),
          },
          { label: 'reports.columns.person', cell: nameOf },
        ]}
      />
    </>
  );
}
