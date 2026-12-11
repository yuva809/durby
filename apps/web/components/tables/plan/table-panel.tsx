'use client';

import {
  coversWarning,
  MAX_PARTY_SIZE,
  SEAT_SIDES,
  type SeatSides,
  TABLE_BOOKING_MODES,
  TABLE_MAX_SEATS,
  TABLE_NAME_MAX_LENGTH,
  TABLE_SHAPES,
} from '@durby/shared';
import { type Dispatch, useId, useState } from 'react';
import { useT } from '../../../app/labels-provider';
import type { EditorAction, EditorState } from '../../../lib/pos/plan-editor';
import { MAX_COPIES } from '../../../lib/pos/plan-editor';
import {
  commonPrefix,
  type CurrentTables,
  lookOf,
  readingOrder,
  type TableValues,
} from '../../../lib/pos/plan-tables';
import { Field } from '../../form-dialog';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Select } from '../../ui/select';
import { bookingModeLabel } from './publish-dialog';

/**
 * The table panel (docs/modules/pos.md → D1): one table, or what several selected tables share. Changes go into the
 * draft; publishing applies them. Booking fields only for people who may set them (`canBook`).
 */
export function TablePanel({
  state,
  dispatch,
  current,
  taken,
  canBook,
}: {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
  current: CurrentTables;
  /** Names of the location's tables in service that are not on this plan. */
  taken: ReadonlySet<string>;
  canBook: boolean;
}) {
  const t = useT();
  const id = useId();
  const { layout } = state;
  const items = layout.tables.filter((x) => state.selection.includes(x.key));
  const looks = items.flatMap((item) => {
    const look = lookOf(item, current);
    return look ? [{ item, look }] : [];
  });
  if (looks.length === 0) return null;
  const keys = looks.map(({ item }) => item.key);
  const single = looks.length === 1 ? looks[0]! : null;
  const edit = (fields: Partial<TableValues>) => dispatch({ type: 'edit', keys, fields, current });
  /** The value the tables share, or undefined when they differ. */
  const shared = <K extends keyof TableValues>(field: K): TableValues[K] | undefined => {
    const first = looks[0]!.look[field];
    return looks.every(({ look }) => look[field] === first) ? first : undefined;
  };
  const otherNames = new Set([
    ...taken,
    ...layout.tables.flatMap((x) => {
      if (keys.includes(x.key)) return [];
      const look = lookOf(x, current);
      return look ? [look.name] : [];
    }),
  ]);
  const fixedSides = looks.some(({ item }) => item.seatSides !== undefined);
  const shape = shared('shape');
  const seats = shared('seats');
  const minParty = shared('minParty');
  const maxParty = shared('maxParty');
  const bookingMode = shared('bookingMode');
  const above = looks.some(({ look }) => coversWarning(look) !== null);
  const pending = looks.some(({ item }) => item.update !== undefined);
  const mixed = t('pos.plan.table.mixed');

  return (
    <section className="flex flex-col gap-3" data-testid="table-panel">
      <h2 className="text-sm font-medium">
        {single
          ? `${single.look.name}${single.item.create ? ` · ${t('pos.plan.newTable')}` : ''}`
          : t('pos.plan.selectedCount', { count: String(looks.length) })}
      </h2>
      {pending ? (
        <p className="text-xs text-muted-foreground" data-testid="table-pending">
          {t('pos.plan.table.pending')}
        </p>
      ) : null}

      {single ? (
        <Field id={`${id}-name`} label={t('pos.fields.name')} problem={null}>
          <DraftInput
            id={`${id}-name`}
            value={single.look.name}
            maxLength={TABLE_NAME_MAX_LENGTH}
            commit={(text) => {
              const name = text.trim();
              if (name === '' || otherNames.has(name)) return false;
              edit({ name });
              return true;
            }}
            invalid={(text) => (otherNames.has(text.trim()) ? t('pos.plan.table.nameTaken') : null)}
          />
        </Field>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <span className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-shape`}>{t('pos.plan.table.shape')}</Label>
          <Select
            id={`${id}-shape`}
            value={shape ?? ''}
            data-testid="table-shape"
            onChange={(e) => {
              const next = TABLE_SHAPES.find((s) => s === e.target.value);
              if (next) edit({ shape: next });
            }}
          >
            {shape ? null : <option value="">{mixed}</option>}
            {TABLE_SHAPES.map((s) => (
              <option key={s} value={s}>
                {t(`pos.tableShapes.${s}`)}
              </option>
            ))}
          </Select>
        </span>
        <Field id={`${id}-seats`} label={t('pos.fields.seats')} problem={null}>
          <DraftInput
            id={`${id}-seats`}
            value={seats === undefined ? '' : String(seats)}
            placeholder={seats === undefined ? mixed : undefined}
            disabled={fixedSides}
            testId="table-seats"
            commit={(text) => {
              const n = whole(text);
              if (n === null || n < 1 || n > TABLE_MAX_SEATS) return false;
              edit({ seats: n });
              return true;
            }}
          />
        </Field>
      </div>

      <SeatSidesField
        single={single}
        anyRound={looks.some(({ look }) => look.shape === 'round')}
        fixedSides={fixedSides}
        onAuto={() => dispatch({ type: 'seatSides', keys, sides: null, current })}
        onSides={(sides) => dispatch({ type: 'seatSides', keys, sides, current })}
      />

      {canBook ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${id}-min`} label={t('pos.plan.table.minCovers')} problem={null}>
              <DraftInput
                id={`${id}-min`}
                value={minParty === undefined ? '' : String(minParty)}
                placeholder={minParty === undefined ? mixed : undefined}
                testId="table-min"
                commit={(text) => {
                  const n = whole(text);
                  if (n === null || n < 1 || n > MAX_PARTY_SIZE) return false;
                  edit({ minParty: n });
                  return true;
                }}
              />
            </Field>
            <Field id={`${id}-max`} label={t('pos.plan.table.maxCovers')} problem={null}>
              <DraftInput
                id={`${id}-max`}
                value={maxParty === undefined || maxParty === null ? '' : String(maxParty)}
                placeholder={maxParty === undefined ? mixed : t('pos.plan.table.maxCoversEmpty')}
                testId="table-max"
                commit={(text) => {
                  if (text.trim() === '') {
                    edit({ maxParty: null });
                    return true;
                  }
                  const n = whole(text);
                  if (n === null || n < 1 || n > MAX_PARTY_SIZE) return false;
                  edit({ maxParty: n });
                  return true;
                }}
              />
            </Field>
          </div>
          {looks.some(({ look }) => look.maxParty !== null && look.minParty > look.maxParty) ? (
            <p role="status" className="text-xs text-destructive">
              {t('pos.plan.table.coversOrder')}
            </p>
          ) : above ? (
            <p role="status" className="text-xs text-muted-foreground" data-testid="covers-warning">
              {t('pos.plan.table.coversAboveSeats')}
            </p>
          ) : null}
          <span className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-mode`}>{t('pos.plan.table.bookingMode')}</Label>
            <Select
              id={`${id}-mode`}
              value={bookingMode ?? ''}
              data-testid="table-booking-mode"
              onChange={(e) => {
                const next = TABLE_BOOKING_MODES.find((m) => m === e.target.value);
                if (next) edit({ bookingMode: next });
              }}
            >
              {bookingMode ? null : <option value="">{mixed}</option>}
              {TABLE_BOOKING_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(bookingModeLabel(m))}
                </option>
              ))}
            </Select>
          </span>
        </>
      ) : null}

      <Duplicate onDuplicate={(count) => dispatch({ type: 'duplicate', count, current, taken })} />
      <Renumber
        names={readingOrder(looks.map(({ item }) => item)).map(
          (item) => looks.find((l) => l.item.key === item.key)!.look.name,
        )}
        clashesWith={(names) => {
          const others = new Set(taken);
          for (const x of layout.tables) {
            if (keys.includes(x.key)) continue;
            const look = lookOf(x, current);
            if (look) others.add(look.name);
          }
          return names.filter((n) => others.has(n));
        }}
        onRenumber={(prefix, start) => dispatch({ type: 'renumber', prefix, start, current })}
      />
    </section>
  );
}

function SeatSidesField({
  single,
  anyRound,
  fixedSides,
  onAuto,
  onSides,
}: {
  single: { item: { seatSides?: SeatSides }; look: TableValues } | null;
  anyRound: boolean;
  fixedSides: boolean;
  onAuto: () => void;
  onSides: (sides: SeatSides) => void;
}) {
  const t = useT();
  const id = useId();
  if (anyRound) return null;
  const sides = single?.item.seatSides;
  return (
    <fieldset className="flex flex-col gap-2" data-testid="table-sides">
      <legend className="text-sm font-medium">{t('pos.plan.table.seatSides')}</legend>
      <div className="flex gap-2">
        <Button
          variant={fixedSides ? 'outline' : 'default'}
          aria-pressed={!fixedSides}
          onClick={onAuto}
          data-testid="sides-auto"
        >
          {t('pos.plan.table.auto')}
        </Button>
        {single ? (
          <Button
            variant={sides ? 'default' : 'outline'}
            aria-pressed={sides !== undefined}
            data-testid="sides-fixed"
            onClick={() => {
              if (!sides) onSides(spread(single.look.seats, single.look.shape));
            }}
          >
            {t('pos.plan.table.fixed')}
          </Button>
        ) : null}
      </div>
      {single && sides ? (
        <>
          <div className="grid grid-cols-4 gap-2">
            {SEAT_SIDES.map((side) => (
              <Field
                key={side}
                id={`${id}-${side}`}
                label={t(`pos.plan.table.sides.${side}`)}
                problem={null}
              >
                <DraftInput
                  id={`${id}-${side}`}
                  value={String(sides[side])}
                  testId={`side-${side}`}
                  commit={(text) => {
                    const n = whole(text);
                    if (n === null || n < 0 || n > TABLE_MAX_SEATS) return false;
                    const next = { ...sides, [side]: n };
                    if (SEAT_SIDES.every((s) => next[s] === 0)) return false;
                    onSides(next);
                    return true;
                  }}
                />
              </Field>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t('pos.plan.table.seatsFromSides')}</p>
        </>
      ) : null}
    </fieldset>
  );
}

/** Fixed sides to start from: the seats on the long sides, like Auto. */
function spread(seats: number, shape: string): SeatSides {
  const half = Math.floor(seats / 2);
  if (shape === 'long' || seats <= 4) {
    return { top: seats - half, right: 0, bottom: half, left: 0 };
  }
  const ends = Math.min(2, seats - 2 * Math.floor((seats - 2) / 2));
  const long = seats - ends;
  return {
    top: Math.ceil(long / 2),
    right: Math.ceil(ends / 2),
    bottom: Math.floor(long / 2),
    left: Math.floor(ends / 2),
  };
}

function Duplicate({ onDuplicate }: { onDuplicate: (count: number) => void }) {
  const t = useT();
  const id = useId();
  const [count, setCount] = useState('1');
  const n = whole(count);
  const valid = n !== null && n >= 1 && n <= MAX_COPIES;
  return (
    <div className="flex items-end gap-2">
      <span className="flex w-20 flex-col gap-1.5">
        <Label htmlFor={`${id}-copies`}>{t('pos.plan.copies')}</Label>
        <Input
          id={`${id}-copies`}
          inputMode="numeric"
          value={count}
          data-testid="duplicate-count"
          onChange={(e) => setCount(e.target.value)}
        />
      </span>
      <Button
        variant="outline"
        disabled={!valid}
        onClick={() => valid && onDuplicate(n)}
        data-testid="duplicate"
      >
        {t('pos.plan.duplicate')}
      </Button>
    </div>
  );
}

function Renumber({
  names,
  clashesWith,
  onRenumber,
}: {
  /** The tables' names in reading order. */
  names: string[];
  clashesWith: (names: string[]) => string[];
  onRenumber: (prefix: string, start: number) => void;
}) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [prefix, setPrefix] = useState(() => commonPrefix(names));
  const [start, setStart] = useState('1');
  if (!open) {
    return (
      <Button variant="outline" onClick={() => setOpen(true)} data-testid="renumber">
        {t('pos.plan.renumber')}
      </Button>
    );
  }
  const first = whole(start);
  const planned =
    first === null
      ? []
      : names.map((_, i) => `${prefix}${first + i}`.slice(0, TABLE_NAME_MAX_LENGTH));
  const clash = clashesWith(planned);
  const valid = first !== null && prefix.length <= TABLE_NAME_MAX_LENGTH - 4 && clash.length === 0;
  return (
    <fieldset
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      data-testid="renumber-form"
    >
      <legend className="px-1 text-sm font-medium">{t('pos.plan.renumber')}</legend>
      <p className="text-xs text-muted-foreground">{t('pos.plan.renumberHint')}</p>
      <div className="grid grid-cols-2 gap-2">
        <span className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-prefix`}>{t('pos.plan.renumberPrefix')}</Label>
          <Input
            id={`${id}-prefix`}
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            data-testid="renumber-prefix"
          />
        </span>
        <span className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-start`}>{t('pos.plan.renumberStart')}</Label>
          <Input
            id={`${id}-start`}
            inputMode="numeric"
            value={start}
            onChange={(e) => setStart(e.target.value)}
            data-testid="renumber-start"
          />
        </span>
      </div>
      {clash.length > 0 ? (
        <p role="status" className="text-xs text-destructive">
          {t('pos.plan.renumberClash', { names: clash.join(', ') })}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button
          disabled={!valid}
          data-testid="renumber-apply"
          onClick={() => {
            if (first === null) return;
            onRenumber(prefix, first);
            setOpen(false);
          }}
        >
          {t('pos.plan.renumberApply', { count: String(names.length) })}
        </Button>
        <Button variant="outline" onClick={() => setOpen(false)}>
          {t('pos.plan.publishDialog.cancel')}
        </Button>
      </div>
    </fieldset>
  );
}

const whole = (text: string): number | null =>
  /^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : null;

/** Follows the plan while it isn't typed in; takes the text on Enter or when left, and goes back if it's no good. */
export function DraftInput({
  id,
  value,
  maxLength,
  placeholder,
  disabled,
  testId,
  commit,
  invalid,
}: {
  id: string;
  value: string;
  maxLength?: number;
  placeholder?: string;
  disabled?: boolean;
  testId?: string;
  commit: (text: string) => boolean;
  /** A problem to show while typing, or null. */
  invalid?: (text: string) => string | null;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = () => {
    // A name already taken stays typed in, with why; anything else no good goes back.
    if (draft !== null && draft !== value && !commit(draft) && invalid?.(draft)) return;
    setDraft(null);
  };
  const problem = draft !== null && invalid ? invalid(draft) : null;
  return (
    <>
      <Input
        id={id}
        value={draft ?? value}
        maxLength={maxLength}
        placeholder={placeholder}
        disabled={disabled}
        data-testid={testId}
        aria-invalid={problem ? true : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish();
          if (e.key === 'Escape') setDraft(null);
        }}
      />
      {problem ? <span className="text-xs text-destructive">{problem}</span> : null}
    </>
  );
}
