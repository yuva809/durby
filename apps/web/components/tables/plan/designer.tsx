'use client';

import {
  type AreaFloorPlanResponse,
  type DiningTable,
  FLOOR_PLAN_PIECES,
  type FloorPlanBox,
  type FloorPlanLayout,
  overlappingTables,
  type ReservationTable,
  rotationOf,
  TABLE_PRESET_KEYS,
} from '@durby/shared';
import { Redo2, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useMemo, useReducer, useState } from 'react';
import { Notice } from '../../../app/auth-layout';
import { useT } from '../../../app/labels-provider';
import { useAuth } from '../../../app/providers';
import { errorLabel } from '../../../lib/auth/errors';
import { loadTables } from '../../../lib/pos/api';
import {
  loadAreaPlan,
  loadPlanVersion,
  restorePlan,
  savePlan,
} from '../../../lib/pos/floor-plan-api';
import {
  editorReducer,
  EMPTY_LAYOUT,
  initialEditor,
  sameLayout,
  withExisting,
  withoutGone,
} from '../../../lib/pos/plan-editor';
import { chairsFor, crowdedTables, seatingOf } from '../../../lib/pos/chairs';
import {
  BOOKING_DEFAULTS,
  commonPrefix,
  type CurrentTables,
  lookOf,
  nextName,
  type TableValues,
} from '../../../lib/pos/plan-tables';
import { loadRuleTables } from '../../../lib/reservations/api';
import { useActionKey } from '../../../lib/use-action-key';
import { Field } from '../../form-dialog';
import { Button } from '../../ui/button';
import { Label } from '../../ui/label';
import { Select } from '../../ui/select';
import { DesignerCanvas } from './designer-canvas';
import { GenerateDialog } from './generate-dialog';
import { HistoryPanel } from './history-panel';
import { PlanView, TableShapeBox } from './plan-canvas';
import { PublishDialog } from './publish-dialog';
import { DraftInput, TablePanel } from './table-panel';

/** Room shapes to choose by hand; the generator makes any. */
const ROOMS = {
  wide2: { width: 1000, height: 500 },
  wide: { width: 1000, height: 600 },
  classic: { width: 1000, height: 750 },
  square: { width: 1000, height: 1000 },
  tall: { width: 600, height: 1000 },
} as const;
const ROOM_KEYS = Object.keys(ROOMS) as (keyof typeof ROOMS)[];

export interface PlanAccess {
  canManage: boolean;
  canCreate: boolean;
  /** Booking rules (covers, booking mode) can be read: the `reservations` feature and `reservations.bookings.read`. */
  canReadRules?: boolean;
  /** …and set in the plan: also `reservations.setup.edit`. */
  canBook?: boolean;
}

/** The location's tables now, with their booking rules (defaults without them). */
export function currentTables(
  tables: readonly DiningTable[],
  rules: readonly ReservationTable[],
): CurrentTables {
  const ruleOf = new Map(rules.map((r) => [r.id, r]));
  return new Map(
    tables.map((x) => {
      const rule = ruleOf.get(x.id);
      return [
        x.id,
        {
          name: x.name,
          seats: x.seats,
          shape: x.shape,
          bookingMode: rule?.bookingMode ?? BOOKING_DEFAULTS.bookingMode,
          minParty: rule?.minParty ?? BOOKING_DEFAULTS.minParty,
          maxParty: rule?.maxParty ?? BOOKING_DEFAULTS.maxParty,
        } satisfies TableValues,
      ];
    }),
  );
}

/** A plan to look at, with the names and looks its tables have now. */
export function PlanPicture({
  layout,
  tables,
}: {
  layout: FloorPlanLayout;
  tables: ReadonlyMap<string, DiningTable>;
}) {
  const t = useT();
  return (
    <PlanView
      layout={layout}
      label={t('pos.plan.canvas')}
      renderTable={(item) => {
        const table = item.tableId ? tables.get(item.tableId) : undefined;
        const look = lookOf(item, currentTables(table ? [table] : [], []));
        return look ? (
          <TableShapeBox
            shape={look.shape}
            color={table?.color ?? 'neutral'}
            className={item.create ? 'border-dashed' : undefined}
            look={{
              width: item.width,
              height: item.height,
              rotation: item.rotation,
              seats: look.seats,
              chairs: true,
              seating: seatingOf(layout).get(item.key),
              chairTone: 'text-muted-foreground/40',
            }}
          >
            <span className="text-sm font-semibold">{look.name}</span>
            <span className="text-xs text-muted-foreground">{look.seats}</span>
          </TableShapeBox>
        ) : null;
      }}
    />
  );
}

