'use client';

import {
  type ExpiryOptions,
  type PermissionKey,
  type ProductCategory,
  STOCK_LOT_LIST_LIMIT,
  type StockLot,
  type UndatedStock,
} from '@durby/shared';
import { useId, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { loadStockCategories, loadStockItems } from '../../lib/inventory/api';
import { isExpired } from '../../lib/inventory/expiry';
import { type ExportTable, expiryTable } from '../../lib/inventory/export';
import { isQuantity, shortQuantity } from '../../lib/inventory/format';
import {
  type ExpiryLine,
  loadExpiryOptions,
  loadLots,
  loadUndated,
  setExpiry,
  trackLots,
} from '../../lib/inventory/lots-api';
import { categoryPath } from '../../lib/inventory/overview';
import { useActionKey } from '../../lib/use-action-key';
import { useResource } from '../../lib/use-resource';
import { cn } from '../../lib/utils';
import { Field, FormDialog } from '../form-dialog';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { Loaded } from '../users/common';
import { ExpiryDate } from './expiry-date';
import { ExpiryFields } from './expiry-fields';
import { ExportMenu } from './export-menu';
import { InventorySubPage } from './sub-page';

/** Days ahead to look besides the organization's own (inventory.expiryAlertDays). */
const WINDOWS = [7, 14, 30];
/** Rows with inputs shown at once: hundreds of them make a phone slow. */
const PAGE = 50;

type View = number | 'all' | 'undated';

/**
 * /inventory/lots, "Best-before dates" (docs/modules/inventory.md → Best-before dates, ADR 0089, 0110): what expires
 * within some days or all, earliest first, past dates in red, each date correctable; stock without a date, to enter the
 * dates; and lot tracking for many items at once.
 */
export function LotsPage() {
  return (
    <InventorySubPage title="inventory.lots.title" description="inventory.lots.description">
      {({ organizationId, can }) => <Lots organizationId={organizationId} can={can} />}
    </InventorySubPage>
  );
}

function Lots({
  organizationId,
  can,
}: {
  organizationId: string | null;
  can: (key: PermissionKey) => boolean;
}) {
  const { store } = useAuth();
  const [options] = useResource(`${organizationId}:expiry-options`, () => loadExpiryOptions(store));
  if (options.status === 'loading') return null;
  // Without an answer the page still works, with the setting's default.
  const ready: ExpiryOptions =
    options.status === 'ready' ? options.data : { trackLotsByDefault: false, alertDays: 14 };
  return <LotViews organizationId={organizationId} can={can} alertDays={ready.alertDays} />;
}

function LotViews({
  organizationId,
  can,
  alertDays,
}: {
  organizationId: string | null;
  can: (key: PermissionKey) => boolean;
  alertDays: number;
}) {
  const t = useT();
  const [view, setView] = useState<View>(alertDays);
  // After tracking lots for many items the lists are read again.
  const [version, setVersion] = useState(0);
  const days = [...new Set([...WINDOWS, alertDays])].sort((a, b) => a - b);
  const views: [View, string][] = [
    ...days.map((d): [View, string] => [d, t('inventory.lots.days', { count: String(d) })]),
    ['all', t('inventory.lots.all')],
    ['undated', t('inventory.expiry.undatedTab')],
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label={t('inventory.lots.within')} className="flex flex-wrap gap-2">
          {views.map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={cn(
                'min-h-9 rounded-full border border-border px-3 py-1 text-sm',
                view === v ? 'border-primary bg-primary text-primary-foreground' : 'bg-card',
              )}
              data-testid={`lots-window-${v}`}
            >
              {label}
            </button>
          ))}
        </div>
        {can('inventory.items.edit') && <TrackMany onDone={() => setVersion((v) => v + 1)} />}
      </div>
      {view === 'undated' ? (
        <Undated
          key={version}
          organizationId={organizationId}
          edits={can('inventory.stock.adjust')}
        />
      ) : (
        <Dated
          key={version}
          organizationId={organizationId}
          days={view === 'all' ? null : view}
          edits={can('inventory.stock.adjust')}
        />
      )}
    </div>
  );
}

