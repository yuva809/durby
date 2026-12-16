'use client';

import { CloudOff } from 'lucide-react';
import Link from 'next/link';
import { useT } from '../../app/labels-provider';
import { useOffline } from '../../lib/offline/connection';
import { needsAttention, orderQueue } from '../../lib/offline/queue';
import { useOrderQueue } from '../../lib/offline/use-order-queue';
import { stayWithin } from '../../lib/pos/stay';
import { useNow } from '../../lib/pos/use-now';
import { Button } from '../ui/button';
import { MoneyProvider, useMoney } from './money';

/** Above the floor and the tables: no connection, what waits on this device and what became of it (ADR 0098). */
export function OfflineBar() {
  const offline = useOffline();
  const { own, others, arrivals } = useOrderQueue();
  if (!offline && own.length === 0 && others === 0 && arrivals.length === 0) return null;
  return (
    <MoneyProvider>
      <Bar />
    </MoneyProvider>
  );
}

function Bar() {
  const t = useT();
  const money = useMoney();
  const now = useNow(30_000);
  const offline = useOffline();
  const { own, others, arrivals } = useOrderQueue();
  const stuck = own.filter((o) => needsAttention(o, now));
  const waiting = own.length - stuck.length;
  const tables = new Map(stuck.map((o) => [o.tableId, o.tableName]));
  const link = (tableId: string, label: string) => (
    <Link
      key={tableId}
      href={`/service/${tableId}`}
      onClick={stayWithin(`/service/${tableId}`)}
      className="font-semibold text-foreground underline"
    >
      {label}
    </Link>
  );

  return (
    <div
      role="status"
      className="mb-4 flex flex-col gap-2 rounded-lg border border-border bg-accent p-3 text-sm text-accent-foreground"
      data-testid="offline-bar"
    >
      {offline && (
        <p className="flex items-center gap-2 font-semibold">
          <CloudOff aria-hidden className="size-4 shrink-0" />
          {t('pos.offline.offline')}
        </p>
      )}
      {waiting > 0 && (
        <p>
          {t(offline ? 'pos.offline.waiting' : 'pos.offline.sending', { count: String(waiting) })}
        </p>
      )}
      {stuck.length > 0 && (
        <p className="flex flex-wrap gap-2">
          <span>{t('pos.offline.attention', { count: String(stuck.length) })}</span>
          {[...tables].map(([id, name]) => link(id, t('pos.ticket.table', { table: name })))}
        </p>
      )}
      {others > 0 && <p>{t('pos.offline.others', { count: String(others) })}</p>}
      {arrivals.map((a) => (
        <div
          key={a.id}
          className="flex flex-wrap items-center justify-between gap-2"
          data-testid="offline-arrival"
        >
          <p className="flex flex-wrap gap-x-2">
            {link(a.tableId, t('pos.ticket.table', { table: a.tableName }))}
            <span>{t('pos.offline.arrived')}</span>
            {a.needsPrint && <span>{t('pos.offline.printNeeded')}</span>}
            {a.charged !== null && (
              <span className="font-semibold">
                {t('pos.offline.priceChanged', {
                  shown: money(a.shown),
                  charged: money(a.charged),
                })}
              </span>
            )}
          </p>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => orderQueue()?.dismiss(a.id)}
          >
            {t('pos.offline.dismiss')}
          </Button>
        </div>
      ))}
    </div>
  );
}
