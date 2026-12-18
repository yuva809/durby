'use client';

import type { FloorPlanTable, LivePlan, Reservation, ReservationsFloorTable } from '@durby/shared';
import type { LabelKey } from '@durby/i18n';
import {
  Ban,
  CalendarClock,
  Circle,
  Clock,
  DoorOpen,
  Hourglass,
  Link2,
  type LucideIcon,
  Star,
  Users,
} from 'lucide-react';
import { type CSSProperties, useCallback, useMemo } from 'react';
import { useT } from '../../app/labels-provider';
import { seatingOf, type TableSeating } from '../../lib/pos/chairs';
import { clockTime, walkInFacts } from '../../lib/reservations/host';
import {
  HOST_LOOKS,
  type HostLook,
  hostSections,
  joinedWith,
  lookOf,
  type PartyFit,
  planBox,
  type TimeStep,
} from '../../lib/reservations/host-map';
import { cn } from '../../lib/utils';
import { TableShapeBox } from '../tables/plan/plan-canvas';
import { ZoomablePlan } from '../tables/plan/zoomable-plan';
import { Button } from '../ui/button';

/**
 * The host map (docs/modules/reservations.md → Host map; ADR 0073 decision 11): each area's published plan with every
 * table in its booking state. Colour is never the only signal: each state has an icon, and running over and unavailable
 * a pattern; the legend lists them. Drawn through ZoomablePlan, like /service, so phones, tablets and desktops share it.
 */

interface Look {
  label: LabelKey;
  icon: LucideIcon;
  /** Box classes; `!` because a table's own colour is an inline style. */
  box: string;
  /** A pattern over the box (semantic tokens only). */
  pattern?: string;
}

export const LOOKS: Record<HostLook, Look> = {
  free: { label: 'reservations.host.state.free', icon: Circle, box: 'border-border! bg-card!' },
  soon: {
    label: 'reservations.host.state.reservedSoon',
    icon: Clock,
    box: 'border-border! bg-muted!',
  },
  due: {
    label: 'reservations.host.state.reserved',
    icon: CalendarClock,
    box: 'border-dashed border-primary! bg-card!',
  },
  arriving: {
    label: 'reservations.host.state.arriving',
    icon: DoorOpen,
    box: 'border-accent-foreground! bg-accent!',
  },
  seated: {
    label: 'reservations.host.state.occupied',
    icon: Users,
    box: 'border-primary! bg-primary/15!',
  },
  overrun: {
    label: 'reservations.host.state.overrun',
    icon: Hourglass,
    box: 'border-destructive! bg-primary/15!',
    pattern:
      'repeating-linear-gradient(135deg, color-mix(in oklab, var(--destructive) 30%, transparent) 0 4px, transparent 4px 10px)',
  },
  unavailable: {
    label: 'reservations.host.state.unavailable',
    icon: Ban,
    box: 'border-dashed border-muted-foreground! bg-muted! text-muted-foreground',
    pattern:
      'repeating-linear-gradient(45deg, color-mix(in oklab, var(--muted-foreground) 25%, transparent) 0 2px, transparent 2px 8px)',
  },
};

function Pattern({ look }: { look: HostLook }) {
  const pattern = LOOKS[look].pattern;
  if (!pattern) return null;
  const style: CSSProperties = { backgroundImage: pattern };
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 rounded-[inherit]"
      style={style}
    />
  );
}

/** The chairs follow the state's colour, softly (Feature C). */
const CHAIR_TONE: Record<HostLook, string> = {
  free: 'text-muted-foreground/40',
  soon: 'text-primary/40',
  due: 'text-accent-foreground/50',
  arriving: 'text-accent-foreground/50',
  seated: 'text-primary/60',
  overrun: 'text-destructive/60',
  unavailable: 'text-muted-foreground/30',
};

