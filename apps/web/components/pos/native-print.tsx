'use client';

import { billPrinterFor, printerSettingsOf, type Printer as LocationPrinter } from '@durby/shared';
import { useEffect, useRef, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { loadBillLayout } from '../../lib/pos/api';
import { renderBillImage } from '../../lib/print/bill-image';
import { deviceBillPrinter, setDeviceBillPrinter } from '../../lib/print/device-printer';
import { nativePrinter, type NativePrintOutcome } from '../../lib/print/native';
import { nativePrintMessage, printBillNatively } from '../../lib/print/native-bill';
import { useResource } from '../../lib/use-resource';
import { Button } from '../ui/button';

/**
 * A bill printed by our Android app (ADR 0032): one job id per tap, kept for Retry. `choose`: the location has
 * several receipt printers and this device has no default yet (ADR 0033).
 */
export type NativeBillJob = {
  jobId: string;
  outcome: NativePrintOutcome | null;
  choose?: LocationPrinter[];
};

/**
 * What happened to the bill the app printed: printing, sent, or the failure with Retry (same job id, so a bill
 * that was sent never prints twice) and Print with Android (the print screen).
 */
export function NativePrintStatus({
  job,
  onRetry,
  onPrintScreen,
  onChoose,
}: {
  job: NativeBillJob | null;
  onRetry: () => void;
  onPrintScreen: () => void;
  onChoose: (printerId: string) => void;
}) {
  const t = useT();
  if (!job) return null;
  if (job.choose) {
    return (
      <div className="flex flex-col gap-2" data-testid="native-print-choose">
        <Notice text={t('pos.nativePrint.choosePrinter')} tone="info" />
        <div className="flex flex-wrap gap-2">
          {job.choose.map((p) => (
            <Button key={p.id} variant="outline" onClick={() => onChoose(p.id)}>
              {p.name}
            </Button>
          ))}
        </div>
      </div>
    );
  }
  if (!job.outcome) return <Notice text={t('pos.nativePrint.printing')} tone="info" />;
  const failed = job.outcome.state === 'failed';
  return (
    <div data-testid="native-print-status">
      <Notice text={t(nativePrintMessage(job.outcome.code))} tone={failed ? 'error' : 'info'} />
      {failed && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onRetry} data-testid="native-print-retry">
            {t('pos.nativePrint.retry')}
          </Button>
          <Button variant="ghost" onClick={onPrintScreen}>
            {t('pos.nativePrint.printWithAndroid')}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Printing what #print-root shows (a bill or a signed receipt) at the location's receipt printer through our Android
 * app (ADR 0032, 0033), the same way the order page prints its bills. `print` answers false outside the app: the
 * caller then prints with `window.print()` as before. If the printers can't be read, the failure shows with Retry
 * and Print with Android. In the app, `window.print()` goes to Android's print screen,
 * which most LAN thermal printers answer with blank paper.
 */
export function useNativeReceiptPrint(locationId: string | null, onPrintScreen: () => void) {
  const { store } = useAuth();
  const [layout] = useResource(locationId ? `bill-layout:${locationId}` : null, () =>
    loadBillLayout(store, locationId!),
  );
  const [job, setJob] = useState<NativeBillJob | null>(null);
  const busy = useRef(false);
  /** The element printed last, for Retry and a printer chosen afterwards. */
  const last = useRef<string | null>(null);
  /** A print asked for before the location's printers were read. */
  const waiting = useRef<{ selector: string; jobId: string; chosen?: string } | null>(null);

  const send = (selector: string, jobId: string, chosen?: string): boolean => {
    const printer = nativePrinter();
    if (!printer || !locationId) return false;
    if (busy.current) return true;
    // In the app but the printers aren't read yet: prints as soon as they are (below), never on the print screen.
    if (layout.status !== 'ready') {
      waiting.current = { selector, jobId, chosen };
      setJob({ jobId, outcome: null });
      return true;
    }
    last.current = selector;
    if (chosen) setDeviceBillPrinter(locationId, chosen);
    const target = billPrinterFor(layout.data.printerList, chosen ?? deviceBillPrinter(locationId));
    if (target.kind === 'choose') {
      setJob({ jobId, outcome: null, choose: target.options });
      return true;
    }
    const settings = target.kind === 'printer' ? printerSettingsOf(target.printer) : null;
    const element = document.querySelector<HTMLElement>(`#print-root ${selector}`);
    busy.current = true;
    setJob({ jobId, outcome: null });
    const done = element
      ? printBillNatively(printer, settings, element, jobId, renderBillImage)
      : Promise.resolve<NativePrintOutcome>({ state: 'failed', code: 'print.payload_invalid' });
    void done.then((outcome) => {
      busy.current = false;
      setJob({ jobId, outcome });
    });
    return true;
  };

  useEffect(() => {
    const next = waiting.current;
    if (!next || layout.status === 'loading') return;
    waiting.current = null;
    if (layout.status === 'ready') send(next.selector, next.jobId, next.chosen);
    else setJob({ jobId: next.jobId, outcome: { state: 'failed', code: 'print.no_printer' } });
    // `send` reads the layout just set; it changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  /** Prints `selector` inside #print-root through the app; false where there is no app. */
  const print = (selector: string): boolean => send(selector, crypto.randomUUID());

  const status = (
    <NativePrintStatus
      job={job}
      onRetry={() => job && last.current && send(last.current, job.jobId)}
      onPrintScreen={onPrintScreen}
      onChoose={(printerId) => job && last.current && send(last.current, job.jobId, printerId)}
    />
  );
  return { print, status, reset: () => setJob(null) };
}
