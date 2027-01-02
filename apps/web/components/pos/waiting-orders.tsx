'use client';

import { useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { newIdempotencyKey } from '../../lib/idempotency';
import { type DevicePrinterState, withPrinter } from '../../lib/offline/device-tickets';
import { canPrintHere, printFromDevice } from '../../lib/offline/print-from-device';
import { canDelete, deliver, needsAttention, orderQueue, ownerOf } from '../../lib/offline/queue';
import type { QueuedOrder } from '../../lib/offline/queue-db';
import { useOrderQueue, useOwnerKey } from '../../lib/offline/use-order-queue';
import { useNow } from '../../lib/pos/use-now';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { ConfirmAction } from '../users/common';
import { useMoney } from './money';

/** A table's orders that are only on this device (docs/modules/pos.md → Offline orders, ADR 0098). */
export function WaitingOrders({
  tableId,
  onEdit,
}: {
  tableId: string;
  onEdit: (order: QueuedOrder) => void;
}) {
  const t = useT();
  const { own } = useOrderQueue();
  const orders = own.filter((o) => o.tableId === tableId);
  if (orders.length === 0) return null;
  return (
    <Card className="flex flex-col gap-3 border-primary p-4" data-testid="waiting-orders">
      <h2 className="text-sm font-semibold">{t('pos.offline.title')}</h2>
      <p className="text-sm">
        {t(
          orders.every((o) => o.devicePrint)
            ? 'pos.offline.printedHere'
            : 'pos.offline.tellKitchen',
        )}
      </p>
      {orders.map((order) => (
        <WaitingOrder key={order.id} order={order} onEdit={onEdit} />
      ))}
    </Card>
  );
}

function WaitingOrder({
  order,
  onEdit,
}: {
  order: QueuedOrder;
  onEdit: (order: QueuedOrder) => void;
}) {
  const t = useT();
  const money = useMoney();
  const { store } = useAuth();
  const now = useNow(30_000);
  const [failed, setFailed] = useState(false);
  const owner = useOwnerKey();
  const stuck = needsAttention(order, now);
  const printedAny =
    order.devicePrint?.tickets.some((x) =>
      x.printers.some((p) => p.state === 'sent' || p.state === 'unsure'),
    ) ?? false;

  async function sendAgain() {
    const queue = orderQueue();
    const owner = ownerOf(store.get());
    if (!queue || !owner) return;
    setFailed(false);
    try {
      await queue.retry(order.id, newIdempotencyKey());
      await queue.flush(
        owner,
        (o) => deliver(store, o),
        () => ownerOf(store.get()),
      );
    } catch {
      setFailed(true);
    }
  }

  return (
    <div
      className="flex flex-col gap-2 border-t border-border pt-3 first-of-type:border-0"
      data-testid="waiting-order"
    >
      <ul className="flex flex-col gap-1 text-sm">
        {order.lines.map((line, i) => (
          // A dish can be on several lines (one per note and seat); the saved lines never change.
          <li key={i}>
            {t('pos.order.lineQuantity', {
              quantity: String(line.quantity),
              name: line.product.name,
            })}
            {line.note && <span className="block text-muted-foreground">{line.note}</span>}
          </li>
        ))}
      </ul>
      <p className="text-sm font-semibold tabular-nums">{money(order.total)}</p>
      {stuck && (
        <Notice
          text={order.refused ? t(errorLabel(order.refused)) : t('pos.offline.old')}
          tone="error"
        />
      )}
      {order.devicePrint && (
        <ul className="flex flex-col gap-1 text-sm" data-testid="waiting-device-print">
          {order.devicePrint.tickets.flatMap((ticket) =>
            ticket.printers.map((p) => (
              <DevicePrintRow
                key={`${ticket.station}|${p.printerId}`}
                station={t(`pos.station.${ticket.station}`)}
                printer={p}
                onReprint={() =>
                  void orderQueue()
                    ?.updateDevicePrint(
                      order.id,
                      (print) =>
                        print &&
                        withPrinter(print, ticket.station, p.printerId, {
                          state: 'due',
                          code: null,
                        }),
                    )
                    .catch(() => setFailed(true))
                }
              />
            )),
          )}
        </ul>
      )}
      {order.refused && printedAny && (
        <Notice text={t('pos.offline.printedRefused')} tone="error" />
      )}
      <Notice text={failed ? t('pos.offline.notSaved') : null} tone="error" />
      {canPrintHere(order, owner) && (
        <p className="text-sm text-muted-foreground">{t('pos.offline.printHereWarning')}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {canPrintHere(order, owner) && (
          <Button
            variant="outline"
            className="min-h-11"
            data-testid="waiting-print-here"
            onClick={() => {
              const queue = orderQueue();
              if (!queue) return;
              void printFromDevice(queue, order.id, order.lines, order.locationId, owner).then(
                (started) => setFailed(!started),
              );
            }}
          >
            {t('pos.offline.printHere')}
          </Button>
        )}
        {stuck && (
          <Button className="min-h-11" onClick={() => void sendAgain()} data-testid="waiting-send">
            {t('pos.offline.sendAgain')}
          </Button>
        )}
        {order.refused && (
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => onEdit(order)}
            data-testid="waiting-edit"
          >
            {t('pos.offline.edit')}
          </Button>
        )}
        {canDelete(order, now) && (
          <ConfirmAction
            testId="waiting-delete"
            trigger={t('pos.offline.delete')}
            title={t('pos.offline.deleteTitle')}
            description={t('pos.offline.deleteDescription')}
            confirm={t('pos.offline.delete')}
            run={async () => {
              const removed = await orderQueue()
                ?.remove(order.id)
                .catch(() => false);
              return removed ? { ok: true, data: null } : { ok: false, code: 'unknown' };
            }}
            onDone={() => undefined}
          />
        )}
      </div>
    </div>
  );
}

/** One printer of a ticket this device prints: its state, and Reprint once it didn't or may not have printed. */
function DevicePrintRow({
  station,
  printer,
  onReprint,
}: {
  station: string;
  printer: DevicePrinterState;
  onReprint: () => void;
}) {
  const t = useT();
  const values = { station, printer: printer.name };
  const text =
    printer.state === 'sent'
      ? t('pos.offline.printed', values)
      : printer.state === 'unsure'
        ? t('pos.offline.mayHavePrinted', values)
        : printer.state === 'failed'
          ? t('pos.offline.notPrinted', values)
          : t('pos.offline.printing', values);
  const reprint = printer.state === 'unsure' || printer.state === 'failed';
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-2"
      data-testid="device-print-row"
      data-state={printer.state}
    >
      <span className={reprint ? 'font-semibold text-destructive' : undefined}>{text}</span>
      {reprint && (
        <Button
          variant="outline"
          className="min-h-11"
          onClick={onReprint}
          data-testid="device-reprint"
        >
          {t('pos.offline.reprint')}
        </Button>
      )}
    </li>
  );
}