/** Every look with its icon and pattern: colour is never the only signal. */
export function HostLegend() {
  const t = useT();
  return (
    <div className="flex flex-col gap-1.5" data-testid="host-legend">
      <p className="text-xs font-medium text-muted-foreground">
        {t('reservations.host.map.legend')}
      </p>
      <ul className="flex flex-wrap gap-x-4 gap-y-2 text-xs">
        {HOST_LOOKS.map((look) => {
          const { icon: Icon, label, box } = LOOKS[look];
          return (
            <li key={look} className="inline-flex items-center gap-1.5" data-look={look}>
              <span
                className={cn(
                  'relative inline-flex size-6 items-center justify-center rounded-md border-2',
                  box,
                )}
              >
                <Pattern look={look} />
                <Icon aria-hidden className="relative size-3.5" />
              </span>
              {t(label)}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Now, or a later moment today on a slider in the location's time zone. */
export function TimeView({
  steps,
  at,
  onChange,
}: {
  steps: readonly TimeStep[];
  /** null = Now. */
  at: string | null;
  onChange: (at: string | null) => void;
}) {
  const t = useT();
  const index = at === null ? -1 : steps.findIndex((s) => s.at === at);
  const label = at === null ? null : (steps[index]?.label ?? null);
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="group"
      aria-label={t('reservations.host.time')}
    >
      <Button
        variant={at === null ? 'default' : 'outline'}
        aria-pressed={at === null}
        data-testid="host-now"
        onClick={() => onChange(null)}
      >
        {t('reservations.host.map.now')}
      </Button>
      {steps.length > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t('reservations.host.map.later')}</span>
          <input
            type="range"
            min={0}
            max={steps.length - 1}
            step={1}
            value={Math.max(index, 0)}
            aria-valuetext={label ?? t('reservations.host.map.now')}
            data-testid="host-time-slider"
            className="h-11 w-36 accent-primary sm:w-48"
            onChange={(e) => onChange(steps[Number(e.target.value)]?.at ?? null)}
          />
          <span className="w-12 tabular-nums font-medium" data-testid="host-time-label">
            {label ?? ''}
          </span>
        </label>
      )}
    </div>
  );
}

/** Each area's section: its plan, then its tables not on the plan as tiles (all of them without a plan). */
export function HostMap({
  tables,
  plans,
  bookings,
  timeZone,
  now,
  fit,
  onOpen,
}: {
  tables: readonly ReservationsFloorTable[];
  plans: readonly LivePlan[];
  bookings: readonly Reservation[];
  timeZone: string;
  /** For a walk-in's minutes seated. */
  now: number;
  fit: PartyFit | null;
  onOpen: (tableId: string) => void;
}) {
  const t = useT();
  const sections = hostSections(tables, plans);
  return (
    <div className="flex flex-col gap-6" data-testid="host-map">
      {sections.map((section) => (
        <section key={section.key} className="flex flex-col gap-3" data-testid="host-map-area">
          {sections.length > 1 && (
            <h3 className="text-sm font-medium uppercase tracking-wide text-muted-foreground">
              {section.name ?? t('reservations.host.noArea')}
            </h3>
          )}
          {section.plan && (
            <AreaMap
              plan={section.plan}
              tables={tables}
              bookings={bookings}
              timeZone={timeZone}
              now={now}
              fit={fit}
              onOpen={onOpen}
            />
          )}
          {section.plan && section.listed.length > 0 && (
            <h4 className="text-sm text-muted-foreground">{t('reservations.host.map.others')}</h4>
          )}
          {section.listed.length > 0 && (
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5">
              {section.listed.map((table) => (
                <li key={table.id} className="relative h-16">
                  <HostTable
                    table={table}
                    tables={tables}
                    bookings={bookings}
                    timeZone={timeZone}
                    now={now}
                    fit={fit}
                    full={false}
                    onOpen={onOpen}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      <HostLegend />
    </div>
  );
}

function AreaMap({
  plan,
  tables,
  bookings,
  timeZone,
  now,
  fit,
  onOpen,
}: {
  plan: LivePlan;
  tables: readonly ReservationsFloorTable[];
  bookings: readonly Reservation[];
  timeZone: string;
  now: number;
  fit: PartyFit | null;
  onOpen: (tableId: string) => void;
}) {
  const t = useT();
  const byId = useMemo(() => new Map(tables.map((x) => [x.id, x])), [tables]);
  const drawn = useCallback(
    (item: FloorPlanTable) => planBox(item, plan.areaId, byId) !== null,
    [plan.areaId, byId],
  );
  return (
    <ZoomablePlan
      // A newly published version starts again from the whole room; live updates keep the zoom.
      key={`${plan.areaId}:${plan.version}`}
      layout={plan.layout}
      label={plan.areaName}
      testId="host-plan"
      drawn={drawn}
      renderTable={(item, { detail, shape }) => {
        const box = planBox(item, plan.areaId, byId);
        if (box === 'unavailable') {
          return (
            <span
              role="img"
              aria-label={t('reservations.host.state.unavailable')}
              className="absolute inset-0 block"
              data-testid="host-map-table"
              data-look="unavailable"
            >
              <span style={shape}>
                <TableShapeBox
                  shape="square"
                  color="neutral"
                  className={LOOKS.unavailable.box}
                  labelClassName="text-muted-foreground"
                  fill={<Pattern look="unavailable" />}
                  look={{
                    width: item.width,
                    height: item.height,
                    rotation: item.rotation,
                    seats: 0,
                    chairs: false,
                  }}
                >
                  <Ban aria-hidden className="relative size-3.5" />
                </TableShapeBox>
              </span>
            </span>
          );
        }
        return (
          <HostTable
            table={box!}
            tables={tables}
            bookings={bookings}
            timeZone={timeZone}
            now={now}
            fit={fit}
            full={detail === 'full'}
            shape={shape}
            placed={item}
            seating={seatingOf(plan.layout).get(item.key)}
            onOpen={onOpen}
          />
        );
      }}
    />
  );
}

/** One table: a button over its tap target, the table drawn at its own size inside it. */
function HostTable({
  table,
  tables,
  bookings,
  timeZone,
  now,
  fit,
  full,
  shape,
  placed,
  seating,
  onOpen,
}: {
  table: ReservationsFloorTable;
  tables: readonly ReservationsFloorTable[];
  bookings: readonly Reservation[];
  timeZone: string;
  now: number;
  fit: PartyFit | null;
  /** Room for guest, time and party (56 px and up on screen); else name, state colour and icon. */
  full: boolean;
  /** Where the drawn table sits in its tap target; none for a tile. */
  shape?: CSSProperties;
  /** Its size and angle on the plan (Feature C): chairs and a turned table; none for a tile. */
  placed?: { width: number; height: number; rotation?: number };
  /** Its seats per side and the sides that touch something (D1-0). */
  seating?: TableSeating;
  onOpen: (tableId: string) => void;
}) {
  const t = useT();
  const look = lookOf(table);
  const { icon: Icon, label, box } = LOOKS[look];
  const joined = joinedWith(table, tables, bookings);
  const fitState =
    fit === null ? '' : fit.best.has(table.id) ? 'best' : fit.fits.has(table.id) ? 'fit' : 'no';

  const current = table.current;
  // A till order without a booking: "Walk-in", since when, minutes seated, its turn; never amounts or items.
  const walkIn = walkInFacts(table, now, timeZone, t);
  const guest = current
    ? (current.guestName ??
      t(current.reservationId ? 'reservations.host.noName' : 'reservations.host.tillOrder'))
    : table.next
      ? (table.next.guestName ?? t('reservations.host.noName'))
      : null;
  const time = current
    ? walkIn
      ? t('reservations.host.since', { time: clockTime(current.since, timeZone) })
      : clockTime(current.since, timeZone)
    : table.next
      ? clockTime(table.next.startsAt, timeZone)
      : null;
  const party = current ? current.partySize : (table.next?.partySize ?? null);
  const facts = [
    t(label),
    ...(walkIn ? [walkIn.since, walkIn.minutes, ...(walkIn.turn ? [walkIn.turn] : [])] : []),
    ...(guest && !walkIn ? [guest] : []),
    ...(time && !walkIn ? [time] : []),
    ...(party !== null ? [t('reservations.host.partyOf', { count: String(party) })] : []),
    ...(joined.length > 0
      ? [t('reservations.host.map.joined', { tables: joined.join(' + ') })]
      : []),
    ...(fitState === 'best' ? [t('reservations.host.map.best')] : []),
    ...(table.needsCleaning ? [t('reservations.host.needsCleaning')] : []),
  ];
  const name = `${table.name}: ${facts.join(', ')}`;

  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      data-testid="host-map-table"
      data-name={table.name}
      data-look={look}
      data-fit={fitState}
      data-detail={full ? 'full' : 'compact'}
      className={cn(
        'absolute inset-0 block rounded-lg [-webkit-touch-callout:none] focus-visible:outline-2',
        fitState === 'no' && 'opacity-35',
      )}
      onClick={() => onOpen(table.id)}
    >
      <span style={shape} className={shape ? undefined : 'absolute inset-0'}>
        <TableShapeBox
          shape={table.shape}
          color={table.color}
          labelClassName="gap-0.5"
          fill={<Pattern look={look} />}
          look={
            placed && {
              width: placed.width,
              height: placed.height,
              rotation: placed.rotation,
              seats: table.seats,
              chairs: full,
              seating,
              chairTone: CHAIR_TONE[look],
              // Seated: as many chairs taken as the party.
              filled:
                (look === 'seated' || look === 'overrun') && current?.partySize
                  ? current.partySize
                  : 0,
            }
          }
          className={cn(
            box,
            fitState === 'fit' && 'ring-2 ring-primary ring-offset-2 ring-offset-background',
            fitState === 'best' && 'ring-4 ring-primary ring-offset-2 ring-offset-background',
          )}
        >
          <span
            className={cn(
              'relative inline-flex items-center gap-1 font-semibold',
              full ? 'text-sm' : 'text-xs',
            )}
          >
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {table.name}
          </span>
          {full && guest && (
            <span
              className="relative max-w-full truncate px-1 text-xs"
              data-testid="host-map-guest"
            >
              {guest}
            </span>
          )}
          {full && (time || party !== null) && (
            <span className="relative text-xs text-muted-foreground tabular-nums">
              {[
                time,
                walkIn?.minutes,
                party !== null ? t('reservations.host.partyOf', { count: String(party) }) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
        </TableShapeBox>
        {joined.length > 0 && (
          <span
            data-testid="host-map-joined"
            className="absolute -top-2 -left-2 inline-flex items-center gap-0.5 rounded-full border border-border bg-card px-1.5 text-xs font-medium whitespace-nowrap shadow-sm"
          >
            <Link2 aria-hidden className="size-3" />+{joined.join('+')}
          </span>
        )}
        {fitState === 'best' && (
          <span className="absolute -top-2 -right-2 inline-flex rounded-full bg-primary p-0.5 text-primary-foreground shadow-sm">
            <Star aria-hidden className="size-3" />
          </span>
        )}
      </span>
    </button>
  );
}
