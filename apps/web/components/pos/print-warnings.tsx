'use client';

import type { LabelKey } from '@durby/i18n';
import { type PrepStation, PRINT_JOB_POLL_MS, type PrintJobStatusResponse } from '@durby/shared';
import { ChevronDown, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { loadPrintStatus, reprintPrintJob } from '../../lib/pos/print-jobs';
import { ActionKey } from '../../lib/idempotency';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';

/** How often the warnings are read again. */
const REFRESH_MS = 10_000;
/** A till that polled within this long counts as printing (it polls every PRINT_JOB_POLL_MS). */
const TILL_ALIVE_MS = Math.max(30_000, PRINT_JOB_POLL_MS * 10);

const REASONS: Record<string, LabelKey> = {
  'print.printer_unreachable': 'pos.printWarnings.reasonUnreachable',
  'print.paper_out': 'pos.printWarnings.reasonPaperOut',
  'print.cover_open': 'pos.printWarnings.reasonCoverOpen',
};

/** A location's warnings, with the moment they were read: "is a till printing" is judged then, not while rendering. */
type Status = PrintJobStatusResponse & { readAt: number; of: string };

/**
 * What isn't printing at a location (ADR 0033 §12): jobs waiting without a till, printers being retried, and jobs a
 * person has to look at, with Reprint. One line that opens the details; on a station's screen (`station`), with only
 * its own tickets and its own permission, they start open. Renders nothing while all is well, or where the member can't
 * read it.
 */
export function PrintWarnings({
  locationId,
  station,
  canReprint,
}: {
  locationId: string;
  station?: PrepStation;
  canReprint: boolean;
}) {
  const t = useT();
  const { store } = useAuth();
  const details = useId();
  const of = `${locationId}:${station ?? ''}`;
  const [status, setStatus] = useState<Status | null>(null);
  const [open, setOpen] = useState(station !== undefined);
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let stopped = false;
    const read = async () => {
      if (document.hidden) return;
      const result = await loadPrintStatus(store, locationId, station);
      // A read that failed keeps the last warnings, so they don't come and go with the connection.
      if (!stopped && result.ok) setStatus({ ...result.data, readAt: Date.now(), of });
    };
    void read();
    const timer = setInterval(() => void read(), REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [store, locationId, station, of, tick]);

  // Another location's warnings never show here.
  if (!status || status.of !== of) return null;
  const { waiting, retrying, attention } = status;
  if (waiting.count === 0 && retrying.length === 0 && attention.length === 0) return null;

  const seen = status.tillSeenAt ? Date.parse(status.tillSeenAt) : null;
  const tillAlive = seen !== null && status.readAt - seen < TILL_ALIVE_MS;
  const time = (iso: number) =>
    new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(iso));

  async function reprint(id: string) {
    setError(null);
    setSending((ids) => new Set(ids).add(id));
    const result = await reprintPrintJob(store, new ActionKey(), id, station);
    if (result.ok) {
      // Queued again: off the list at once, so a second tap can't print it twice.
      setStatus((s) => s && { ...s, attention: s.attention.filter((job) => job.id !== id) });
    } else setError(t(errorLabel(result.code)));
    setSending((ids) => new Set([...ids].filter((x) => x !== id)));
    setTick((n) => n + 1);
  }

  const count = String(waiting.count);
  const waitingText =
    waiting.count === 0
      ? null
      : tillAlive
        ? t('pos.printWarnings.waiting', { count })
        : status.tillSignedOut
          ? t('pos.printWarnings.tillSignedOut', { count })
          : seen === null
            ? t('pos.printWarnings.noTill', { count })
            : t('pos.printWarnings.noTillSince', { count, time: time(seen) });
  const printers = retrying.map((r) => ({
    key: `${r.printerId}:${r.lastCode}`,
    args: {
      printer: r.printerName,
      reason: t(REASONS[r.lastCode] ?? 'pos.printWarnings.reasonOther'),
    },
  }));
  const urgent = attention.length > 0 || printers.length > 0 || !tillAlive;
  const tone = urgent && 'text-destructive';

  const lines = [
    ...(waitingText ? [{ key: 'waiting', text: waitingText, red: !tillAlive }] : []),
    ...printers.map((p) => ({
      key: p.key,
      text: t('pos.printWarnings.retrying', p.args),
      red: true,
    })),
  ];
  // One line says it all: nothing to open.
  const single = attention.length === 0 && lines.length === 1;
  const summary = [
    ...(attention.length > 0
      ? [t('pos.printWarnings.toCheck', { count: String(attention.length) })]
      : []),
    ...printers.map((p) => t('pos.printWarnings.printer', p.args)),
    ...(waitingText ? [waitingText] : []),
  ].join(' · ');

  return (
    <div
      className="rounded-lg border border-border bg-card text-sm"
      data-testid="print-warnings"
      role="status"
    >
      {single ? (
        <p className={cn('flex items-center gap-2 px-3 py-2.5', tone)}>
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          {lines[0]!.text}
        </p>
      ) : (
        <button
          type="button"
          className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-muted focus-visible:outline-2"
          aria-expanded={open}
          aria-controls={details}
          onClick={() => setOpen((x) => !x)}
          data-testid="print-warnings-toggle"
        >
          <TriangleAlert aria-hidden className={cn('size-4 shrink-0', tone)} />
          <span className={cn('line-clamp-2 min-w-0 flex-1 font-medium', tone)}>{summary}</span>
          <ChevronDown
            aria-hidden
            className={cn(
              'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
              open && 'rotate-180',
            )}
          />
        </button>
      )}
      {!single && open && (
        <div
          id={details}
          className="flex max-h-[40dvh] flex-col gap-2 overflow-y-auto border-t border-border px-3 py-2"
          data-testid="print-warnings-details"
        >
          {lines.map((line) => (
            <p key={line.key} className={cn(line.red && 'text-destructive')}>
              {line.text}
            </p>
          ))}
          {attention.length > 0 && (
            <div className="flex flex-col" data-testid="print-attention">
              <p className="font-semibold">{t('pos.printWarnings.attention')}</p>
              <ul className="divide-y divide-border">
                {attention.map((job) => {
                  const args = { printer: job.printerName, order: job.orderNumber };
                  return (
                    <li key={job.id} className="flex items-center gap-3 py-1.5">
                      <span className="min-w-0 flex-1 break-words">
                        {job.expired
                          ? t('pos.printWarnings.expired', args)
                          : job.status === 'failed'
                            ? t('pos.printWarnings.failed', args)
                            : t('pos.printWarnings.maybePrinted', args)}
                      </span>
                      {canReprint && (
                        <Button
                          variant="outline"
                          className="px-3"
                          disabled={sending.has(job.id)}
                          onClick={() => void reprint(job.id)}
                          data-testid="print-reprint"
                        >
                          {t('pos.printWarnings.reprint')}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="border-t border-border px-3 py-2 text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
