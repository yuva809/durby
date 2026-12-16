'use client';

import {
  BOOKING_CHANNELS,
  BOOKING_IMPORT_BATCH,
  type BookingChannel,
  type BookingImportResult,
  type BookingImportRow,
  type LocationSummary,
} from '@durby/shared';
import type { LabelKey } from '@durby/i18n';
import { Download } from 'lucide-react';
import Link from 'next/link';
import { type ChangeEvent, useId, useMemo, useRef, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { downloadCsv } from '../../lib/csv';
import { localeOf } from '../../lib/labels/labels';
import { importBookings } from '../../lib/reservations/host';
import {
  BOOKING_IMPORT_TEMPLATE,
  type BookingFile,
  type BookingFileProblem,
  type BookingRowProblem,
  type CheckedRow,
  checkRows,
  type DateOrder,
  dateOrderOf,
  readBookingFile,
} from '../../lib/reservations/import-file';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { loadLocations } from '../../lib/users/api';
import { NoLocations } from '../settings/locations-page';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { Loaded, NoAccess } from '../users/common';

export const CHANNEL_LABEL: Record<BookingChannel, LabelKey> = {
  opentable: 'reservations.channels.opentable',
  thefork: 'reservations.channels.thefork',
  quandoo: 'reservations.channels.quandoo',
  resmio: 'reservations.channels.resmio',
  other: 'reservations.channels.other',
};

const PROBLEM: Record<BookingRowProblem, LabelKey> = {
  date: 'reservations.import.problems.date',
  time: 'reservations.import.problems.time',
  partySize: 'reservations.import.problems.partySize',
  name: 'reservations.import.problems.name',
};

const REASON: Record<NonNullable<BookingImportResult['reason']>, LabelKey> = {
  past: 'reservations.import.reasons.past',
  no_table: 'reservations.import.reasons.noTable',
  party_size: 'reservations.import.reasons.partySize',
  time: 'reservations.import.reasons.time',
};

const PREVIEW_ROWS = 10;

/** /reservations/import: bookings from another system's file (docs/modules/reservations.md → Import, ADR 0109). */
export function BookingImportPage() {
  const { session } = useAuth();
  const { store } = useAuth();
  const t = useT();
  const [locations, reload] = useResource(session?.activeOrganizationId ?? null, () =>
    loadLocations(store),
  );
  if (!session) return null;
  if (
    !session.activeFeatures.includes('reservations') ||
    !session.activePermissions.includes('reservations.bookings.create')
  ) {
    return <NoAccess title="reservations.import.title" />;
  }
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('reservations.import.title')}</h1>
        <p className="max-w-2xl text-muted-foreground">{t('reservations.import.intro')}</p>
      </header>
      <Loaded resource={locations} reload={reload}>
        {(list) =>
          list.length === 0 ? (
            <NoLocations message={t('reservations.host.noLocations')} />
          ) : (
            <Importer locations={list} locale={localeOf(session)} />
          )
        }
      </Loaded>
    </div>
  );
}

type Order = DateOrder | 'unclear' | null;
interface Chosen {
  name: string;
  file: BookingFile;
  /** What the file itself says about its dates. */
  found: Order;
  /** What the person said, when the file doesn't. */
  said: DateOrder | null;
}

