'use client';

import {
  BARCODE_PATTERN,
  type StockCount,
  type StockCountLine,
  type StockCountStatus,
  type Warehouse,
} from '@durby/shared';
import { ArrowLeft, Check, ClipboardList, Download } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useMemo, useRef, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { downloadCsv } from '../../lib/csv';
import { loadWarehouses } from '../../lib/inventory/api';
import { lookupBarcode } from '../../lib/inventory/barcode';
import {
  decideCount,
  loadCount,
  loadCounts,
  putCountLine,
  startCount,
} from '../../lib/inventory/counts-api';
import { ActionKey } from '../../lib/idempotency';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { cn } from '../../lib/utils';
import { Field } from '../form-dialog';
import { useMoney } from '../pos/money';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input } from '../ui/input';
import { ConfirmAction, Loaded } from '../users/common';
import { BarcodeScanButton } from './barcode-scanner';
import { InventorySubPage } from './sub-page';

const STATUS_LABEL = {
  open: 'inventory.counts.status.open',
  submitted: 'inventory.counts.status.submitted',
  approved: 'inventory.counts.status.approved',
  cancelled: 'inventory.counts.status.cancelled',
} as const satisfies Record<StockCountStatus, string>;

/** Quantities without trailing zeros: "7.000" → "7", "2.500" → "2.5". */
const qty = (value: string) => value.replace(/\.?0+$/, '') || '0';

/**
 * /inventory/counts (docs/modules/inventory.md → Stock counts): the counts of the warehouses the caller adjusts stock
 * in, newest first, and starting a new one for a warehouse (expected quantities are frozen then).
 */
export function StockCountsPage() {
  return (
    <InventorySubPage title="inventory.counts.title" description="inventory.counts.description">
      {({ organizationId, can }) => (
        <CountList organizationId={organizationId} canCount={can('inventory.stock.adjust')} />
      )}
    </InventorySubPage>
  );
}