/** Downloads the list as shown: the days chosen, or what a search finds. */
function ExpiryExport({
  table,
  filters,
  disabled = false,
}: {
  table: () => ExportTable;
  filters: string[];
  disabled?: boolean;
}) {
  const t = useT();
  return (
    <ExportMenu
      table={table}
      fileName={t('inventory.expiry.exportFile')}
      sheet={t('inventory.lots.title')}
      title={t('inventory.lots.title')}
      filters={() => filters}
      disabled={disabled}
      testId="lots-export"
    />
  );
}

function Dated({
  organizationId,
  days,
  edits,
}: {
  organizationId: string | null;
  days: number | null;
  edits: boolean;
}) {
  const t = useT();
  const { store } = useAuth();
  const [resource, reload] = useResource(`${organizationId}:${days}`, () =>
    loadLots(store, days === null ? {} : { expiringWithinDays: days }),
  );
  const [shown, setShown] = useState(PAGE);
  return (
    <Loaded resource={resource} reload={reload}>
      {(rows) =>
        rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('inventory.lots.none')}</p>
        ) : (
          <div className="flex flex-col gap-4">
            <ExpiryExport
              table={() => expiryTable(rows, { t })}
              filters={[
                days === null
                  ? t('inventory.lots.all')
                  : t('inventory.overview.exportFilter', {
                      name: t('inventory.lots.within'),
                      value: t('inventory.lots.days', { count: String(days) }),
                    }),
              ]}
            />
            <Notice
              text={
                rows.length >= STOCK_LOT_LIST_LIMIT
                  ? t('inventory.expiry.limited', { count: String(STOCK_LOT_LIST_LIMIT) })
                  : null
              }
              tone="info"
            />
            {/* A list on phones, a table from md up: the date and its button stay on the screen. */}
            <Card className="overflow-x-auto p-0">
              <table className="block w-full text-sm md:table" data-testid="lots-table">
                <thead className="hidden bg-muted text-left text-muted-foreground md:table-header-group">
                  <tr>
                    <th className="px-4 py-2 font-medium">{t('inventory.lots.item')}</th>
                    <th className="px-4 py-2 font-medium">{t('inventory.lots.bestBefore')}</th>
                    <th className="px-4 py-2 text-right font-medium">
                      {t('inventory.lots.quantity')}
                    </th>
                    <th className="px-4 py-2 font-medium">{t('inventory.lots.lotNumber')}</th>
                    <th className="px-4 py-2 font-medium">{t('inventory.lots.warehouse')}</th>
                    {edits && <th className="px-4 py-2" />}
                  </tr>
                </thead>
                <tbody className="block divide-y md:table-row-group">
                  {rows.slice(0, shown).map((l) => (
                    <tr
                      key={`${l.warehouseId}:${l.id}`}
                      className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 md:table-row md:p-0"
                      data-testid="lots-row"
                    >
                      <td className="w-full font-medium break-words md:w-auto md:px-4 md:py-2">
                        {l.itemName}
                      </td>
                      <td className="whitespace-nowrap md:px-4 md:py-2">
                        {l.expiresOn === null ? (
                          <span className="text-muted-foreground">
                            {t('inventory.lots.noDate')}
                          </span>
                        ) : (
                          <span className="flex flex-col">
                            <span>
                              <ExpiryDate value={l.expiresOn} />
                              {isExpired(l.expiresOn) && (
                                <span aria-hidden className="text-destructive">
                                  {` · ${t('inventory.lots.expired')}`}
                                </span>
                              )}
                            </span>
                            {!l.tracksLots && (
                              <span className="text-xs text-muted-foreground">
                                {t('inventory.expiry.earliestOnly')}
                              </span>
                            )}
                          </span>
                        )}
                      </td>
                      <td className="tabular-nums md:px-4 md:py-2 md:text-right">
                        {shortQuantity(l.quantity)} {t(`inventory.units.${l.unit}`)}
                      </td>
                      <td className="text-muted-foreground md:px-4 md:py-2">
                        {l.lotNumber ?? '–'}
                      </td>
                      <td className="text-muted-foreground md:px-4 md:py-2">{l.warehouseName}</td>
                      {edits && (
                        <td className="ml-auto md:px-4 md:py-2 md:text-right">
                          <ChangeDate lot={l} onDone={reload} />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            {rows.length > shown && (
              <Button
                variant="outline"
                onClick={() => setShown((n) => n + PAGE)}
                data-testid="lots-more"
              >
                {t('inventory.expiry.more', { count: String(rows.length - shown) })}
              </Button>
            )}
          </div>
        )
      }
    </Loaded>
  );
}

/** Corrects one lot's date and number, or the date of an item without lots. */
function ChangeDate({ lot, onDone }: { lot: StockLot; onDone: () => void }) {
  const t = useT();
  const id = useId();
  const { store } = useAuth();
  const action = useActionKey();
  const [expiresOn, setExpiresOn] = useState('');
  const [lotNumber, setLotNumber] = useState('');
  const [checked, setChecked] = useState(false);
  return (
    <FormDialog
      trigger={t('inventory.expiry.change')}
      triggerVariant="outline"
      testId="lot-change"
      title={t('inventory.expiry.changeTitle', { name: lot.itemName })}
      onOpen={() => {
        setExpiresOn(lot.expiresOn ?? '');
        setLotNumber(lot.lotNumber ?? '');
        setChecked(false);
      }}
      submit={() => {
        setChecked(true);
        if (expiresOn === '') return null;
        return setExpiry(store, action, [
          {
            warehouseId: lot.warehouseId,
            itemId: lot.itemId,
            expiresOn,
            ...(lot.tracksLots ? { lotId: lot.id } : {}),
            ...(lot.tracksLots && lotNumber.trim() ? { lotNumber: lotNumber.trim() } : {}),
          },
        ]);
      }}
      onDone={onDone}
    >
      <ExpiryFields
        id={id}
        expiresOn={expiresOn}
        onExpiresOn={setExpiresOn}
        lotNumber={lot.tracksLots ? lotNumber : null}
        onLotNumber={setLotNumber}
        missing={checked && expiresOn === ''}
      />
    </FormDialog>
  );
}

interface Draft {
  expiresOn: string;
  lotNumber: string;
  quantity: string;
}
const EMPTY: Draft = { expiresOn: '', lotNumber: '', quantity: '' };
const keyOf = (r: { warehouseId: string; itemId: string }) => `${r.warehouseId}:${r.itemId}`;

/** Part of what has no date: a quantity above 0 and not more than there is. */
const quantityBad = (row: UndatedStock, draft: Draft) => {
  const text = draft.quantity.trim().replace(',', '.');
  return text !== '' && (!isQuantity(text) || Number(text) > Number(row.quantity));
};

/** Stock without a date as a list to fill in: date, and with lots the number and how much has that date. */
function Undated({ organizationId, edits }: { organizationId: string | null; edits: boolean }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const [resource, reload] = useResource(`${organizationId}:undated`, () => loadUndated(store));
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(0);

  async function save(rows: readonly UndatedStock[]) {
    const lines = rows.flatMap((r): ExpiryLine[] => {
      const d = drafts[keyOf(r)];
      if (!d?.expiresOn) return [];
      return [
        {
          warehouseId: r.warehouseId,
          itemId: r.itemId,
          expiresOn: d.expiresOn,
          ...(r.tracksLots && d.lotNumber.trim() ? { lotNumber: d.lotNumber.trim() } : {}),
          ...(r.tracksLots && d.quantity.trim()
            ? { quantity: d.quantity.trim().replace(',', '.') }
            : {}),
        },
      ];
    });
    setBusy(true);
    setError(null);
    setSaved(0);
    const result = await setExpiry(store, action, lines, (done) => {
      setSaved((n) => n + done.length);
      setDrafts((all) => {
        const next = { ...all };
        for (const line of done) delete next[keyOf(line)];
        return next;
      });
    });
    setBusy(false);
    if (!result.ok) setError(t(errorLabel(result.code)));
    reload();
  }

  return (
    <div className="flex flex-col gap-4">
      <Notice
        text={saved > 0 ? t('inventory.expiry.saved', { count: String(saved) }) : null}
        tone="info"
      />
      <Loaded resource={resource} reload={reload}>
        {(rows) => {
          if (rows.length === 0) {
            return (
              <p className="text-sm text-muted-foreground">{t('inventory.expiry.undatedNone')}</p>
            );
          }
          const needle = query.trim().toLowerCase();
          const found = rows.filter(
            (r) =>
              r.itemName.toLowerCase().includes(needle) ||
              (r.sku ?? '').toLowerCase().includes(needle),
          );
          // Counted over all rows: a search after typing hides none of what will be saved.
          const filled = rows.filter((r) => drafts[keyOf(r)]?.expiresOn);
          const blocked = filled.some((r) => quantityBad(r, drafts[keyOf(r)]!));
          const warehouses = new Set(rows.map((r) => r.warehouseId)).size;
          return (
            <>
              <p className="text-sm text-muted-foreground">{t('inventory.expiry.undatedHint')}</p>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <Input
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setShown(PAGE);
                  }}
                  placeholder={t('inventory.expiry.search')}
                  aria-label={t('inventory.expiry.search')}
                  className="sm:w-80"
                  data-testid="undated-search"
                />
                <ExpiryExport
                  table={() => expiryTable(found, { t })}
                  filters={[
                    t('inventory.expiry.undatedTab'),
                    ...(needle === ''
                      ? []
                      : [
                          t('inventory.overview.exportFilter', {
                            name: t('inventory.overview.exportSearch'),
                            value: query.trim(),
                          }),
                        ]),
                  ]}
                  disabled={found.length === 0}
                />
              </div>
              {found.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('inventory.expiry.noMatch')}</p>
              ) : (
                <Card className="divide-y p-0">
                  {found.slice(0, shown).map((row) => (
                    <UndatedRow
                      key={keyOf(row)}
                      row={row}
                      withWarehouse={warehouses > 1}
                      draft={drafts[keyOf(row)] ?? EMPTY}
                      disabled={!edits || busy}
                      onChange={(patch) =>
                        setDrafts((all) => ({
                          ...all,
                          [keyOf(row)]: { ...(all[keyOf(row)] ?? EMPTY), ...patch },
                        }))
                      }
                    />
                  ))}
                </Card>
              )}
              {found.length > shown && (
                <Button
                  variant="outline"
                  onClick={() => setShown((n) => n + PAGE)}
                  data-testid="undated-more"
                >
                  {t('inventory.expiry.more', { count: String(found.length - shown) })}
                </Button>
              )}
              <Notice text={error} tone="error" />
              {edits && (
                // Above the phone's bottom bar.
                <div className="sticky bottom-20 z-20 rounded-xl border bg-card p-3 shadow-lg sm:bottom-3">
                  <Button
                    className="w-full sm:w-auto"
                    disabled={busy || blocked || filled.length === 0}
                    onClick={() => void save(rows)}
                    data-testid="undated-save"
                  >
                    {t('inventory.expiry.save', { count: String(filled.length) })}
                  </Button>
                </div>
              )}
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

function UndatedRow({
  row,
  withWarehouse,
  draft,
  disabled,
  onChange,
}: {
  row: UndatedStock;
  withWarehouse: boolean;
  draft: Draft;
  disabled: boolean;
  onChange: (patch: Partial<Draft>) => void;
}) {
  const t = useT();
  const name = row.itemName;
  const bad = quantityBad(row, draft);
  return (
    <div
      className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center"
      data-testid="undated-row"
      data-name={name}
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium break-words">{name}</p>
        <p className="text-xs text-muted-foreground tabular-nums">
          {shortQuantity(row.quantity)} {t(`inventory.units.${row.unit}`)}
          {withWarehouse && ` · ${row.warehouseName}`}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="date"
          value={draft.expiresOn}
          disabled={disabled}
          onChange={(e) => onChange({ expiresOn: e.target.value })}
          aria-label={t('inventory.expiry.dateFor', { name })}
          className="w-40"
          data-testid="undated-date"
        />
        {row.tracksLots && draft.expiresOn && (
          <>
            <Input
              inputMode="decimal"
              value={draft.quantity}
              disabled={disabled}
              placeholder={shortQuantity(row.quantity)}
              onChange={(e) => onChange({ quantity: e.target.value })}
              aria-label={t('inventory.expiry.quantityFor', { name })}
              aria-invalid={bad || undefined}
              className="w-20 text-right"
              data-testid="undated-quantity"
            />
            <Input
              value={draft.lotNumber}
              maxLength={64}
              disabled={disabled}
              placeholder={t('inventory.expiry.lotNumber')}
              onChange={(e) => onChange({ lotNumber: e.target.value })}
              aria-label={t('inventory.expiry.lotFor', { name })}
              className="w-36"
              data-testid="undated-lot"
            />
          </>
        )}
        {bad && (
          <p role="alert" className="w-full text-xs text-destructive">
            {t('inventory.expiry.quantityInvalid', { quantity: shortQuantity(row.quantity) })}
          </p>
        )}
      </div>
    </div>
  );
}

/** Lot tracking on or off for a category's items or all of them. */
function TrackMany({ onDone }: { onDone: () => void }) {
  const t = useT();
  const id = useId();
  const { store } = useAuth();
  const action = useActionKey();
  const [on, setOn] = useState(true);
  const [category, setCategory] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [data, setData] = useState<{
    items: { id: string; categoryId: string | null; tracksLots: boolean }[];
    categories: ProductCategory[];
  } | null>(null);
  const categories = data?.categories ?? [];
  // A category with its secondary ones, as the overview lists it.
  const within = new Set(
    categories.filter((c) => c.id === category || c.parentId === category).map((c) => c.id),
  );
  const ids = (data?.items ?? [])
    .filter((i) => i.tracksLots !== on)
    .filter((i) =>
      category === ''
        ? true
        : category === 'none'
          ? i.categoryId === null
          : i.categoryId !== null && within.has(i.categoryId),
    )
    .map((i) => i.id);
  return (
    <div className="flex flex-col items-start gap-2">
      <FormDialog
        trigger={t('inventory.expiry.trackMany')}
        triggerVariant="outline"
        testId="track-many"
        title={t('inventory.expiry.trackMany')}
        submitLabel={t(on ? 'inventory.expiry.trackOn' : 'inventory.expiry.trackOff')}
        onOpen={() => {
          setOn(true);
          setCategory('');
          setResult(null);
          setData(null);
          void Promise.all([loadStockItems(store), loadStockCategories(store)]).then(
            ([items, all]) => {
              if (items.ok) setData({ items: items.data, categories: all.ok ? all.data : [] });
            },
          );
        }}
        submit={() => {
          if (ids.length === 0) return null;
          return trackLots(store, action, ids, on).then((answer) => {
            if (answer.ok) {
              const params = { count: String(answer.data.changed), kept: String(answer.data.kept) };
              setResult(
                answer.data.kept > 0
                  ? t('inventory.expiry.trackKept', params)
                  : t('inventory.expiry.trackDone', { count: params.count }),
              );
            }
            return answer;
          });
        }}
        onDone={onDone}
      >
        <p className="text-sm text-muted-foreground">{t('inventory.expiry.trackManyHint')}</p>
        <Field id={`${id}-category`} label={t('inventory.fields.category')} problem={null}>
          <Select
            id={`${id}-category`}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            data-testid="track-category"
          >
            <option value="">{t('inventory.overview.allCategories')}</option>
            {categories
              .filter((c) => c.archivedAt === null)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {categoryPath(categories, c.id)}
                </option>
              ))}
            <option value="none">{t('inventory.page.uncategorized')}</option>
          </Select>
        </Field>
        <Field id={`${id}-on`} label={t('inventory.lots.tracks')} problem={null}>
          <Select
            id={`${id}-on`}
            value={on ? 'on' : 'off'}
            onChange={(e) => setOn(e.target.value === 'on')}
            data-testid="track-on"
          >
            <option value="on">{t('inventory.expiry.trackOn')}</option>
            <option value="off">{t('inventory.expiry.trackOff')}</option>
          </Select>
        </Field>
        <p className="text-sm font-medium" data-testid="track-count">
          {t('inventory.expiry.trackCount', { count: data ? String(ids.length) : '…' })}
        </p>
      </FormDialog>
      <Notice text={result} tone="info" />
    </div>
  );
}
