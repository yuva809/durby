'use client';

import {
  ADJUSTMENT_REASONS,
  type AdjustmentReason,
  countPackSize,
  INVENTORY_NOTE_MAX_LENGTH,
  type PermissionKey,
} from '@durby/shared';
import { Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { errorLabel } from '../../lib/auth/errors';
import { postAdjustment, postReceipt, postTransfer } from '../../lib/inventory/api';
import { lookupBarcode } from '../../lib/inventory/barcode';
import {
  isQuantity,
  isSignedQuantity,
  isUnitCost,
  lineValue,
  shortQuantity,
  sumValues,
} from '../../lib/inventory/format';
import { useActionKey } from '../../lib/use-action-key';
import { cn } from '../../lib/utils';
import { useMoney } from '../pos/money';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { BarcodeScanButton } from './barcode-scanner';
import { type InventoryData, warehouseLabel } from './inventory-page';

type Kind = 'receive' | 'adjust' | 'transfer';

interface Line {
  key: number;
  itemId: string;
  quantity: string;
  unitCost: string;
  /** A unit of measurement the receipt line is entered in; '' = the item's own unit (ADR 0038). */
  unitId: string;
  /** Best before, "2027-03-31" or '' (receipts, ADR 0062). */
  expiresOn: string;
  /** The supplier's lot number (receipts of items that track lots, ADR 0089). */
  lotNumber: string;
}

/** `unitId` for "in the item's own cases" (ADR 0087): sent as `inPacks`. */
const PACK = 'pack';

const emptyLine = (key: number): Line => ({
  key,
  itemId: '',
  quantity: '',
  unitCost: '',
  unitId: '',
  expiresOn: '',
  lotNumber: '',
});

const KEYS: Record<Kind, PermissionKey> = {
  receive: 'inventory.stock.receive',
  adjust: 'inventory.stock.adjust',
  transfer: 'inventory.stock.transfer',
};

/**
 * A receipt, an adjustment or a transfer (docs/modules/inventory.md): the warehouse(s), the lines
 * (item, quantity and, for a receipt, unit cost) with a live total, then Book. The api values and
 * checks everything again; a booked document shows its number and the form starts over.
 */
export function DocumentForm({ kind, data }: { kind: Kind; data: InventoryData }) {
  const t = useT();
  const id = useId();
  const money = useMoney();
  const { store } = useAuth();
  const action = useActionKey();
  const warehouses = data.warehouses.filter((w) => w.archivedAt === null);
  // A parent with active variants holds no stock (ADR 0038): its variants are listed instead.
  const parents = new Set(
    data.items.filter((i) => i.parentItemId && i.archivedAt === null).map((i) => i.parentItemId),
  );
  const items = data.items.filter((i) => i.archivedAt === null && !parents.has(i.id));
  const [from, setFrom] = useState(warehouses[0]?.id ?? '');
  const [to, setTo] = useState(warehouses[1]?.id ?? '');
  const [reason, setReason] = useState<AdjustmentReason>('waste');
  const [supplier, setSupplier] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([emptyLine(0)]);
  const [nextKey, setNextKey] = useState(1);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState<string | null>(null);

  if (warehouses.length === 0) {
    return <p className="text-muted-foreground">{t('inventory.page.noWarehouses')}</p>;
  }
  if (items.length === 0) {
    return <p className="text-muted-foreground">{t('inventory.page.noItems')}</p>;
  }

  const quantityOk = (q: string) => (kind === 'adjust' ? isSignedQuantity(q) : isQuantity(q));
  const lineProblems = (l: Line) => ({
    item: l.itemId === '',
    quantity: !quantityOk(l.quantity),
    cost: kind === 'receive' && !isUnitCost(l.unitCost),
    // Lots need a best-before date (ADR 0089).
    expiry: kind === 'receive' && l.expiresOn === '' && tracksLots(l.itemId),
  });
  const filled = lines.filter((l) => l.itemId || l.quantity || l.unitCost);
  const invalid =
    filled.length === 0 || filled.some((l) => Object.values(lineProblems(l)).some(Boolean));
  const total =
    kind === 'receive'
      ? sumValues(filled.map((l) => lineValue(l.quantity.trim(), l.unitCost.trim()) ?? '0.00'))
      : null;
  const unitOf = (itemId: string) => items.find((i) => i.id === itemId)?.unit;
  function tracksLots(itemId: string) {
    return items.find((i) => i.id === itemId)?.tracksLots === true;
  }
  /** The units a receipt line for the item can be entered in: those of the item's unit. */
  const unitsFor = (itemId: string) => {
    const unit = unitOf(itemId);
    return kind === 'receive' && unit ? data.units.filter((u) => u.baseUnit === unit) : [];
  };
  /** Pieces per case where the line can be entered in the item's own cases (receipts and transfers). */
  const packFor = (itemId: string) => {
    const item = items.find((i) => i.id === itemId);
    return kind !== 'adjust' && item ? countPackSize(item) : null;
  };
  const label = (warehouseId: string) => {
    const w = warehouses.find((x) => x.id === warehouseId);
    return w ? warehouseLabel(data, w) : '';
  };

  /** A scanned barcode (ADR 0088): its item on the empty last line, else on a new one; a case code in cases. */
  async function scanned(code: string) {
    const r = await lookupBarcode(store, code);
    if (!r.ok) {
      setError(t(errorLabel(r.code)));
      return;
    }
    if (!items.some((i) => i.id === r.data.itemId)) {
      setError(t('inventory.errors.barcodeNotFound'));
      return;
    }
    setError(null);
    const patch = {
      itemId: r.data.itemId,
      unitId: r.data.case && packFor(r.data.itemId) !== null ? PACK : '',
    };
    const last = lines.at(-1);
    if (last && last.itemId === '') change(last.key, patch);
    else {
      setLines((ls) => [...ls, { ...emptyLine(nextKey), ...patch }]);
      setNextKey((k) => k + 1);
    }
  }

  const change = (key: number, patch: Partial<Line>) => {
    setPosted(null);
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setChecked(true);
    if (invalid || (kind === 'transfer' && from === to)) {
      setError(
        t(
          kind === 'transfer' && from === to
            ? 'inventory.errors.sameWarehouse'
            : 'inventory.page.invalid',
        ),
      );
      return;
    }
    setBusy(true);
    setError(null);
    const noteText = note.trim() ? { note: note.trim() } : {};
    const result =
      kind === 'receive'
        ? await postReceipt(store, action, {
            warehouseId: from,
            ...(supplier.trim() ? { supplier: supplier.trim() } : {}),
            ...noteText,
            lines: filled.map((l) => ({
              itemId: l.itemId,
              quantity: l.quantity.trim(),
              unitCost: l.unitCost.trim(),
              ...(l.unitId === PACK
                ? { inPacks: true as const }
                : l.unitId
                  ? { unitId: l.unitId }
                  : {}),
              ...(l.expiresOn ? { expiresOn: l.expiresOn } : {}),
              ...(l.lotNumber.trim() && tracksLots(l.itemId)
                ? { lotNumber: l.lotNumber.trim().slice(0, 64) }
                : {}),
            })),
          })
        : kind === 'adjust'
          ? await postAdjustment(store, action, {
              warehouseId: from,
              reason,
              ...noteText,
              lines: filled.map((l) => ({ itemId: l.itemId, quantity: l.quantity.trim() })),
            })
          : await postTransfer(store, action, {
              fromWarehouseId: from,
              toWarehouseId: to,
              ...noteText,
              lines: filled.map((l) => ({
                itemId: l.itemId,
                quantity: l.quantity.trim(),
                ...(l.unitId === PACK ? { inPacks: true as const } : {}),
              })),
            });
    setBusy(false);
    if (result.ok && result.data) {
      setPosted(t('inventory.page.posted', { number: result.data.number }));
      setLines([emptyLine(nextKey)]);
      setNextKey((k) => k + 1);
      setSupplier('');
      setNote('');
      setChecked(false);
      data.reload();
    } else if (!result.ok) {
      setError(t(errorLabel(result.code)));
    }
  }

  const warehouseSelect = (
    value: string,
    onChange: (v: string) => void,
    labelKey:
      | 'inventory.fields.warehouse'
      | 'inventory.fields.fromWarehouse'
      | 'inventory.fields.toWarehouse',
    testId: string,
  ) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`${id}-${testId}`}>{t(labelKey)}</Label>
      <Select
        id={`${id}-${testId}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
      >
        {warehouses.map((w) => (
          <option key={w.id} value={w.id}>
            {label(w.id)}
          </option>
        ))}
      </Select>
    </div>
  );

  return (
    <form className="flex max-w-4xl flex-col gap-5" onSubmit={(e) => void submit(e)} noValidate>
      <Card className="grid gap-4 p-4 sm:grid-cols-2">
        {kind === 'transfer' ? (
          <>
            {warehouseSelect(from, setFrom, 'inventory.fields.fromWarehouse', 'doc-from')}
            {warehouseSelect(to, setTo, 'inventory.fields.toWarehouse', 'doc-to')}
          </>
        ) : (
          warehouseSelect(from, setFrom, 'inventory.fields.warehouse', 'doc-warehouse')
        )}
        {kind === 'receive' && (
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-supplier`}>{t('inventory.fields.supplier')}</Label>
            <Input
              id={`${id}-supplier`}
              value={supplier}
              maxLength={100}
              onChange={(e) => setSupplier(e.target.value)}
              data-testid="doc-supplier"
            />
          </div>
        )}
        {kind === 'adjust' && (
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-reason`}>{t('inventory.fields.reason')}</Label>
            <Select
              id={`${id}-reason`}
              value={reason}
              onChange={(e) => setReason(e.target.value as AdjustmentReason)}
              data-testid="doc-reason"
            >
              {ADJUSTMENT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {t(`inventory.reasons.${r}`)}
                </option>
              ))}
            </Select>
          </div>
        )}
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor={`${id}-note`}>{t('inventory.fields.note')}</Label>
          <Input
            id={`${id}-note`}
            value={note}
            maxLength={INVENTORY_NOTE_MAX_LENGTH}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        {kind === 'adjust' && (
          <p className="text-sm text-muted-foreground">{t('inventory.page.adjustHint')}</p>
        )}
        <ul className="flex flex-col gap-3">
          {lines.map((line, index) => {
            const problems = checked
              ? lineProblems(line)
              : { item: false, quantity: false, cost: false, expiry: false };
            const unit = unitOf(line.itemId);
            const lineUnits = unitsFor(line.itemId);
            const chosenUnit = lineUnits.find((u) => u.id === line.unitId);
            const perPack = packFor(line.itemId);
            const inPacks = line.unitId === PACK && perPack !== null;
            const value =
              kind === 'receive' ? lineValue(line.quantity.trim(), line.unitCost.trim()) : null;
            const itemName = items.find((i) => i.id === line.itemId)?.name ?? String(index + 1);
            return (
              <li
                key={line.key}
                className={cn(
                  'grid grid-cols-2 items-end gap-2',
                  kind === 'receive'
                    ? 'sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]'
                    : 'sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]',
                )}
                data-testid="doc-line"
              >
                <div className="col-span-2 grid gap-1.5 sm:col-span-1">
                  <Label htmlFor={`${id}-item-${line.key}`}>{t('inventory.fields.item')}</Label>
                  <Select
                    id={`${id}-item-${line.key}`}
                    value={line.itemId}
                    aria-invalid={problems.item || undefined}
                    onChange={(e) => change(line.key, { itemId: e.target.value, unitId: '' })}
                    data-testid="doc-item"
                  >
                    <option value="">{t('inventory.page.chooseItem')}</option>
                    {items.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-qty-${line.key}`}>
                    {t('inventory.fields.quantity')}
                    {inPacks
                      ? ` (${t('inventory.packs.cases')})`
                      : chosenUnit
                        ? ` (${chosenUnit.symbol})`
                        : unit && ` (${t(`inventory.units.${unit}`)})`}
                  </Label>
                  <div className="flex gap-1.5">
                    <Input
                      id={`${id}-qty-${line.key}`}
                      inputMode="decimal"
                      value={line.quantity}
                      aria-invalid={problems.quantity || undefined}
                      className={cn(
                        'min-w-0 tabular-nums',
                        problems.quantity && 'border-destructive',
                      )}
                      onChange={(e) =>
                        change(line.key, { quantity: e.target.value.replace(',', '.') })
                      }
                      data-testid="doc-quantity"
                    />
                    {(lineUnits.length > 0 || perPack !== null) && unit && (
                      <Select
                        value={line.unitId}
                        aria-label={t('inventory.uom.lineUnit')}
                        className="w-24 shrink-0"
                        onChange={(e) => change(line.key, { unitId: e.target.value })}
                        data-testid="doc-unit"
                      >
                        <option value="">{t(`inventory.units.${unit}`)}</option>
                        {perPack !== null && (
                          <option value={PACK}>
                            {t('inventory.packs.case', { count: perPack })}
                          </option>
                        )}
                        {lineUnits.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.symbol}
                          </option>
                        ))}
                      </Select>
                    )}
                  </div>
                  {inPacks && unit && (
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {t('inventory.packs.equals', {
                        count: perPack,
                        unit: t(`inventory.units.${unit}`),
                      })}
                    </p>
                  )}
                  {chosenUnit && unit && (
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {t('inventory.uom.equals', {
                        symbol: chosenUnit.symbol,
                        factor: shortQuantity(chosenUnit.factor),
                        base: t(`inventory.units.${unit}`),
                      })}
                    </p>
                  )}
                </div>
                {kind === 'receive' ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${id}-cost-${line.key}`}>
                      {t('inventory.fields.unitCost')}
                      {inPacks && ` (${t('inventory.packs.perCase')})`}
                      {chosenUnit && ` (${t('inventory.uom.per', { symbol: chosenUnit.symbol })})`}
                    </Label>
                    <Input
                      id={`${id}-cost-${line.key}`}
                      inputMode="decimal"
                      value={line.unitCost}
                      aria-invalid={problems.cost || undefined}
                      className={cn('tabular-nums', problems.cost && 'border-destructive')}
                      onChange={(e) =>
                        change(line.key, { unitCost: e.target.value.replace(',', '.') })
                      }
                      data-testid="doc-cost"
                    />
                  </div>
                ) : (
                  <span className="hidden sm:block" />
                )}
                {kind === 'receive' && (
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${id}-expiry-${line.key}`}>
                      {t('inventory.fields.expiresOn')}
                    </Label>
                    <Input
                      id={`${id}-expiry-${line.key}`}
                      type="date"
                      value={line.expiresOn}
                      aria-invalid={problems.expiry || undefined}
                      className={cn(problems.expiry && 'border-destructive')}
                      onChange={(e) => change(line.key, { expiresOn: e.target.value })}
                      data-testid="doc-expiry"
                    />
                    {tracksLots(line.itemId) && (
                      <Input
                        value={line.lotNumber}
                        maxLength={64}
                        placeholder={t('inventory.lots.lotNumber')}
                        aria-label={t('inventory.lots.lotNumber')}
                        onChange={(e) => change(line.key, { lotNumber: e.target.value })}
                        data-testid="doc-lot"
                      />
                    )}
                  </div>
                )}
                <div className="flex items-center justify-end gap-2">
                  {value && (
                    <span className="text-sm tabular-nums text-muted-foreground">
                      {money(value)}
                    </span>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    className="size-11 px-0"
                    disabled={lines.length === 1}
                    aria-label={t('inventory.page.removeLine', { name: itemName })}
                    onClick={() => setLines((ls) => ls.filter((l) => l.key !== line.key))}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button
            type="button"
            variant="outline"
            className="gap-2"
            onClick={() => {
              setLines((ls) => [...ls, emptyLine(nextKey)]);
              setNextKey((k) => k + 1);
            }}
            data-testid="doc-add-line"
          >
            <Plus aria-hidden />
            {t('inventory.page.addLine')}
          </Button>
          {kind !== 'adjust' && <BarcodeScanButton onCode={(code) => void scanned(code)} />}
          {total !== null && (
            <p className="font-semibold tabular-nums" data-testid="doc-total">
              {t('inventory.page.lineTotal', { value: money(total) })}
            </p>
          )}
        </div>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          className="min-h-11"
          disabled={busy || !data.can(KEYS[kind])}
          data-testid="doc-post"
        >
          {t('inventory.page.post')}
        </Button>
        <Notice text={error} tone="error" />
        <Notice text={posted} tone="info" />
      </div>
    </form>
  );
}