function CountList({
  organizationId,
  canCount,
}: {
  organizationId: string | null;
  canCount: boolean;
}) {
  const t = useT();
  const { store } = useAuth();
  const router = useRouter();
  const action = useActionKey();
  const id = useId();
  const [counts, reload] = useResource(organizationId, () => loadCounts(store));
  const [warehouses] = useResource(organizationId, () => loadWarehouses(store));
  const [warehouseId, setWarehouseId] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const usable: Warehouse[] =
    warehouses.status === 'ready'
      ? warehouses.data.filter((w) => !w.isTransit && !w.archivedAt)
      : [];
  const chosen = warehouseId || usable[0]?.id || '';

  async function start() {
    if (!chosen) return;
    setBusy(true);
    setFailure(null);
    const r = await startCount(store, action, { warehouseId: chosen });
    setBusy(false);
    if (r.ok && r.data) router.push(`/inventory/counts/${r.data.id}`);
    else if (!r.ok) setFailure(t(errorLabel(r.code)));
  }

  return (
    <div className="flex flex-col gap-4">
      {canCount && (
        <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-end">
          <Field id={`${id}-wh`} label={t('inventory.counts.warehouse')} problem={null}>
            <select
              id={`${id}-wh`}
              className="h-10 rounded-md border border-input bg-card px-3 text-sm"
              value={chosen}
              onChange={(e) => setWarehouseId(e.target.value)}
              data-testid="count-warehouse"
            >
              {usable.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </Field>
          <Button onClick={() => void start()} disabled={busy || !chosen} data-testid="count-start">
            <ClipboardList aria-hidden />
            {t('inventory.counts.start')}
          </Button>
        </Card>
      )}
      {canCount && warehouses.status === 'ready' && usable.length === 0 && (
        <p className="text-sm text-muted-foreground" data-testid="count-no-warehouse">
          {t('inventory.counts.noWarehouse')}
        </p>
      )}
      <Notice text={failure} tone="error" />
      <Loaded resource={counts} reload={reload}>
        {(rows) =>
          rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('inventory.counts.none')}</p>
          ) : (
            <ul className="flex flex-col gap-2" data-testid="count-list">
              {rows.map((c) => (
                <li key={c.id}>
                  <Link
                    href={`/inventory/counts/${c.id}`}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-3 hover:bg-muted"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="font-medium">{c.number}</span>
                      <span className="truncate text-sm text-muted-foreground">
                        {c.warehouseName} · {new Date(c.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-sm text-muted-foreground">
                        {t('inventory.counts.progress', {
                          counted: c.countedCount,
                          total: c.lineCount,
                        })}
                      </span>
                      <Badge className={cn(c.status === 'open' && 'border-primary text-primary')}>
                        {t(STATUS_LABEL[c.status])}
                      </Badge>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </div>
  );
}

/**
 * /inventory/counts/<id>: while open, the count sheet (phone first; search, "not counted yet", packs + loose pieces;
 * each line saves when it is left; expected quantities stay hidden so they don't steer the count). Submitted: the
 * variance report with approve and cancel. Approved: the report and its adjustment.
 */
export function StockCountPage({ id }: { id: string }) {
  return (
    <InventorySubPage title="inventory.counts.title">
      {({ organizationId }) => <CountView id={id} organizationId={organizationId} />}
    </InventorySubPage>
  );
}

function CountView({ id, organizationId }: { id: string; organizationId: string | null }) {
  const t = useT();
  const { store } = useAuth();
  const [resource, reload] = useResource(`${organizationId}:${id}`, () => loadCount(store, id));
  // Fresh answers from line saves win over the loaded copy.
  const [latest, setLatest] = useState<StockCount | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <Link href="/inventory/counts" className="flex items-center gap-1 text-sm text-primary">
        <ArrowLeft aria-hidden className="size-4" />
        {t('inventory.counts.back')}
      </Link>
      <Loaded resource={resource} reload={reload}>
        {(loaded) => {
          const count = latest && latest.id === loaded.id ? latest : loaded;
          return (
            <>
              <header className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold">{count.number}</h2>
                <Badge className={cn(count.status === 'open' && 'border-primary text-primary')}>
                  {t(STATUS_LABEL[count.status])}
                </Badge>
                <span className="text-sm text-muted-foreground">
                  {count.warehouseName} ·{' '}
                  {t('inventory.counts.progress', {
                    counted: count.countedCount,
                    total: count.lineCount,
                  })}
                </span>
              </header>
              {count.status === 'open' ? (
                <Sheet count={count} onChange={setLatest} />
              ) : (
                <Report count={count} onChange={setLatest} />
              )}
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

function Sheet({ count, onChange }: { count: StockCount; onChange: (c: StockCount) => void }) {
  const t = useT();
  const { store } = useAuth();
  const [query, setQuery] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const keys = useRef(new Map<string, ActionKey>());
  const needle = query.trim().toLowerCase();
  const shown = count.lines.filter(
    (l) =>
      (!onlyOpen || l.counted === null) &&
      (needle === '' ||
        l.itemName.toLowerCase().includes(needle) ||
        (l.sku ?? '').toLowerCase().includes(needle)),
  );

  /** A scanned or typed barcode (ADR 0088): show the item's line and put the cursor in it (packs for a case). */
  async function find(code: string) {
    const r = await lookupBarcode(store, code);
    if (!r.ok) {
      setFailure(t(errorLabel(r.code)));
      return;
    }
    const line = count.lines.find((l) => l.itemId === r.data.itemId);
    if (!line) {
      setFailure(t('inventory.errors.stockCountLineNotFound'));
      return;
    }
    setFailure(null);
    setQuery('');
    setOnlyOpen(false);
    const target = r.data.case && line.packCount !== null ? 'packs' : 'qty';
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLInputElement>(
        `[data-count-input="${line.itemId}:${target}"]`,
      );
      input?.scrollIntoView?.({ block: 'center' });
      input?.focus();
    });
  }

  async function save(line: StockCountLine, packs: number | undefined, quantity: string | null) {
    let key = keys.current.get(line.itemId);
    if (!key) keys.current.set(line.itemId, (key = new ActionKey()));
    const r = await putCountLine(store, key, count.id, line.itemId, {
      quantity,
      ...(packs !== undefined && quantity !== null ? { packs } : {}),
    });
    if (r.ok && r.data) {
      setFailure(null);
      onChange(r.data);
    } else if (!r.ok) setFailure(t(errorLabel(r.code)));
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          type="search"
          placeholder={t('inventory.counts.search')}
          aria-label={t('inventory.counts.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // A hardware scanner types the code and Enter.
            if (e.key === 'Enter' && BARCODE_PATTERN.test(query.trim()) && shown.length === 0) {
              e.preventDefault();
              void find(query.trim());
            }
          }}
          data-testid="count-search"
        />
        <BarcodeScanButton onCode={(code) => void find(code)} />
        <label className="flex shrink-0 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={onlyOpen}
            onChange={(e) => setOnlyOpen(e.target.checked)}
          />
          {t('inventory.counts.onlyOpen')}
        </label>
      </div>
      <Notice text={failure} tone="error" />
      <ul className="flex flex-col gap-2" data-testid="count-sheet">
        {shown.map((line) => (
          <SheetLine key={line.itemId} line={line} save={save} />
        ))}
      </ul>
      <div className="sticky bottom-0 flex justify-end border-t border-border bg-background py-3">
        <ConfirmAction
          trigger={t('inventory.counts.submit')}
          title={t('inventory.counts.submit')}
          description={t('inventory.counts.submitConfirm', {
            open: count.lineCount - count.countedCount,
          })}
          confirm={t('inventory.counts.submit')}
          variant="default"
          testId="count-submit"
          run={() => decideCount(store, new ActionKey(), count.id, 'submit')}
          onDone={() => window.location.reload()}
        />
      </div>
    </div>
  );
}

function SheetLine({
  line,
  save,
}: {
  line: StockCountLine;
  save: (line: StockCountLine, packs: number | undefined, quantity: string | null) => Promise<void>;
}) {
  const t = useT();
  const id = useId();
  // A saved count shows split back into whole packs and the rest.
  const [packs, setPacks] = useState(() => splitPacks(line).packs);
  const [loose, setLoose] = useState(() => splitPacks(line).loose);
  const done = line.counted !== null;

  function commit() {
    const p = line.packCount !== null && packs.trim() !== '' ? Number(packs) : undefined;
    const l = loose.trim().replace(',', '.');
    if (l === '' && p === undefined) {
      if (line.counted !== null) void save(line, undefined, null);
      return;
    }
    if (
      (l !== '' && !/^\d{1,10}(\.\d{1,3})?$/.test(l)) ||
      (p !== undefined && !Number.isInteger(p))
    )
      return;
    void save(line, p, l === '' ? '0' : l);
  }

  return (
    <li
      className={cn(
        'flex flex-col gap-2 rounded-lg border border-border bg-card p-3 sm:flex-row sm:items-center',
        done && 'border-primary/40',
      )}
      data-testid={`count-line-${line.itemName}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {done && (
          <Check aria-label={t('inventory.counts.counted')} className="size-4 text-primary" />
        )}
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{line.itemName}</span>
          <span className="text-xs text-muted-foreground">
            {line.sku ? `${line.sku} · ` : ''}
            {done
              ? t('inventory.counts.countedAs', { quantity: qty(line.counted!), unit: line.unit })
              : ''}
          </span>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {line.packCount !== null && (
          <>
            <Input
              id={`${id}-packs`}
              inputMode="numeric"
              className="h-12 w-20 text-lg"
              aria-label={t('inventory.counts.packsOf', {
                count: line.packCount,
                item: line.itemName,
              })}
              placeholder={t('inventory.counts.packs', { count: line.packCount })}
              value={packs}
              data-count-input={`${line.itemId}:packs`}
              onChange={(e) => setPacks(e.target.value.replace(/\D/g, ''))}
              onBlur={commit}
            />
            <span aria-hidden>+</span>
          </>
        )}
        <Input
          id={`${id}-qty`}
          inputMode="decimal"
          className="h-12 w-28 text-lg"
          aria-label={t('inventory.counts.quantityOf', { item: line.itemName, unit: line.unit })}
          placeholder={line.unit}
          value={loose}
          data-count-input={`${line.itemId}:qty`}
          onChange={(e) => setLoose(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </div>
    </li>
  );
}

function Report({ count, onChange }: { count: StockCount; onChange: (c: StockCount) => void }) {
  const t = useT();
  const { store } = useAuth();
  const money = useMoney();
  const lines = useMemo(
    () =>
      [...count.lines].sort(
        (a, b) =>
          Math.abs(Number(b.differenceValue ?? 0)) - Math.abs(Number(a.differenceValue ?? 0)),
      ),
    [count.lines],
  );
  const uncounted = lines.filter((l) => l.counted === null).length;
  const header = [
    t('inventory.counts.item'),
    t('inventory.counts.expected'),
    t('inventory.counts.countedHeader'),
    t('inventory.counts.difference'),
    t('inventory.counts.value'),
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium" data-testid="count-total">
          {t('inventory.counts.total', { value: money(count.totalDifferenceValue) })}
        </p>
        <Button
          variant="outline"
          onClick={() =>
            downloadCsv(
              count.number,
              header,
              lines.map((l) => [
                l.itemName,
                qty(l.expected),
                l.counted === null ? '' : qty(l.counted),
                l.difference ?? '',
                l.differenceValue ?? '',
              ]),
            )
          }
        >
          <Download aria-hidden />
          {t('inventory.counts.export')}
        </Button>
      </div>
      {uncounted > 0 && count.status === 'submitted' && (
        <Notice text={t('inventory.counts.uncountedWarning', { count: uncounted })} tone="info" />
      )}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm" data-testid="count-report">
          <thead className="bg-muted text-left">
            <tr>
              {header.map((h, i) => (
                <th key={h} className={cn('px-3 py-2 font-medium', i > 0 && 'text-right')}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.itemId} className="border-t border-border">
                <td className="px-3 py-2">{l.itemName}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {qty(l.expected)} {l.unit}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {l.counted === null ? '–' : `${qty(l.counted)} ${l.unit}`}
                </td>
                <td
                  className={cn(
                    'px-3 py-2 text-right tabular-nums',
                    l.difference?.startsWith('-') && 'text-destructive',
                  )}
                >
                  {l.difference === null ? '–' : signed(l.difference)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {l.differenceValue === null ? '–' : money(l.differenceValue)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {count.status === 'approved' && count.adjustmentNumber && (
        <p className="text-sm">
          {t('inventory.counts.booked', { number: count.adjustmentNumber })}
        </p>
      )}
      {count.status === 'submitted' && (
        <div className="flex flex-wrap justify-end gap-2">
          <ConfirmAction
            trigger={t('inventory.counts.cancel')}
            title={t('inventory.counts.cancel')}
            description={t('inventory.counts.cancelConfirm')}
            confirm={t('inventory.counts.cancel')}
            testId="count-cancel"
            run={() => decideCount(store, new ActionKey(), count.id, 'cancel')}
            onDone={() => window.location.reload()}
          />
          <ConfirmAction
            trigger={t('inventory.counts.approve')}
            title={t('inventory.counts.approve')}
            description={t('inventory.counts.approveConfirm')}
            confirm={t('inventory.counts.approve')}
            variant="default"
            testId="count-approve"
            run={async () => {
              const r = await decideCount(store, new ActionKey(), count.id, 'approve');
              if (r.ok && r.data) onChange(r.data);
              return r;
            }}
            onDone={() => undefined}
          />
        </div>
      )}
    </div>
  );
}

/** A counted line as whole packs and loose pieces (packs only where the line counts them). */
function splitPacks(line: StockCountLine): { packs: string; loose: string } {
  if (line.counted === null) return { packs: '', loose: '' };
  const counted = Number(line.counted);
  if (line.packCount === null || !Number.isInteger(counted)) {
    return { packs: '', loose: qty(line.counted) };
  }
  const whole = Math.floor(counted / line.packCount);
  return { packs: whole > 0 ? String(whole) : '', loose: String(counted - whole * line.packCount) };
}

/** "-3.000" → "−3", "2.500" → "+2.5". */
function signed(value: string): string {
  return value.startsWith('-') ? `−${qty(value.slice(1))}` : `+${qty(value)}`;
}
