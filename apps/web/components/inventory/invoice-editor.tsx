'use client';

import {
  INVENTORY_NAME_MAX_LENGTH,
  packProblems,
  type ProductCategory,
  STOCK_UNITS,
  type StockItem,
  type StockUnit,
  type UnitOfMeasure,
  type Warehouse,
  withoutPackSize,
} from '@durby/shared';
import { CalendarX, ChevronDown, Plus, TriangleAlert, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { createCategory } from '../../lib/catalog/api';
import { createUnit } from '../../lib/inventory/api';
import { differsByRounding, lineValue, sumValues } from '../../lib/inventory/format';
import {
  firstLotQuantity,
  type InvoiceRow,
  missingCategory,
  nameTakenBy,
  NEW_ITEM,
  openLots,
  retarget,
  type RowProblem,
  setMissingCategory,
} from '../../lib/inventory/invoice-receipt';
import { categoryPath } from '../../lib/inventory/overview';
import { useActionKey } from '../../lib/use-action-key';
import { cn } from '../../lib/utils';
import { Field, FormDialog } from '../form-dialog';
import { useMoney } from '../pos/money';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { ExpiryDate } from './expiry-date';

export interface InvoiceHeader {
  supplier: string;
  /** The supplier's invoice number and date, as printed (ADR 0055); editable when not read. */
  invoiceNumber: string;
  invoiceDate: string;
  note: string;
  warehouseId: string;
}

/** The included rows' value, 2 decimals. */
export function rowsTotal(rows: readonly InvoiceRow[]): string {
  return sumValues(
    rows
      .filter((r) => r.include)
      .map((r) => lineValue(r.quantity.replace(',', '.'), r.unitCost.replace(',', '.')) ?? '0'),
  );
}

/** The total against the printed one: equal, apart only from rounding piece prices (ADR 0058), or different. */
export function totalCheck(
  rows: readonly InvoiceRow[],
  printedTotal: string,
): 'matches' | 'rounding' | 'differs' {
  const total = rowsTotal(rows);
  if (total === printedTotal) return 'matches';
  const lines = rows
    .filter((r) => r.include)
    .map((r) => ({
      quantity: r.quantity.replace(',', '.'),
      unitCost: r.unitCost.replace(',', '.'),
    }));
  return differsByRounding(total, printedTotal, lines) ? 'rounding' : 'differs';
}

const NONE_SKIPPED: readonly string[] = [];

/**
 * The review of a vendor invoice (ADR 0049, 0054, 0055): supplier, note and warehouse, then each line: include, item or
 * New, and for new items their category (with "+" to add one), brand, pack size and unit; for every line the unit it
 * is invoiced in (a unit of measurement, "+" to add one), quantity, cost; the total against the printed one. Used to
 * submit an invoice and by approvers to correct a pending one; `actions` are the page's buttons.
 */
export function InvoiceEditor({
  header,
  onHeader,
  rows,
  onRows,
  problems,
  items,
  categories,
  units,
  warehouses,
  canCreate,
  canCreateCategory = false,
  canCreateUnit = false,
  onCategoryCreated,
  onUnitCreated,
  printedTotal,
  showCosts = true,
  skipped = NONE_SKIPPED,
  readOnly = false,
  actions,
}: {
  header: InvoiceHeader;
  onHeader: (patch: Partial<InvoiceHeader>) => void;
  rows: InvoiceRow[];
  onRows: (rows: InvoiceRow[]) => void;
  problems: RowProblem[][];
  items: readonly StockItem[];
  categories: readonly ProductCategory[] | null;
  units: readonly UnitOfMeasure[];
  warehouses: readonly Warehouse[];
  canCreate: boolean;
  canCreateCategory?: boolean;
  canCreateUnit?: boolean;
  onCategoryCreated?: (category: ProductCategory) => void;
  onUnitCreated?: (unit: UnitOfMeasure) => void;
  printedTotal: string | null;
  /**
   * The unit cost and value columns. The import leaves them out (they are still read from the invoice and saved,
   * ADR 0062); a line whose cost needs fixing shows them anyway.
   */
  showCosts?: boolean;
  /** Non-goods lines left out when reading (transport, "order confirmed", ADR 0058), by description. */
  skipped?: readonly string[];
  readOnly?: boolean;
  actions?: ReactNode;
}) {
  const t = useT();
  const id = useId();
  const money = useMoney();
  const [bulkCategory, setBulkCategory] = useState('');
  const included = rows.filter((r) => r.include);
  const newCount = included.filter((r) => r.target === NEW_ITEM).length;
  const leftOut = rows.length - included.length;
  const supplierMissing = !readOnly && header.supplier.trim() === '';
  const withoutCategory = missingCategory(rows);
  const undated = included.filter((r) => r.expiresOn === '').length;
  const table = useRef<HTMLTableElement>(null);
  /** The next line without a date after the field in focus, round to the first one. */
  function nextUndated() {
    const open = [
      ...(table.current?.querySelectorAll<HTMLInputElement>('input[data-undated]') ?? []),
    ];
    const now = document.activeElement;
    const after = open.find(
      (input) =>
        now &&
        now.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING &&
        input !== now,
    );
    const next = after ?? open[0];
    next?.scrollIntoView?.({ block: 'center', inline: 'center' });
    next?.focus({ preventScroll: true });
  }
  const costsShown = showCosts || problems.some((p) => p.includes('unitCost'));
  const total = rowsTotal(rows);
  const check = printedTotal ? totalCheck(rows, printedTotal) : null;
  const sortedItems = [...items]
    .filter((i) => i.archivedAt === null)
    .sort((a, b) => a.name.localeCompare(b.name));
  const itemById = new Map(items.map((i) => [i.id, i]));
  const activeCategories = (categories ?? []).filter((c) => c.archivedAt === null);
  const activeUnits = units.filter((u) => u.archivedAt === null);
  const update = (index: number, patch: Partial<InvoiceRow>) =>
    onRows(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  return (
    <div className="flex flex-col gap-4" data-testid="invoice-review">
      <Card className="flex flex-col gap-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {t('inventory.invoice.detailsTitle')}
          </h2>
          <ul className="flex flex-wrap gap-2" data-testid="invoice-summary">
            <Chip testId="invoice-count-items">
              {t('inventory.invoice.countItems', { count: String(rows.length) })}
            </Chip>
            <Chip testId="invoice-count-existing">
              {t('inventory.invoice.countExisting', {
                count: String(included.length - newCount),
              })}
            </Chip>
            <Chip testId="invoice-count-new" strong={newCount > 0}>
              {t('inventory.invoice.countNew', { count: String(newCount) })}
            </Chip>
            {leftOut > 0 && (
              <Chip testId="invoice-count-left-out">
                {t('inventory.invoice.countLeftOut', { count: String(leftOut) })}
              </Chip>
            )}
            {skipped.length > 0 && (
              <Chip testId="invoice-count-skipped">
                {t('inventory.invoice.skippedLines', { names: skipped.join(', ') })}
              </Chip>
            )}
          </ul>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="grid content-start gap-1.5">
            <Label htmlFor={`${id}-supplier`}>{t('inventory.invoice.supplier')}</Label>
            <Input
              id={`${id}-supplier`}
              value={header.supplier}
              disabled={readOnly}
              placeholder={t('inventory.invoice.supplierPlaceholder')}
              maxLength={100}
              onChange={(e) => onHeader({ supplier: e.target.value })}
              className={cn(supplierMissing && 'border-destructive bg-destructive/5')}
              aria-describedby={supplierMissing ? `${id}-supplier-hint` : undefined}
              data-testid="invoice-supplier"
            />
            {supplierMissing && (
              <p
                id={`${id}-supplier-hint`}
                className="text-xs text-destructive"
                data-testid="invoice-supplier-hint"
              >
                {t('inventory.invoice.supplierMissing')}
              </p>
            )}
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor={`${id}-number`}>{t('inventory.invoice.invoiceNumber')}</Label>
            <Input
              id={`${id}-number`}
              value={header.invoiceNumber}
              disabled={readOnly}
              maxLength={50}
              onChange={(e) => onHeader({ invoiceNumber: e.target.value })}
              data-testid="invoice-number"
            />
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor={`${id}-date`}>{t('inventory.invoice.invoiceDate')}</Label>
            <Input
              id={`${id}-date`}
              value={header.invoiceDate}
              disabled={readOnly}
              maxLength={20}
              placeholder={t('inventory.invoice.invoiceDatePlaceholder')}
              onChange={(e) => onHeader({ invoiceDate: e.target.value })}
              data-testid="invoice-date"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-note`}>{t('inventory.invoice.note')}</Label>
            <Input
              id={`${id}-note`}
              value={header.note}
              disabled={readOnly}
              maxLength={500}
              onChange={(e) => onHeader({ note: e.target.value })}
              data-testid="invoice-note"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-warehouse`}>{t('inventory.fields.warehouse')}</Label>
            <Select
              id={`${id}-warehouse`}
              value={header.warehouseId}
              disabled={readOnly}
              onChange={(e) => onHeader({ warehouseId: e.target.value })}
              data-testid="invoice-warehouse"
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        {!readOnly && undated > 0 ? (
          <Button
            variant="outline"
            // Keeps the field in focus, so the next one is found from there.
            onMouseDown={(e) => e.preventDefault()}
            onClick={nextUndated}
            data-testid="invoice-next-undated"
          >
            <CalendarX aria-hidden />
            {t('inventory.invoice.undated', { count: String(undated) })}
          </Button>
        ) : (
          <span />
        )}
        {!readOnly && categories && withoutCategory > 0 && (
          <div className="flex flex-wrap items-center gap-2" data-testid="invoice-bulk-category">
            <Select
              value={bulkCategory}
              onChange={(e) => setBulkCategory(e.target.value)}
              aria-label={t('inventory.invoice.bulkCategory', { count: String(withoutCategory) })}
              className="w-56"
              data-testid="invoice-bulk-category-select"
            >
              <option value="">
                {t('inventory.invoice.bulkCategory', { count: String(withoutCategory) })}
              </option>
              {activeCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {categoryPath(categories, c.id)}
                </option>
              ))}
            </Select>
            <Button
              variant="outline"
              disabled={bulkCategory === ''}
              onClick={() => {
                onRows(setMissingCategory(rows, bulkCategory));
                setBulkCategory('');
              }}
              data-testid="invoice-bulk-category-apply"
            >
              {t('inventory.invoice.bulkApply')}
            </Button>
          </div>
        )}
      </div>

      <Card className="overflow-x-auto p-0">
        <table ref={table} className="w-full min-w-[92rem] text-sm" data-testid="invoice-lines">
          <thead className="bg-muted text-left text-xs tracking-wide text-muted-foreground uppercase">
            <tr>
              <th className="w-10 px-3 py-2">
                <span className="sr-only">{t('inventory.invoice.include')}</span>
              </th>
              <th className="px-3 py-2 font-medium">{t('inventory.invoice.line')}</th>
              <th className="w-56 px-3 py-2 font-medium">{t('inventory.fields.item')}</th>
              <th className="w-52 px-3 py-2 font-medium">{t('inventory.invoice.category')}</th>
              <th className="w-36 px-3 py-2 font-medium">{t('inventory.invoice.brand')}</th>
              <th className="w-60 px-3 py-2 font-medium">{t('inventory.invoice.packSize')}</th>
              <th className="w-48 px-3 py-2 font-medium">{t('inventory.invoice.unit')}</th>
              <th className="w-24 px-3 py-2 text-right font-medium">
                {t('inventory.fields.quantity')}
              </th>
              <th className="w-64 px-3 py-2 font-medium">{t('inventory.fields.expiresOn')}</th>
              {costsShown && (
                <th className="w-28 px-3 py-2 text-right font-medium">
                  {t('inventory.invoice.unitCost')}
                </th>
              )}
              {costsShown && (
                <th className="w-28 px-3 py-2 text-right font-medium">
                  {t('inventory.fields.value')}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row, index) => {
              const own = problems[index] ?? [];
              const fresh = row.target === NEW_ITEM;
              const item = fresh ? null : itemById.get(row.target);
              const baseUnit: StockUnit = item?.unit ?? row.newUnit;
              const purchaseUnits = activeUnits.filter((u) => u.baseUnit === baseUnit);
              const packBad = packProblems(row.pack);
              const value = lineValue(
                row.quantity.replace(',', '.'),
                row.unitCost.replace(',', '.'),
              );
              // Category, brand and pack size: a new item's, or set on the existing item when approved (ADR 0055).
              const editable = !readOnly;
              return (
                <tr
                  key={index}
                  className={cn('align-top', !row.include && 'opacity-50')}
                  data-testid="invoice-line"
                  data-code={row.line.code ?? ''}
                >
                  <td className="px-3 py-2">
                    <Checkbox
                      checked={row.include}
                      disabled={readOnly}
                      onCheckedChange={(next) => update(index, { include: next === true })}
                      aria-label={t('inventory.invoice.includeLine', {
                        name: row.line.description,
                      })}
                      data-testid="invoice-line-include"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex flex-col gap-0.5">
                      {/* The name only: the pack size it names is in the pack size column. */}
                      <span
                        className="font-medium"
                        title={row.line.description}
                        data-testid="invoice-line-name"
                      >
                        {withoutPackSize(row.line.description)}
                      </span>
                      <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {row.line.code}
                        {row.line.pack && (
                          <span data-testid="invoice-line-packed">
                            {t(
                              row.line.pack.unit
                                ? 'inventory.invoice.packLine'
                                : 'inventory.invoice.packLineNoUnit',
                              {
                                packs: row.line.pack.count,
                                unit: row.line.pack.unit ?? '',
                                per: row.line.pack.per,
                                pieces: row.line.pack.pieces,
                              },
                            )}
                          </span>
                        )}
                        {!row.line.checks && (
                          <Badge
                            className="bg-accent text-accent-foreground"
                            data-testid="invoice-line-check"
                          >
                            <TriangleAlert aria-hidden className="size-3" />
                            {t('inventory.invoice.checkLine')}
                          </Badge>
                        )}
                      </span>
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <ItemPicker
                      value={row.target}
                      items={sortedItems}
                      canCreate={canCreate}
                      disabled={readOnly}
                      label={t('inventory.invoice.itemFor', { name: row.line.description })}
                      onChange={(target) =>
                        onRows(rows.map((r, i) => (i === index ? retarget(r, target, items) : r)))
                      }
                    />
                    {fresh && canCreate && (
                      <div className="mt-1 flex flex-col gap-1">
                        <Input
                          value={row.newName}
                          disabled={readOnly || !row.include}
                          maxLength={INVENTORY_NAME_MAX_LENGTH}
                          placeholder={t('inventory.invoice.newName')}
                          aria-label={t('inventory.invoice.newNameFor', {
                            name: row.line.description,
                          })}
                          aria-invalid={
                            own.includes('name') || own.includes('nameTaken') || undefined
                          }
                          onChange={(e) => update(index, { newName: e.target.value })}
                          data-testid="invoice-line-new-name"
                        />
                        {row.include && (
                          <span
                            className="text-xs text-muted-foreground"
                            data-testid="invoice-line-new"
                          >
                            {t('inventory.invoice.newBadge')}
                          </span>
                        )}
                      </div>
                    )}
                    {own.includes('nameTaken') && (
                      <NameTaken
                        item={nameTakenBy(row, items)}
                        // A product with variants holds no stock itself: only the name can change.
                        disabled={
                          readOnly ||
                          items.some((i) => i.parentItemId === nameTakenBy(row, items)?.id)
                        }
                        onUse={(target) =>
                          onRows(rows.map((r, i) => (i === index ? retarget(r, target, items) : r)))
                        }
                      />
                    )}
                    {own
                      .filter((p) => p === 'duplicate' || p === 'newNotAllowed' || p === 'name')
                      .map((p) => (
                        <p
                          key={p}
                          className="mt-1 text-xs text-destructive"
                          data-testid="invoice-line-problem"
                        >
                          {t(`inventory.invoice.rowProblems.${p}`)}
                        </p>
                      ))}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1">
                      <Select
                        value={row.categoryId}
                        disabled={!editable || !categories}
                        onChange={(e) => update(index, { categoryId: e.target.value })}
                        aria-label={t('inventory.invoice.categoryFor', {
                          name: row.line.description,
                        })}
                        data-testid="invoice-line-category"
                      >
                        <option value="">{t('inventory.page.uncategorized')}</option>
                        {activeCategories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {categoryPath(categories ?? [], c.id)}
                          </option>
                        ))}
                      </Select>
                      {editable && canCreateCategory && (
                        <NewCategory
                          onCreated={(category) => {
                            onCategoryCreated?.(category);
                            update(index, { categoryId: category.id });
                          }}
                        />
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <Input
                      value={row.brand}
                      disabled={!editable}
                      maxLength={100}
                      placeholder="—"
                      onChange={(e) => update(index, { brand: e.target.value })}
                      aria-label={t('inventory.invoice.brandFor', { name: row.line.description })}
                      data-testid="invoice-line-brand"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-col gap-1" data-testid="invoice-line-pack">
                      <div className="flex items-center gap-1">
                        <Input
                          inputMode="numeric"
                          value={row.pack.count}
                          disabled={!editable}
                          placeholder={t('inventory.invoice.packCount')}
                          aria-label={t('inventory.invoice.packCount')}
                          aria-invalid={packBad.includes('count') || undefined}
                          onChange={(e) =>
                            update(index, { pack: { ...row.pack, count: e.target.value } })
                          }
                          className="w-16 text-right"
                          data-testid="invoice-line-pack-count"
                        />
                        <span aria-hidden className="text-muted-foreground">
                          ×
                        </span>
                        <Input
                          inputMode="decimal"
                          value={row.pack.size}
                          disabled={!editable}
                          placeholder={t('inventory.invoice.packWeight')}
                          aria-label={t('inventory.invoice.packWeight')}
                          aria-invalid={packBad.includes('size') || undefined}
                          onChange={(e) =>
                            update(index, { pack: { ...row.pack, size: e.target.value } })
                          }
                          className="w-20 text-right"
                          data-testid="invoice-line-pack-size"
                        />
                        <Select
                          value={row.pack.unit}
                          disabled={!editable}
                          aria-label={t('inventory.invoice.packUnit')}
                          aria-invalid={packBad.includes('unit') || undefined}
                          onChange={(e) =>
                            update(index, {
                              pack: { ...row.pack, unit: e.target.value as StockUnit | '' },
                            })
                          }
                          className="w-20"
                          data-testid="invoice-line-pack-unit"
                        >
                          <option value="">–</option>
                          {STOCK_UNITS.filter((u) => u !== 'pc').map((u) => (
                            <option key={u} value={u}>
                              {t(`inventory.units.${u}`)}
                            </option>
                          ))}
                        </Select>
                      </div>
                      <span
                        className={cn(
                          'text-xs',
                          packBad.length > 0 ? 'text-destructive' : 'text-muted-foreground',
                        )}
                      >
                        {packBad.length > 0
                          ? t('inventory.invoice.packInvalid')
                          : t('inventory.invoice.packHint')}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-col gap-1">
                      {fresh && (
                        <Select
                          value={row.newUnit}
                          disabled={!editable}
                          onChange={(e) =>
                            // The invoiced-in unit belongs to the item's unit: start again.
                            update(index, { newUnit: e.target.value as StockUnit, unitId: '' })
                          }
                          aria-label={t('inventory.invoice.itemUnit')}
                          data-testid="invoice-line-unit"
                        >
                          {STOCK_UNITS.map((u) => (
                            <option key={u} value={u}>
                              {t(`inventory.units.${u}`)}
                            </option>
                          ))}
                        </Select>
                      )}
                      <div className="flex items-center gap-1">
                        <Select
                          value={row.unitId}
                          disabled={readOnly}
                          onChange={(e) => update(index, { unitId: e.target.value })}
                          aria-label={t('inventory.invoice.invoicedIn')}
                          data-testid="invoice-line-invoiced-in"
                        >
                          <option value="">
                            {t('inventory.invoice.perUnit', {
                              unit: t(`inventory.units.${baseUnit}`),
                            })}
                          </option>
                          {purchaseUnits.map((u) => (
                            <option key={u.id} value={u.id}>
                              {t('inventory.invoice.unitOption', {
                                name: u.name,
                                factor: u.factor.replace(/\.?0+$/, ''),
                                unit: t(`inventory.units.${u.baseUnit}`),
                              })}
                            </option>
                          ))}
                        </Select>
                        {!readOnly && canCreateUnit && (
                          <NewUnit
                            baseUnit={baseUnit}
                            onCreated={(unit) => {
                              onUnitCreated?.(unit);
                              update(index, { unitId: unit.id });
                            }}
                          />
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <Input
                      inputMode="decimal"
                      className="text-right"
                      value={row.quantity}
                      disabled={readOnly}
                      aria-label={t('inventory.fields.quantity')}
                      aria-invalid={own.includes('quantity') || undefined}
                      onChange={(e) => update(index, { quantity: e.target.value })}
                      data-testid="invoice-line-quantity"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <LotsCell
                      row={row}
                      readOnly={readOnly}
                      invalid={own.includes('lots')}
                      onChange={(patch) => update(index, patch)}
                    />
                  </td>
                  {costsShown && (
                    <td className="px-3 py-2">
                      <Input
                        inputMode="decimal"
                        className="text-right"
                        value={row.unitCost}
                        disabled={readOnly}
                        aria-label={t('inventory.invoice.unitCost')}
                        aria-invalid={own.includes('unitCost') || undefined}
                        onChange={(e) => update(index, { unitCost: e.target.value })}
                        data-testid="invoice-line-cost"
                      />
                    </td>
                  )}
                  {costsShown && (
                    <td className="px-3 py-2 text-right font-medium tabular-nums">
                      {value ? money(value) : '–'}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-col gap-1">
          <p className="text-lg font-semibold tabular-nums" data-testid="invoice-total">
            {t('inventory.invoice.total', { amount: money(total) })}
          </p>
          {printedTotal && check && (
            <p
              className={cn(
                'text-sm',
                check === 'differs' ? 'text-destructive' : 'text-muted-foreground',
              )}
              data-testid="invoice-total-check"
            >
              {check === 'matches' &&
                t('inventory.invoice.totalMatches', { amount: money(printedTotal) })}
              {check === 'rounding' &&
                t('inventory.invoice.totalMatchesRounding', {
                  amount: money(printedTotal),
                  difference: money(sumValues([total, `-${printedTotal}`])),
                })}
              {check === 'differs' &&
                t('inventory.invoice.totalDiffersSimple', { amount: money(printedTotal) })}
            </p>
          )}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </Card>
    </div>
  );
}

/** One count above the review ("55 items", "39 new"). */
function Chip({
  children,
  strong = false,
  testId,
}: {
  children: ReactNode;
  strong?: boolean;
  testId: string;
}) {
  return (
    <li
      className={cn(
        'rounded-full border px-3 py-1 text-xs font-semibold tracking-wide uppercase',
        strong
          ? 'border-primary/40 bg-primary/10 text-foreground'
          : 'bg-muted text-muted-foreground',
      )}
      data-testid={testId}
    >
      {children}
    </li>
  );
}

/** "+" next to a line's category: a category by name, chosen for the line at once. */
/** How many matches the item picker lists at once: typing narrows it down. */
const PICKER_LIMIT = 50;

/**
 * The product an invoice line is booked to: "New item" or one of the catalogue, found by typing part of its name or
 * SKU (every word must match, in any order). The list is pinned under the button, so the table's scroll area can't
 * clip it; it closes on a pick, a click outside, Escape or scrolling. Enter picks the first match.
 */
/**
 * A new line whose name an active item already has (the api refuses a second item of that name): book it to that item,
 * or change the name.
 */
function NameTaken({
  item,
  disabled,
  onUse,
}: {
  item: StockItem | undefined;
  disabled: boolean;
  onUse: (itemId: string) => void;
}) {
  const t = useT();
  if (!item) return null;
  return (
    <div className="mt-1 flex flex-col items-start gap-1" data-testid="invoice-line-name-taken">
      <p className="text-xs text-destructive" data-testid="invoice-line-problem">
        {t('inventory.invoice.rowProblems.nameTaken', { name: item.name })}
      </p>
      {!disabled && (
        <Button
          type="button"
          variant="outline"
          onClick={() => onUse(item.id)}
          data-testid="invoice-line-use-existing"
        >
          {t('inventory.invoice.useExisting')}
        </Button>
      )}
    </div>
  );
}

/**
 * A line's best-before dates (ADR 0110): the first batch's date and number, then any further batches with how much of
 * the line each is. An invoice often prints two dates for one line but not the split: the earliest is filled in for all
 * of it, and the others ask for their quantity.
 */
function LotsCell({
  row,
  readOnly,
  invalid,
  onChange,
}: {
  row: InvoiceRow;
  readOnly: boolean;
  invalid: boolean;
  onChange: (patch: Partial<InvoiceRow>) => void;
}) {
  const t = useT();
  const name = row.line.description;
  const first = firstLotQuantity(row);
  if (readOnly) {
    const all = [{ ...row, quantity: first ?? row.quantity }, ...row.moreLots];
    return (
      <ul className="flex flex-col gap-1">
        {all.map((lot, i) => (
          <li key={i} className="flex flex-wrap items-center gap-x-2">
            <ExpiryDate value={lot.expiresOn || null} />
            {lot.lotNumber && (
              <span className="text-xs text-muted-foreground">{lot.lotNumber}</span>
            )}
            {all.length > 1 && (
              <span className="text-xs tabular-nums text-muted-foreground">× {lot.quantity}</span>
            )}
          </li>
        ))}
      </ul>
    );
  }
  const more = (index: number, patch: Partial<InvoiceRow['moreLots'][number]>) =>
    onChange({ moreLots: row.moreLots.map((l, i) => (i === index ? { ...l, ...patch } : l)) });
  const open = openLots(row);
  const undated = row.include && row.expiresOn === '';
  return (
    <div className="flex flex-col gap-1.5" data-testid="invoice-line-lots">
      <Input
        type="date"
        value={row.expiresOn}
        onChange={(e) => onChange({ expiresOn: e.target.value })}
        aria-label={t('inventory.invoice.expiryFor', { name })}
        data-undated={undated || undefined}
        data-testid="invoice-line-expiry"
      />
      <Input
        value={row.lotNumber}
        maxLength={64}
        placeholder={t('inventory.expiry.lotNumber')}
        aria-label={t('inventory.invoice.lotFor', { name })}
        onChange={(e) => onChange({ lotNumber: e.target.value })}
        data-testid="invoice-line-lot"
      />
      {row.line.dateUnclear && undated && (
        <p className="text-xs text-destructive" data-testid="invoice-line-unclear">
          {t('inventory.invoice.dateUnclear')}
        </p>
      )}
      {row.moreLots.map((lot, i) => (
        <div
          key={i}
          className="flex flex-col gap-1.5 border-t pt-1.5"
          data-testid="invoice-line-more-lot"
        >
          <Input
            type="date"
            value={lot.expiresOn}
            onChange={(e) => more(i, { expiresOn: e.target.value })}
            aria-label={t('inventory.invoice.expiryFor', { name })}
          />
          <div className="flex items-center gap-1">
            <Input
              value={lot.lotNumber}
              maxLength={64}
              placeholder={t('inventory.expiry.lotNumber')}
              aria-label={t('inventory.invoice.lotFor', { name })}
              onChange={(e) => more(i, { lotNumber: e.target.value })}
              className="min-w-0 flex-1"
            />
            <Input
              inputMode="decimal"
              value={lot.quantity}
              placeholder={t('inventory.fields.quantity')}
              aria-label={t('inventory.invoice.lotQuantityFor', { name })}
              aria-invalid={invalid || undefined}
              onChange={(e) => more(i, { quantity: e.target.value })}
              className="w-20 text-right"
              data-testid="invoice-line-lot-quantity"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('inventory.invoice.removeLot')}
              onClick={() => onChange({ moreLots: row.moreLots.filter((_, j) => j !== i) })}
            >
              <X aria-hidden />
            </Button>
          </div>
        </div>
      ))}
      {invalid ? (
        <p className="text-xs text-destructive" data-testid="invoice-line-problem">
          {t('inventory.invoice.rowProblems.lots')}
        </p>
      ) : open > 0 ? (
        <p className="text-xs text-destructive" data-testid="invoice-line-split">
          {t('inventory.invoice.splitLots', { count: String(row.moreLots.length + 1) })}
        </p>
      ) : (
        row.moreLots.length > 0 &&
        first && (
          <p className="text-xs text-muted-foreground" data-testid="invoice-line-first-lot">
            {t('inventory.invoice.firstLot', { quantity: first })}
          </p>
        )
      )}
      <Button
        type="button"
        variant="ghost"
        className="h-8 justify-start px-2 text-xs"
        onClick={() =>
          onChange({
            moreLots: [...row.moreLots, { lotNumber: '', expiresOn: '', quantity: '' }],
          })
        }
        data-testid="invoice-line-add-lot"
      >
        <Plus aria-hidden />
        {t('inventory.invoice.addLot')}
      </Button>
    </div>
  );
}

function ItemPicker({
  value,
  items,
  canCreate,
  disabled,
  label,
  onChange,
}: {
  value: string;
  items: readonly StockItem[];
  canCreate: boolean;
  disabled: boolean;
  label: string;
  onChange: (target: string) => void;
}) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number; width: number } | null>(null);
  const [query, setQuery] = useState('');
  const open = place !== null;
  const current = value === NEW_ITEM ? null : items.find((i) => i.id === value);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = items
    .filter((i) =>
      words.every(
        (w) => i.name.toLowerCase().includes(w) || (i.sku ?? '').toLowerCase().includes(w),
      ),
    )
    .slice(0, PICKER_LIMIT);
  const showNew = canCreate || value === NEW_ITEM;

  const close = () => {
    setPlace(null);
    setQuery('');
  };
  const pick = (target: string) => {
    onChange(target);
    close();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) close();
    };
    // Scrolling the page or the table moves the button away from the pinned list.
    const scrolled = (e: Event) => {
      if (!panel.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('mousedown', outside);
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', outside);
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (open) return close();
          const rect = button.current!.getBoundingClientRect();
          setPlace({ top: rect.bottom + 4, left: rect.left, width: Math.max(rect.width, 320) });
        }}
        data-testid="invoice-line-item"
        data-value={value}
        className="flex h-10 w-full min-w-48 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span className="truncate">
          {current
            ? current.sku
              ? `${current.name} · ${current.sku}`
              : current.name
            : t('inventory.invoice.newItem')}
        </span>
        <ChevronDown aria-hidden className="size-4 shrink-0 opacity-60" />
      </button>
      {place && (
        <div
          ref={panel}
          style={{ top: place.top, left: place.left, width: place.width }}
          className="fixed z-50 flex max-w-[90vw] flex-col gap-2 rounded-md border bg-card p-2 shadow-lg"
          data-testid="invoice-line-item-panel"
        >
          <Input
            autoFocus
            type="search"
            placeholder={t('inventory.invoice.itemSearch')}
            aria-label={t('inventory.invoice.itemSearch')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
              if (e.key === 'Enter') {
                e.preventDefault();
                const first = matches[0];
                if (first) pick(first.id);
              }
            }}
            data-testid="invoice-line-item-search"
          />
          <ul role="listbox" aria-label={label} className="max-h-72 overflow-y-auto">
            {showNew && (
              <li>
                <button
                  type="button"
                  role="option"
                  aria-selected={value === NEW_ITEM}
                  disabled={!canCreate}
                  onClick={() => pick(NEW_ITEM)}
                  className="w-full rounded px-2 py-1.5 text-left text-sm font-medium hover:bg-muted disabled:opacity-50"
                  data-testid="invoice-line-item-new"
                >
                  + {t('inventory.invoice.newItem')}
                </button>
              </li>
            )}
            {matches.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i.id === value}
                  onClick={() => pick(i.id)}
                  className={cn(
                    'w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted',
                    i.id === value && 'bg-muted font-medium',
                  )}
                  data-testid="invoice-line-item-option"
                >
                  {i.name}
                  {i.sku && <span className="text-xs text-muted-foreground"> · {i.sku}</span>}
                </button>
              </li>
            ))}
            {matches.length === 0 && (
              <li className="px-2 py-1.5 text-sm text-muted-foreground">
                {t('inventory.invoice.itemNoMatch')}
              </li>
            )}
          </ul>
        </div>
      )}
    </>
  );
}

