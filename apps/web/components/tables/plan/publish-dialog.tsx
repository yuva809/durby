'use client';

import type {
  FloorPlanResolution,
  PublishCheckResponse,
  TableField,
  TableInUseReason,
  TableShape,
} from '@durby/shared';
import { useState } from 'react';
import { Notice } from '../../../app/auth-layout';
import { useT } from '../../../app/labels-provider';
import { useAuth } from '../../../app/providers';
import { errorLabel } from '../../../lib/auth/errors';
import { checkPublish, publishPlan } from '../../../lib/pos/floor-plan-api';
import { useActionKey } from '../../../lib/use-action-key';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '../../ui/dialog';

type T = ReturnType<typeof useT>;
type Value = string | number | null;

/**
 * Publishing a version (docs/modules/pos.md → D1): asks the api what it would do, then shows the new and changed
 * tables (a conflict needs a choice), renames of tables in use (a warning), tables off the plan to archive (on by
 * default for tables the live plan had; never one in use) and the combinations archived with them.
 */
export function PublishDialog({
  areaId,
  version,
  tableCount,
  disabled,
  disabledReason,
  onDone,
}: {
  areaId: string;
  version: number;
  /** Tables on the plan. */
  tableCount: number;
  /** Publishing isn't possible now (nothing new, or `disabledReason`): the button stays off. */
  disabled: boolean;
  /** Why, when there is a reason to tell. */
  disabledReason: string | null;
  onDone: (archived: number) => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const publishKey = useActionKey();
  const [open, setOpen] = useState(false);
  const [check, setCheck] = useState<PublishCheckResponse | null>(null);
  const [archive, setArchive] = useState<ReadonlySet<string>>(new Set());
  const [choices, setChoices] = useState<ReadonlyMap<string, FloorPlanResolution['use']>>(
    new Map(),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setCheck(null);
    setError(null);
    const result = await checkPublish(store, areaId, version);
    if (!result.ok) {
      setError(t(errorLabel(result.code)));
      return;
    }
    setCheck(result.data);
    setArchive(
      new Set(
        result.data.offPlan
          .filter((o) => o.wasOnPlan && o.blockers.length === 0)
          .map((o) => o.tableId),
      ),
    );
    setChoices(new Map());
  }

  const conflicts = (check?.changes ?? []).flatMap((c) =>
    c.fields.filter((f) => f.conflict).map((f) => `${c.tableId}:${f.field}`),
  );
  const unresolved = conflicts.some((key) => !choices.has(key));

  async function publish() {
    if (!check) return;
    setBusy(true);
    setError(null);
    const resolutions = [...choices].map(([key, use]) => {
      const [tableId, field] = key.split(':') as [string, TableField];
      return { tableId, field, use };
    });
    const result = await publishPlan(store, publishKey, areaId, version, {
      archive: [...archive],
      resolutions,
    });
    setBusy(false);
    if (result.ok) {
      setOpen(false);
      onDone(archive.size);
      return;
    }
    setError(t(errorLabel(result.code)));
    // Something changed since the check (a booking, an order, an edit): check again.
    if (['pos.table_in_use', 'pos.floor_plan_conflict'].includes(result.code)) await load();
  }

  if (disabled) {
    return (
      <Button disabled title={disabledReason ?? undefined} data-testid="plan-publish">
        {t('pos.plan.publish')}
      </Button>
    );
  }

  const created = check?.created ?? [];
  const combinations = (check?.combinations ?? []).filter((c) =>
    c.tableIds.some((id) => archive.has(id)),
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void load();
      }}
    >
      <DialogTrigger asChild>
        <Button data-testid="plan-publish">{t('pos.plan.publish')}</Button>
      </DialogTrigger>
      <DialogContent
        closeLabel={t('platform.common.close')}
        className="max-h-[85vh] overflow-y-auto sm:max-w-xl"
        data-testid="publish-dialog"
      >
        <DialogTitle>{t('pos.plan.publishTitle', { version: String(version) })}</DialogTitle>
        <DialogDescription>
          {t('pos.plan.publishText', { count: String(tableCount) })}
        </DialogDescription>
        {check === null && error === null ? (
          <p className="text-sm text-muted-foreground">{t('pos.plan.publishDialog.checking')}</p>
        ) : null}
        {check ? (
          <div className="flex flex-col gap-4 text-sm">
            {created.length > 0 ? (
              <p data-testid="publish-created">
                {t('pos.plan.publishDialog.created', {
                  names: created.map((c) => c.name).join(', '),
                })}
              </p>
            ) : null}

            {check.changes.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="publish-changes">
                <h3 className="font-medium">{t('pos.plan.publishDialog.changes')}</h3>
                <ul className="flex flex-col gap-2">
                  {check.changes.map((c) => (
                    <li key={c.tableId} className="flex flex-col gap-1">
                      <span className="font-medium">{c.name}</span>
                      {c.fields.map((f) => {
                        const key = `${c.tableId}:${f.field}`;
                        return (
                          <div key={f.field} className="flex flex-col gap-1 pl-3">
                            <span>
                              {fieldName(t, f.field)}: {show(t, f.field, f.from)} →{' '}
                              {show(t, f.field, f.to)}
                            </span>
                            {f.conflict ? (
                              <fieldset
                                className="flex flex-col gap-1 rounded-md border border-destructive/40 p-2"
                                data-testid="publish-conflict"
                              >
                                <legend className="px-1 text-xs text-destructive">
                                  {t('pos.plan.publishDialog.conflict')}
                                </legend>
                                {(['plan', 'current'] as const).map((use) => (
                                  <label key={use} className="flex items-center gap-2">
                                    <input
                                      type="radio"
                                      name={key}
                                      checked={choices.get(key) === use}
                                      onChange={() =>
                                        setChoices((current) => new Map(current).set(key, use))
                                      }
                                    />
                                    {use === 'plan'
                                      ? t('pos.plan.publishDialog.usePlan', {
                                          value: show(t, f.field, f.to),
                                        })
                                      : t('pos.plan.publishDialog.useCurrent', {
                                          value: show(t, f.field, f.current),
                                        })}
                                  </label>
                                ))}
                              </fieldset>
                            ) : null}
                          </div>
                        );
                      })}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {check.renames.some((r) => r.reasons.length > 0) ? (
              <section className="flex flex-col gap-1" data-testid="publish-renames">
                <h3 className="font-medium">{t('pos.plan.publishDialog.renames')}</h3>
                {check.renames
                  .filter((r) => r.reasons.length > 0)
                  .map((r) => (
                    <p key={r.tableId} className="text-muted-foreground">
                      {r.from} → {r.to} (
                      {r.reasons.map((reason) => reasonLabel(t, reason)).join(', ')})
                    </p>
                  ))}
              </section>
            ) : null}

            {check.offPlan.length > 0 ? (
              <section className="flex flex-col gap-2" data-testid="publish-off-plan">
                <h3 className="font-medium">{t('pos.plan.publishDialog.offPlan')}</h3>
                <p className="text-muted-foreground">{t('pos.plan.publishDialog.offPlanHint')}</p>
                {check.offPlan.map((o) => {
                  const id = `archive-${o.tableId}`;
                  const blocked = o.blockers.length > 0;
                  return (
                    <div key={o.tableId} className="flex flex-col gap-0.5">
                      <label htmlFor={id} className="flex items-center gap-2">
                        <Checkbox
                          id={id}
                          disabled={blocked}
                          checked={archive.has(o.tableId)}
                          data-testid="publish-archive"
                          onCheckedChange={(checked) =>
                            setArchive((current) => {
                              const next = new Set(current);
                              if (checked === true) next.add(o.tableId);
                              else next.delete(o.tableId);
                              return next;
                            })
                          }
                        />
                        {t('pos.plan.publishDialog.archive', { name: o.name })}
                      </label>
                      {blocked ? (
                        <span className="pl-6 text-xs text-muted-foreground">
                          {t('pos.plan.publishDialog.blocked', {
                            reasons: o.blockers.map((b) => reasonLabel(t, b)).join(', '),
                          })}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </section>
            ) : null}

            {combinations.length > 0 ? (
              <p data-testid="publish-combinations">
                {t('pos.plan.publishDialog.combinations', {
                  names: combinations.map((c) => c.name).join(', '),
                })}
              </p>
            ) : null}

            {created.length + check.changes.length + check.offPlan.length + check.renames.length ===
            0 ? (
              <p className="text-muted-foreground">{t('pos.plan.publishDialog.nothing')}</p>
            ) : null}
          </div>
        ) : null}
        <Notice text={error} tone="error" />
        {unresolved ? (
          <p className="text-sm text-muted-foreground">{t('pos.plan.publishDialog.chooseAll')}</p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {t('pos.plan.publishDialog.cancel')}
          </Button>
          <Button
            disabled={busy || check === null || unresolved}
            onClick={() => void publish()}
            data-testid="publish-confirm"
          >
            {t('pos.plan.publish')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function fieldName(t: T, field: TableField): string {
  switch (field) {
    case 'name':
      return t('pos.fields.name');
    case 'seats':
      return t('pos.fields.seats');
    case 'shape':
      return t('pos.plan.table.shape');
    case 'bookingMode':
      return t('pos.plan.table.bookingMode');
    case 'minParty':
      return t('pos.plan.table.minCovers');
    case 'maxParty':
      return t('pos.plan.table.maxCovers');
  }
}

/** A field's value as people read it. */
export function show(t: T, field: TableField, value: Value): string {
  if (value === null) return field === 'maxParty' ? t('pos.plan.table.maxCoversEmpty') : '—';
  if (field === 'shape') return t(`pos.tableShapes.${value as TableShape}`);
  if (field === 'bookingMode') return t(bookingModeLabel(String(value)));
  return String(value);
}

export const bookingModeLabel = (mode: string) =>
  mode === 'staff_only'
    ? 'reservations.bookingModes.staffOnly'
    : mode === 'walk_in_only'
      ? 'reservations.bookingModes.walkInOnly'
      : 'reservations.bookingModes.all';

function reasonLabel(t: T, reason: TableInUseReason | 'booking_today'): string {
  switch (reason) {
    case 'open_order':
      return t('pos.plan.publishDialog.reason.openOrder');
    case 'booking':
      return t('pos.plan.publishDialog.reason.booking');
    case 'booking_today':
      return t('pos.plan.publishDialog.reason.bookingToday');
  }
}