function Importer({ locations, locale }: { locations: LocationSummary[]; locale: string }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [locationId, setLocationId] = useState(locations[0]!.id);
  const [channel, setChannel] = useState<BookingChannel>('opentable');
  const [reminders, setReminders] = useState(false);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<BookingFileProblem | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [results, setResults] = useState<BookingImportResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // State follows a render later; two quick clicks must not both start.
  const running = useRef(false);

  const unclear = chosen?.found === 'unclear';
  const order: DateOrder | null = !chosen
    ? null
    : unclear
      ? chosen.said
      : ((chosen.found as DateOrder | null) ?? 'dmy');
  const rows = useMemo(
    () => (chosen && order ? checkRows(chosen.file, order) : null),
    [chosen, order],
  );
  const bookings = useMemo(
    () => (rows ?? []).flatMap((r): BookingImportRow[] => (r.booking ? [r.booking] : [])),
    [rows],
  );
  const started = busy || results.length > 0;
  const done = rows !== null && !busy && results.length > 0 && results.length === bookings.length;

  const fileProblem = (p: BookingFileProblem) => {
    switch (p.kind) {
      case 'empty':
        return t('reservations.import.empty');
      case 'unreadable':
        return t('reservations.import.unreadable');
      case 'tooManyRows':
        return t('reservations.import.tooManyRows', { max: String(p.max) });
      case 'missingColumns':
        return t('reservations.import.missingColumns', { columns: p.columns.join(', ') });
    }
  };

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // The same file can be chosen again after fixing it.
    event.target.value = '';
    if (!file) return;
    reset();
    setReading(true);
    const read = await readBookingFile(file);
    setReading(false);
    if (read.ok) {
      setChosen({ name: file.name, file: read.file, found: dateOrderOf(read.file), said: null });
    } else setProblem(read.problem);
  }

  function reset() {
    setChosen(null);
    setProblem(null);
    setResults([]);
    setError(null);
  }

  /** Batch after batch, from where it stopped: after an error the same button goes on. */
  async function run() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    for (let at = results.length; at < bookings.length; at += BOOKING_IMPORT_BATCH) {
      const answer = await importBookings(store, action, {
        locationId,
        channel,
        sendReminders: reminders,
        rows: bookings.slice(at, at + BOOKING_IMPORT_BATCH),
      });
      if (!answer.ok || !answer.data) {
        setError(t(errorLabel(answer.ok ? 'unknown' : answer.code)));
        break;
      }
      const { data } = answer.data;
      setResults((before) => [...before, ...data]);
    }
    setBusy(false);
    running.current = false;
  }

  return (
    <>
      <Card className="flex flex-col gap-5 p-5">
        <p className="text-sm font-medium" data-testid="booking-import-warning">
          {t('reservations.import.notSynced')}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-location`}>{t('reservations.import.location')}</Label>
            <Select
              id={`${id}-location`}
              value={locationId}
              disabled={started}
              onChange={(e) => setLocationId(e.target.value)}
              data-testid="booking-import-location"
            >
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-channel`}>{t('reservations.import.channel')}</Label>
            <Select
              id={`${id}-channel`}
              value={channel}
              disabled={started}
              onChange={(e) => setChannel(e.target.value as BookingChannel)}
              data-testid="booking-import-channel"
            >
              {BOOKING_CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {t(CHANNEL_LABEL[c])}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <Checkbox
            id={`${id}-reminders`}
            checked={reminders}
            disabled={started}
            onCheckedChange={(on) => setReminders(on === true)}
            data-testid="booking-import-reminders"
          />
          <div className="grid gap-1">
            <Label htmlFor={`${id}-reminders`}>{t('reservations.import.reminders')}</Label>
            <p className="text-sm text-muted-foreground">{t('reservations.import.emailHint')}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-file`}>{t('reservations.import.file')}</Label>
            <Input
              id={`${id}-file`}
              type="file"
              accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={busy || reading}
              onChange={(e) => void onFile(e)}
              data-testid="booking-import-file"
            />
            <p className="text-sm text-muted-foreground">{t('reservations.import.fileHint')}</p>
          </div>
          <Button
            variant="outline"
            onClick={() =>
              downloadCsv(t('reservations.import.templateName'), BOOKING_IMPORT_TEMPLATE, [])
            }
            data-testid="booking-import-template"
          >
            <Download aria-hidden />
            {t('reservations.import.template')}
          </Button>
        </div>
        {reading && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('reservations.import.reading')}
          </p>
        )}
        {problem && <Notice text={fileProblem(problem)} tone="error" />}
      </Card>

      {chosen && (
        <Card className="flex flex-col gap-4 p-5" data-testid="booking-import-preview">
          <p className="font-medium">
            {t('reservations.import.rowCount', {
              file: chosen.name,
              count: String(chosen.file.records.length),
            })}
          </p>
          {unclear && (
            <div className="grid gap-1.5 sm:max-w-sm">
              <Label htmlFor={`${id}-order`}>{t('reservations.import.dateOrder')}</Label>
              <Select
                id={`${id}-order`}
                value={chosen.said ?? ''}
                disabled={started}
                onChange={(e) =>
                  setChosen({ ...chosen, said: (e.target.value || null) as DateOrder | null })
                }
                data-testid="booking-import-order"
              >
                <option value="">{t('reservations.import.dateOrderChoose')}</option>
                <option value="dmy">{t('reservations.import.dayFirst')}</option>
                <option value="mdy">{t('reservations.import.monthFirst')}</option>
              </Select>
              <p className="text-sm text-muted-foreground">
                {t('reservations.import.dateOrderHint')}
              </p>
            </div>
          )}
          {rows && !started && <Preview rows={bookings} locale={locale} />}
          {rows && !done && (
            <>
              {started && (
                <p role="status" data-testid="booking-import-progress">
                  {t('reservations.import.progress', {
                    done: String(results.length),
                    count: String(bookings.length),
                  })}
                </p>
              )}
              <Notice text={error} tone="error" />
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy || bookings.length === 0}
                  onClick={() => void run()}
                  data-testid="booking-import-run"
                >
                  {results.length > 0
                    ? t('reservations.import.continue')
                    : t('reservations.import.run', { count: String(bookings.length) })}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={reset}>
                  {t('platform.common.cancel')}
                </Button>
              </div>
            </>
          )}
          {rows && (
            <Outcome
              file={chosen.file}
              rows={rows}
              results={results}
              finished={done || bookings.length === 0}
            />
          )}
        </Card>
      )}
    </>
  );
}

/** The first bookings with their dates written out, so a wrong date order is seen before it is imported. */
function Preview({ rows, locale }: { rows: readonly BookingImportRow[]; locale: string }) {
  const t = useT();
  const day = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  if (rows.length === 0) return null;
  return (
    <>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left">
            <tr>
              {(['date', 'time', 'partySize', 'name', 'ref', 'phone', 'email'] as const).map(
                (c) => (
                  <th key={c} scope="col" className="px-3 py-2 font-medium">
                    {t(`reservations.import.columns.${c}`)}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.slice(0, PREVIEW_ROWS).map((r) => (
              <tr key={r.row} data-testid="booking-import-row">
                <td className="px-3 py-2">{day.format(new Date(`${r.date}T00:00:00Z`))}</td>
                <td className="px-3 py-2 tabular-nums">{r.time}</td>
                <td className="px-3 py-2 tabular-nums">{r.partySize}</td>
                <td className="px-3 py-2">{r.name}</td>
                <td className="px-3 py-2">{r.ref}</td>
                <td className="px-3 py-2">{r.phone}</td>
                <td className="px-3 py-2">{r.email}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > PREVIEW_ROWS && (
        <p className="text-sm text-muted-foreground">
          {t('reservations.import.previewMore', { count: String(rows.length - PREVIEW_ROWS) })}
        </p>
      )}
    </>
  );
}

/** What can't be or wasn't imported, row by row, and after the import the counts. */
function Outcome({
  file,
  rows,
  results,
  finished,
}: {
  file: BookingFile;
  rows: readonly CheckedRow[];
  results: readonly BookingImportResult[];
  finished: boolean;
}) {
  const t = useT();
  const byRow = new Map(results.map((r) => [r.row, r]));
  const count = (outcome: BookingImportResult['outcome']) =>
    results.filter((r) => r.outcome === outcome).length;
  const open: { row: CheckedRow; text: string }[] = [];
  const notes: { row: CheckedRow; text: string }[] = [];
  for (const row of rows) {
    const result = byRow.get(row.row);
    if (row.problems.length > 0) {
      open.push({ row, text: row.problems.map((p) => t(PROBLEM[p])).join(' ') });
    } else if (result?.outcome === 'failed') {
      open.push({ row, text: t(REASON[result.reason ?? 'no_table']) });
    } else if (result?.outcome === 'differs') {
      open.push({
        row,
        text: t('reservations.import.reasons.differs', { number: result.number ?? '' }),
      });
    } else if (result?.outcome === 'created') {
      const left = [
        ...(result.phoneLeftOut || row.notices.includes('phone')
          ? [t('reservations.import.notices.phone')]
          : []),
        ...(row.notices.includes('email') ? [t('reservations.import.notices.email')] : []),
        ...(row.notices.includes('note') ? [t('reservations.import.notices.note')] : []),
      ];
      if (left.length > 0) notes.push({ row, text: left.join(' ') });
    }
  }
  const ended = rows.filter((r) => r.ended).length;

  return (
    <>
      {finished && (
        <div role="status" data-testid="booking-import-done" className="flex flex-col gap-1">
          <p className="font-medium">
            {t('reservations.import.created', { count: String(count('created')) })}
          </p>
          <p className="text-sm text-muted-foreground">
            {t('reservations.import.rest', {
              exists: String(count('exists')),
              past: String(count('skipped')),
              ended: String(ended),
            })}
          </p>
          <Link href="/reservations" className="text-sm font-medium text-primary hover:underline">
            {t('reservations.import.toList')}
          </Link>
        </div>
      )}
      {open.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="booking-import-open">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-medium text-destructive">
              {t('reservations.import.open', { count: String(open.length) })}
            </h2>
            <Button
              variant="outline"
              onClick={() =>
                downloadCsv(
                  t('reservations.import.openName'),
                  [...file.header, t('reservations.import.columns.reason')],
                  open.map((o) => [...file.header.map((_, i) => o.row.record[i] ?? ''), o.text]),
                )
              }
              data-testid="booking-import-open-download"
            >
              <Download aria-hidden />
              {t('reservations.import.openDownload')}
            </Button>
          </div>
          <RowList rows={open} />
        </section>
      )}
      {notes.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="booking-import-notes">
          <h2 className="font-medium">{t('reservations.import.leftOut')}</h2>
          <RowList rows={notes} />
        </section>
      )}
    </>
  );
}

function RowList({ rows }: { rows: readonly { row: CheckedRow; text: string }[] }) {
  const t = useT();
  return (
    <ul className="max-h-96 overflow-y-auto text-sm">
      {rows.map(({ row, text }) => (
        <li key={row.row}>
          {t('reservations.import.rowLine', {
            row: String(row.row),
            name: row.booking?.name ?? '–',
            text,
          })}
        </li>
      ))}
    </ul>
  );
}