function NewCategory({ onCreated }: { onCreated: (category: ProductCategory) => void }) {
  const t = useT();
  const id = useId();
  const { store } = useAuth();
  const action = useActionKey();
  const [name, setName] = useState('');
  const [checked, setChecked] = useState(false);
  const created = useRef<ProductCategory | null>(null);
  return (
    <FormDialog
      trigger={t('inventory.invoice.addCategory')}
      triggerIcon={<Plus aria-hidden />}
      triggerVariant="outline"
      triggerClassName="size-9 shrink-0"
      testId="invoice-add-category"
      title={t('inventory.invoice.addCategory')}
      onOpen={() => {
        setName('');
        setChecked(false);
      }}
      submit={() => {
        setChecked(true);
        if (name.trim() === '') return null;
        return createCategory(store, action, { name: name.trim() }).then((result) => {
          if (result.ok && result.data) created.current = result.data;
          return result;
        });
      }}
      onDone={() => {
        if (created.current) onCreated(created.current);
      }}
    >
      <Field
        id={`${id}-name`}
        label={t('inventory.fields.name')}
        problem={checked && name.trim() === '' ? t('inventory.page.nameRequired') : null}
      >
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          data-testid="invoice-add-category-name"
        />
      </Field>
    </FormDialog>
  );
}