/** The floor plan designer of one area (docs/modules/pos.md → Step 8, ADR 0073). */
export function Designer({
  initialPlan,
  initialTables,
  access,
}: {
  initialPlan: AreaFloorPlanResponse;
  /** Every table in service at the location. */
  initialTables: DiningTable[];
  access: PlanAccess;
}) {
  const t = useT();
  const { store } = useAuth();
  const id = useId();
  const saveKey = useActionKey();
  const restoreKey = useActionKey();
  const [plan, setPlan] = useState(initialPlan);
  const [allTables, setAllTables] = useState(initialTables);
  const [state, dispatch] = useReducer(editorReducer, null, () =>
    initialEditor(startLayout(initialPlan, initialTables)),
  );
  const [preview, setPreview] = useState<{ version: number; layout: FloorPlanLayout } | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rules, setRules] = useState<ReservationTable[]>([]);

  const area = plan.area;
  useEffect(() => {
    if (!access.canReadRules) return;
    let live = true;
    void loadRuleTables(store, area.locationId).then((result) => {
      if (live && result.ok) setRules(result.data);
    });
    return () => {
      live = false;
    };
  }, [store, area.locationId, access.canReadRules, allTables]);
  const mine = allTables.filter((x) => x.areaId === area.id);
  const byId = new Map(mine.map((x) => [x.id, x]));
  const { layout } = state;
  const saved = plan.latest?.layout ?? EMPTY_LAYOUT;
  const dirty = !sameLayout(layout, saved);
  const latest = plan.latest?.version ?? 0;
  const unplaced = mine.filter((x) => !layout.tables.some((item) => item.tableId === x.id));
  const creates = layout.tables.flatMap((item) => (item.create ? [item.create.name] : []));
  const current = useMemo(() => currentTables(allTables, rules), [allTables, rules]);
  const looks = useMemo(
    () =>
      new Map(
        layout.tables.flatMap((item) => {
          const look = lookOf(item, current);
          return look ? [[item.key, look] as const] : [];
        }),
      ),
    [layout, current],
  );
  const onPlan = new Set(layout.tables.flatMap((item) => (item.tableId ? [item.tableId] : [])));
  // Names in use at the location that this plan doesn't set: tables elsewhere, and this area's off the plan.
  const taken = useMemo(
    () => new Set(allTables.filter((x) => !onPlan.has(x.id)).map((x) => x.name)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onPlan follows the layout
    [allTables, layout],
  );
  const presetName = () =>
    nextName(
      `${commonPrefix([...looks.values()].map((l) => l.name))}0`,
      new Set([...taken, ...[...looks.values()].map((l) => l.name)]),
    );
  const gone = plan.latest
    ? plan.latest.layout.tables.length -
      withoutGone(plan.latest.layout, new Set(byId.keys())).tables.length
    : 0;

  useLeaveWarning(dirty, t('pos.plan.leave'));
  useUndoKeys(dispatch);

  /** The newest plan and tables; `restart`: the editor starts over from them. */
  async function refresh(restart: boolean): Promise<void> {
    const [nextPlan, nextTables] = await Promise.all([
      loadAreaPlan(store, area.id),
      loadTables(store, area.locationId),
    ]);
    if (!nextPlan.ok || !nextTables.ok) {
      const failed = nextPlan.ok ? nextTables : nextPlan;
      setNotice({ text: failed.ok ? '' : t(errorLabel(failed.code)), tone: 'error' });
      return;
    }
    setPlan(nextPlan.data);
    setAllTables(nextTables.data);
    if (!restart) return;
    setConflict(false);
    setPreview(null);
    setNotice(null);
    dispatch({ type: 'load', layout: startLayout(nextPlan.data, nextTables.data) });
  }

  async function save() {
    setBusy(true);
    setNotice(null);
    const result = await savePlan(store, saveKey, area.id, { baseVersion: latest, layout });
    if (result.ok && result.data) {
      // Right away, so that nothing looks unsaved while the history loads.
      setPlan((current) => ({ ...current, latest: result.data }));
      await refresh(false);
    } else if (!result.ok && result.code === 'pos.floor_plan_changed') {
      setConflict(true);
    } else if (!result.ok) {
      setNotice({ text: t(errorLabel(result.code)), tone: 'error' });
    }
    setBusy(false);
  }

  async function view(version: number) {
    const result = await loadPlanVersion(store, area.id, version);
    if (result.ok) setPreview(result.data);
    else setNotice({ text: t(errorLabel(result.code)), tone: 'error' });
  }

  const publishBlocked = dirty
    ? t('pos.plan.publishSaveFirst')
    : creates.length > 0 && !access.canCreate
      ? t('pos.plan.publishNoCreate')
      : null;
  const publishable = latest > 0 && (dirty || plan.live?.version !== latest);
  const nameOf = (key: string) => looks.get(key)?.name ?? '';
  const overlaps = [...overlappingTables(layout)].map(nameOf);
  // Chairs that touch: a soft hint (Feature C). Memoised on the layout and the tables, not on each render.
  const crowdedKeys = useMemo(() => {
    // The chairs as drawn (D1-0): none on sides that touch something, so only chairs that are there count.
    const seating = seatingOf(layout);
    return crowdedTables(layout, (item) => {
      const look = looks.get(item.key);
      return look
        ? chairsFor(look.shape, look.seats, item.width, item.height, seating.get(item.key))
        : [];
    });
  }, [layout, looks]);
  const crowded = [...crowdedKeys].map(nameOf);
  const room = ROOM_KEYS.find(
    (r) => ROOMS[r].width === layout.room.width && ROOMS[r].height === layout.room.height,
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <Link href="/tables" className="text-sm text-muted-foreground hover:underline">
            {t('pos.plan.back')}
          </Link>
          <h1 className="text-2xl font-semibold">{t('pos.plan.title', { area: area.name })}</h1>
          <p className="text-sm text-muted-foreground" data-testid="plan-status">
            {plan.live
              ? t('pos.plan.liveVersion', { version: String(plan.live.version) })
              : t('pos.plan.notLive')}
            {' · '}
            {dirty
              ? t('pos.plan.unsaved')
              : latest > 0
                ? t('pos.plan.savedVersion', { version: String(latest) })
                : t('pos.plan.history.empty')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <GenerateDialog
            existing={mine}
            takenNames={allTables.filter((x) => x.areaId !== area.id).map((x) => x.name)}
            onDraft={(draft) => {
              setPreview(null);
              dispatch({ type: 'replace', layout: draft });
            }}
          />
          <Button
            onClick={() => void save()}
            disabled={busy || !dirty || preview !== null}
            data-testid="plan-save"
          >
            {t('pos.plan.save')}
          </Button>
          <PublishDialog
            areaId={area.id}
            version={latest}
            tableCount={layout.tables.length}
            disabled={!publishable || publishBlocked !== null}
            disabledReason={publishBlocked}
            onDone={(archived) =>
              void refresh(true).then(() =>
                setNotice(
                  (n) =>
                    n ?? {
                      text:
                        archived > 0
                          ? `${t('pos.plan.published')} ${t('pos.plan.publishDialog.archived', { count: String(archived) })}`
                          : t('pos.plan.published'),
                      tone: 'info',
                    },
                ),
              )
            }
          />
        </div>
      </div>

      {conflict ? (
        <div className="flex flex-wrap items-center gap-3" data-testid="plan-conflict">
          <Notice text={t('pos.plan.changed')} tone="error" />
          <Button variant="outline" onClick={() => void refresh(true)}>
            {t('pos.plan.loadNewest')}
          </Button>
        </div>
      ) : null}
      <Notice text={notice?.text ?? null} tone={notice?.tone ?? 'info'} />
      {creates.length > 0 && !access.canCreate ? (
        <p className="text-sm text-muted-foreground">{t('pos.plan.publishNoCreate')}</p>
      ) : null}
      {gone > 0 && !preview ? (
        <p className="text-sm text-muted-foreground" data-testid="plan-gone">
          {t('pos.plan.gone', { count: String(gone) })}
        </p>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-3">
          {preview ? (
            <>
              <div className="flex flex-wrap items-center gap-3" data-testid="plan-preview">
                <span className="text-sm">
                  {t('pos.plan.history.viewing', { version: String(preview.version) })}
                </span>
                <Button variant="outline" onClick={() => setPreview(null)}>
                  {t('pos.plan.history.backToEditing')}
                </Button>
              </div>
              <PlanPicture layout={preview.layout} tables={byId} />
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2" data-testid="plan-tools">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label={t('pos.plan.undo')}
                  disabled={state.past.length === 0}
                  onClick={() => dispatch({ type: 'undo' })}
                >
                  <Undo2 aria-hidden />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label={t('pos.plan.redo')}
                  disabled={state.future.length === 0}
                  onClick={() => dispatch({ type: 'redo' })}
                >
                  <Redo2 aria-hidden />
                </Button>
                <Select
                  aria-label={t('pos.plan.addTable')}
                  className="w-auto"
                  value=""
                  data-testid="plan-add-table"
                  onChange={(e) => {
                    const preset = TABLE_PRESET_KEYS.find((k) => k === e.target.value);
                    if (preset) dispatch({ type: 'addPreset', preset, name: presetName() });
                  }}
                >
                  <option value="">{t('pos.plan.addTable')}</option>
                  {TABLE_PRESET_KEYS.map((k) => (
                    <option key={k} value={k}>
                      {t(`pos.plan.presets.${k}`)}
                    </option>
                  ))}
                </Select>
                {FLOOR_PLAN_PIECES.map((kind) => (
                  <Button
                    key={kind}
                    variant="outline"
                    data-testid={`plan-add-${kind}`}
                    onClick={() => dispatch({ type: 'addPiece', kind })}
                  >
                    {t('pos.plan.addItem', { item: t(`pos.plan.pieces.${kind}`) })}
                  </Button>
                ))}
                <span className="flex items-center gap-2">
                  <Label htmlFor={`${id}-room`}>{t('pos.plan.room')}</Label>
                  <Select
                    id={`${id}-room`}
                    className="w-auto"
                    value={room ?? ''}
                    onChange={(e) => {
                      const next = ROOM_KEYS.find((r) => r === e.target.value);
                      if (next) dispatch({ type: 'room', room: { ...ROOMS[next] } });
                    }}
                  >
                    {room ? null : <option value="">{t('pos.plan.rooms.custom')}</option>}
                    {ROOM_KEYS.map((r) => (
                      <option key={r} value={r}>
                        {t(`pos.plan.rooms.${r}`)}
                      </option>
                    ))}
                  </Select>
                </span>
              </div>
              <DesignerCanvas
                state={state}
                dispatch={dispatch}
                tables={byId}
                looks={looks}
                crowded={crowdedKeys}
              />
              {overlaps.length > 0 ? (
                <p role="status" className="text-sm text-destructive" data-testid="plan-overlaps">
                  {t('pos.plan.overlaps', { names: overlaps.join(', ') })}
                </p>
              ) : null}
              {crowded.length > 0 ? (
                // Soft: it never blocks saving or publishing.
                <p
                  role="status"
                  className="text-sm text-muted-foreground"
                  data-testid="plan-crowded"
                >
                  {t('pos.plan.crowded', { names: crowded.join(', ') })}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {layout.tables.length + layout.pieces.length === 0
                  ? t('pos.plan.empty')
                  : t('pos.plan.keys')}
              </p>
            </>
          )}
        </div>

        <div className="flex flex-col gap-5">
          {preview ? null : (
            <>
              <TablePanel
                key={`panel:${state.selection.join()}`}
                state={state}
                dispatch={dispatch}
                current={current}
                taken={taken}
                canBook={access.canBook === true}
              />
              <Inspector
                key={`inspector:${state.selected ?? ''}`}
                state={state}
                dispatch={dispatch}
                name={state.selected ? selectedName(state, looks, t) : null}
              />
              <section className="flex flex-col gap-2" data-testid="plan-unplaced">
                <h2 className="text-sm font-medium">{t('pos.plan.notOnPlan')}</h2>
                {unplaced.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('pos.plan.allOnPlan')}</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {unplaced.map((x) => (
                      <Button
                        key={x.id}
                        variant="outline"
                        aria-label={t('pos.plan.placeTable', { name: x.name })}
                        onClick={() =>
                          dispatch({ type: 'addTable', tableId: x.id, seats: x.seats })
                        }
                      >
                        {x.name}
                      </Button>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
          <HistoryPanel
            plan={plan}
            canManage
            onView={(version) => void view(version)}
            restore={(version) => restorePlan(store, restoreKey, area.id, version, latest)}
            onRestored={() => void refresh(true)}
          />
        </div>
      </div>
    </div>
  );
}

type T = ReturnType<typeof useT>;
type EditorProps = Parameters<typeof DesignerCanvas>[0];

/** What the editor starts with: the newest version without tables that are gone; new ones that exist by now are those. */
function startLayout(plan: AreaFloorPlanResponse, tables: readonly DiningTable[]): FloorPlanLayout {
  if (!plan.latest) return EMPTY_LAYOUT;
  const here = tables.filter((x) => x.areaId === plan.area.id);
  return withExisting(withoutGone(plan.latest.layout, new Set(here.map((x) => x.id))), here);
}

function selectedName(
  state: EditorProps['state'],
  looks: ReadonlyMap<string, TableValues>,
  t: T,
): string | null {
  const { layout, selected } = state;
  const piece = layout.pieces.find((p) => p.key === selected);
  if (piece) return t(`pos.plan.pieces.${piece.kind}`);
  return selected ? (looks.get(selected)?.name ?? null) : null;
}

/** Exact values of the selected item; a new table's name and seats; delete. */
function Inspector({
  state,
  dispatch,
  name,
}: Pick<EditorProps, 'state' | 'dispatch'> & { name: string | null }) {
  const t = useT();
  const id = useId();
  const { layout, selected, selection } = state;
  const table = layout.tables.find((x) => x.key === selected);
  const item = table ?? layout.pieces.find((p) => p.key === selected);
  if (selection.length > 1) {
    return (
      <Button
        variant="outline"
        data-testid="plan-remove"
        onClick={() => dispatch({ type: 'removeSelected' })}
      >
        {t('pos.plan.takeOff')}
      </Button>
    );
  }
  if (!item || name === null) {
    return (
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t('pos.plan.selected')}</h2>
        <p className="text-sm text-muted-foreground">{t('pos.plan.nothingSelected')}</p>
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-3" data-testid="plan-inspector">
      {table ? null : <h2 className="text-sm font-medium">{name}</h2>}
      <div className="grid grid-cols-2 gap-3">
        {(['x', 'y', 'width', 'height'] as const).map((side: keyof FloorPlanBox) => (
          <Field
            key={side}
            id={`${id}-${side}`}
            label={t(`pos.plan.fields.${side}`)}
            problem={null}
          >
            <DraftInput
              id={`${id}-${side}`}
              value={String(item[side])}
              commit={(text) => {
                // At an angle the unrotated corner may lie left of or above the room.
                if (!/^-?\d{1,4}$/.test(text.trim())) return false;
                dispatch({
                  type: 'place',
                  key: item.key,
                  box: { [side]: Number(text) },
                  exact: true,
                });
                return true;
              }}
            />
          </Field>
        ))}
      </div>
      <Field id={`${id}-rotation`} label={t('pos.plan.fields.rotation')} problem={null}>
        <DraftInput
          id={`${id}-rotation`}
          value={String(rotationOf(item))}
          commit={(text) => {
            if (!/^-?\d{1,4}$/.test(text.trim())) return false;
            dispatch({ type: 'rotate', key: item.key, rotation: Number(text) });
            return true;
          }}
        />
      </Field>
      <Button
        variant="outline"
        data-testid="plan-remove"
        onClick={() => dispatch({ type: 'remove', key: item.key })}
      >
        {t(table?.tableId ? 'pos.plan.takeOff' : 'pos.plan.removeItem')}
      </Button>
      {table?.tableId ? (
        <p className="text-xs text-muted-foreground">{t('pos.plan.takeOffHint')}</p>
      ) : null}
    </section>
  );
}

/** Asks before a link or the browser leaves with unsaved changes. */
function useLeaveWarning(dirty: boolean, text: string): void {
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    const click = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey) return;
      if (link.getAttribute('target') === '_blank') return;
      if (window.confirm(text)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('beforeunload', unload);
    // Before the app's own link handling.
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', click, true);
    };
  }, [dirty, text]);
}

/** Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z or Ctrl+Y, except while typing. */
function useUndoKeys(dispatch: EditorProps['dispatch']): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select'))
        return;
      const key = event.key.toLowerCase();
      const redo = key === 'y' || (key === 'z' && event.shiftKey);
      if (!redo && key !== 'z') return;
      event.preventDefault();
      dispatch({ type: redo ? 'redo' : 'undo' });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [dispatch]);
}
