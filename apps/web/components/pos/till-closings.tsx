'use client';

import type { Closing } from '@durby/shared';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { closeDay, loadClosings } from '../../lib/fiscal/api';
import { printAs } from '../../lib/pos/print';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { FormDialog } from '../form-dialog';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Loaded } from '../users/common';
import { ClosingReceipt } from './closing-receipt';
import { PrintRoot } from './kitchen-ticket';
import { useMoney } from './money';

/** Prints a Z-Bon on the roll. */
function useClosingPrinter() {
  const { session } = useAuth();
  const [job, setJob] = useState<{ closing: Closing; seq: number } | null>(null);
  const organizationName =
    session?.organizations.find((o) => o.id === session.activeOrganizationId)?.name ?? '';
  useEffect(() => {
    if (job) printAs(organizationName);
  }, [job, organizationName]);
  const print = (closing: Closing) => setJob((prev) => ({ closing, seq: (prev?.seq ?? 0) + 1 }));
  const root = job && (
    <PrintRoot>
      <div key={job.seq} data-testid="printed-closing">
        <ClosingReceipt closing={job.closing} />
      </div>
    </PrintRoot>
  );
  return { print, root };
}

/**
 * "Close day" at the counter (ADR 0092): the till's Kassenabschluss over everything since the last one; the Z-Bon
 * prints at once and the closing goes to fiskaly DSFinV-K.
 */
export function CloseDayDialog({
  locationId,
  onClosed,
}: {
  locationId: string;
  onClosed?: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const { print, root } = useClosingPrinter();
  const closed = useRef<Closing | null>(null);
  return (
    <>
      <FormDialog
        trigger={t('fiscal.closing.open')}
        triggerVariant="outline"
        testId="till-close-day"
        title={t('fiscal.closing.confirmTitle')}
        submitLabel={t('fiscal.closing.submit')}
        onOpen={() => {
          closed.current = null;
        }}
        submit={() =>
          closeDay(store, action, locationId).then((r) => {
            if (r.ok && r.data) closed.current = r.data;
            return r;
          })
        }
        onDone={() => {
          if (closed.current) print(closed.current);
          onClosed?.();
        }}
      >
        <p className="text-sm text-muted-foreground">{t('fiscal.closing.confirmText')}</p>
      </FormDialog>
      {root}
    </>
  );
}

/** The till's closings, newest first, to reprint a Z-Bon. */
export function TillClosings({ locationId }: { locationId: string }) {
  const t = useT();
  const money = useMoney();
  const { store } = useAuth();
  const [closings, reload] = useResource(`closings:${locationId}`, () =>
    loadClosings(store, locationId),
  );
  const { print, root } = useClosingPrinter();
  return (
    <>
      <Loaded resource={closings} reload={reload}>
        {(list) =>
          list.length === 0 ? (
            <Card className="px-6 py-10 text-center text-muted-foreground">
              {t('fiscal.closing.empty')}
            </Card>
          ) : (
            <Card className="divide-y divide-border p-0" data-testid="till-closings">
              {list.map((c) => (
                <div
                  key={c.id}
                  className="flex flex-wrap items-center gap-3 px-4 py-3"
                  data-testid="till-closing"
                >
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {t('fiscal.closing.title', { number: c.number })}
                      {c.state !== 'uploaded' && (
                        <Badge
                          className={
                            c.state === 'failed'
                              ? 'bg-destructive text-primary-foreground'
                              : 'border border-border bg-transparent text-foreground'
                          }
                        >
                          {t(`fiscal.closing.state.${c.state}`)}
                        </Badge>
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {c.businessDate}
                      {c.lastError ? ` · ${c.lastError}` : ''}
                    </span>
                  </div>
                  <span className="tabular-nums">{money(c.totals.gross)}</span>
                  <Button
                    variant="outline"
                    onClick={() => print(c)}
                    data-testid="till-closing-print"
                  >
                    {t('fiscal.pay.print')}
                  </Button>
                </div>
              ))}
            </Card>
          )
        }
      </Loaded>
      {root}
    </>
  );
}