/** "+" next to the invoiced-in unit: e.g. Carton = 12 pc, in the line's item unit, chosen for the line at once. */
function NewUnit({
  baseUnit,
  onCreated,
}: {
  baseUnit: StockUnit;
  onCreated: (unit: UnitOfMeasure) => void;
}) {
  const t = useT();
  const id = useId();
  const { store } = useAuth();
  const action = useActionKey();
  const [name, setName] = useState('');
  const [factor, setFactor] = useState('');
  const [checked, setChecked] = useState(false);
  const cleanFactor = factor.trim().replace(',', '.');
  const factorBad = !/^\d{1,8}(\.\d{1,6})?$/.test(cleanFactor) || !/[1-9]/.test(cleanFactor);
  const created = useRef<UnitOfMeasure | null>(null);
  return (
    <FormDialog
      trigger={t('inventory.invoice.addUnit')}
      triggerIcon={<Plus aria-hidden />}
      triggerVariant="outline"
      triggerClassName="size-9 shrink-0"
      testId="invoice-add-unit"
      title={t('inventory.invoice.addUnit')}
      onOpen={() => {
        setName('');
        setFactor('');
        setChecked(false);
      }}
      submit={() => {
        setChecked(true);
        if (name.trim() === '' || factorBad) return null;
        return createUnit(store, action, {
          name: name.trim(),
          symbol: name.trim().slice(0, 20),
          baseUnit,
          factor: cleanFactor,
        }).then((result) => {
          if (result.ok && result.data) created.current = result.data;
          return result;
        });
      }}
      onDone={() => {
        if (created.current) onCreated(created.current);
      }}
    >
      <Field
        id={`${id}-name`}
        label={t('inventory.invoice.unitName')}
        problem={checked && name.trim() === '' ? t('inventory.page.nameRequired') : null}
      >
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={100}
          placeholder={t('inventory.invoice.unitNamePlaceholder')}
          onChange={(e) => setName(e.target.value)}
          data-testid="invoice-add-unit-name"
        />
      </Field>
      <Field
        id={`${id}-factor`}
        label={t('inventory.invoice.unitFactor', { unit: t(`inventory.units.${baseUnit}`) })}
        problem={checked && factorBad ? t('inventory.invoice.unitFactorInvalid') : null}
      >
        <Input
          id={`${id}-factor`}
          inputMode="decimal"
          value={factor}
          onChange={(e) => setFactor(e.target.value)}
          data-testid="invoice-add-unit-factor"
        />
      </Field>
    </FormDialog>
  );
}
