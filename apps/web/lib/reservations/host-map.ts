import {
  type FloorPlanTable,
  type LivePlan,
  livePlansResponseSchema,
  type LivePlansResponse,
  type Reservation,
  type ReservationsFloorTable,
} from '@durby/shared';
import { type Api, read, type Result } from '../api-call';
import { clockTime } from './host';

/**
 * The host map (docs/modules/reservations.md → Host map): the published floor plans with each table in its booking
 * state. Pure helpers take `now` and the location's time zone, so they are tested without a clock.
 */

/** The published plans, layout only, on the booking key (Host holds no pos order key). */
export function loadHostPlans(store: Api, locationId: string): Promise<Result<LivePlansResponse>> {
  const query = new URLSearchParams({ locationId });
  return read(store, `/api/v1/reservations/floor/plans?${query}`, livePlansResponseSchema);
}

/** How a table is drawn: one per state, colour plus icon (and a pattern for running over and unavailable). */
export type HostLook = 'free' | 'soon' | 'due' | 'arriving' | 'seated' | 'overrun' | 'unavailable';

/** In the legend's order. */
export const HOST_LOOKS: readonly HostLook[] = [
  'free',
  'soon',
  'due',
  'arriving',
  'seated',
  'overrun',
  'unavailable',
];

/** A table's look; no floor table (on the plan but out of service) is unavailable. */
export function lookOf(table: ReservationsFloorTable | undefined): HostLook {
  if (!table) return 'unavailable';
  switch (table.state) {
    case 'occupied':
      return table.overrun ? 'overrun' : 'seated';
    case 'arriving':
      return 'arriving';
    case 'reserved':
      return 'due';
    case 'reserved_soon':
      return 'soon';
    default:
      return 'free';
  }
}

export interface HostSection {
  /** The area's id; '' for tables without an area. */
  key: string;
  /** null: tables without an area. */
  name: string | null;
  plan: LivePlan | undefined;
  /** The area's tables in service. */
  tables: ReservationsFloorTable[];
  /** Those not on its plan (all of them without a plan): shown as tiles below it. */
  listed: ReservationsFloorTable[];
}

/**
 * One section per area, as on /service: areas in the order their first table appears, then areas whose plan has no
 * table in service any more; tables without an area last-but-in-place (key '').
 */
export function hostSections(
  tables: readonly ReservationsFloorTable[],
  plans: readonly LivePlan[],
): HostSection[] {
  const sections = new Map<string, HostSection>();
  const plansById = new Map(plans.map((p) => [p.areaId, p]));
  for (const table of tables) {
    const key = table.areaId ?? '';
    const section = sections.get(key) ?? {
      key,
      name: table.area,
      plan: key === '' ? undefined : plansById.get(key),
      tables: [],
      listed: [],
    };
    section.tables.push(table);
    sections.set(key, section);
  }
  for (const plan of plans) {
    if (!sections.has(plan.areaId)) {
      sections.set(plan.areaId, {
        key: plan.areaId,
        name: plan.areaName,
        plan,
        tables: [],
        listed: [],
      });
    }
  }
  for (const section of sections.values()) {
    const placed = new Set(section.plan?.layout.tables.map((x) => x.tableId));
    section.listed = section.tables.filter((x) => !placed.has(x.id));
  }
  return [...sections.values()];
}

/**
 * What a plan box shows: its table in service in this area; `unavailable` when the table isn't in service (archived:
 * not in the floor at all); null (not drawn) when it is no table or has moved to another area.
 */
export function planBox(
  item: FloorPlanTable,
  areaId: string,
  byId: ReadonlyMap<string, ReservationsFloorTable>,
): ReservationsFloorTable | 'unavailable' | null {
  if (item.tableId === null) return null;
  const table = byId.get(item.tableId);
  if (!table) return 'unavailable';
  return table.areaId === areaId ? table : null;
}

const BLOCKING: ReadonlySet<Reservation['status']> = new Set([
  'pending',
  'booked',
  'arrived',
  'seated',
]);

export interface PartyFit {
  /** Tables the booking's party fits for its whole turn. */
  fits: ReadonlySet<string>;
  /** The smallest of them (the least capacity: max covers, or seats). */
  best: ReadonlySet<string>;
}

/**
 * The tables a booking's party fits (Host map → Party fit): within the table's covers range (min to max, max absent: its
 * seats; ADR 0073 amendment 2026-12-11), not walk-in only, and free for its whole
 * turn, from its start to its planned end (`endsAt`, set from reservations.turnTimes). Another blocking booking on the
 * table may not overlap that turn (one ending exactly at its start is fine); live, a seated party holds its table until
 * it leaves even past its end, and a till order or a party the floor shows holds it until its expected end (none known:
 * for good).
 */
export function partyFit(input: {
  booking: Reservation;
  tables: readonly ReservationsFloorTable[];
  bookings: readonly Reservation[];
  now: number;
  live: boolean;
}): PartyFit {
  const { booking, tables, bookings, now, live } = input;
  const start = Date.parse(booking.startsAt);
  const end = Date.parse(booking.endsAt);
  const held = new Map<string, { from: number; to: number }[]>();
  const hold = (tableId: string, from: number, to: number) =>
    held.set(tableId, [...(held.get(tableId) ?? []), { from, to }]);
  const known = new Set<string>();
  for (const other of bookings) {
    known.add(other.id);
    if (other.id === booking.id || !BLOCKING.has(other.status)) continue;
    const from = Date.parse(other.startsAt);
    let to = Date.parse(other.endsAt);
    if (live && other.status === 'seated') to = Math.max(to, now);
    for (const tableId of other.tableIds) hold(tableId, from, to);
  }
  for (const table of tables) {
    const current = table.current;
    // What the day's list doesn't cover: a till order, or a party from a booking of another day.
    if (!current || current.reservationId === booking.id) continue;
    if (current.reservationId !== null && known.has(current.reservationId)) continue;
    const to = current.until === null ? Number.POSITIVE_INFINITY : Date.parse(current.until);
    hold(table.id, Date.parse(current.since), live ? Math.max(to, now) : to);
  }

  const fits = tables.filter(
    (table) =>
      table.minParty <= booking.partySize &&
      booking.partySize <= capacity(table) &&
      !table.walkInOnly &&
      !(held.get(table.id) ?? []).some((h) => h.from < end && h.to > start),
  );
  const fewest = Math.min(...fits.map(capacity));
  return {
    fits: new Set(fits.map((x) => x.id)),
    best: new Set(fits.filter((x) => capacity(x) === fewest).map((x) => x.id)),
  };
}

/**
 * The other tables of the booking a table shows (current, else next), by name: a booking on joined tables shows on
 * each of them.
 */
export function joinedWith(
  table: ReservationsFloorTable,
  tables: readonly ReservationsFloorTable[],
  bookings: readonly Reservation[],
): string[] {
  const id = table.current?.reservationId ?? table.next?.reservationId ?? null;
  if (id === null) return [];
  const booking = bookings.find((b) => b.id === id);
  const names = new Map(tables.map((x) => [x.id, x.name]));
  const ids = booking
    ? booking.tableIds
    : tables.filter((x) => x.current?.reservationId === id).map((x) => x.id);
  return ids.filter((x) => x !== table.id && names.has(x)).map((x) => names.get(x)!);
}

/** The booking a table's panel is about: the one on it now, else its next. */
export function tableBookingId(table: ReservationsFloorTable): string | null {
  return table.current?.reservationId ?? table.next?.reservationId ?? null;
}

// --- Time view -----------------------------------------------------------------------------------------------------

export interface TimeStep {
  /** The instant (ISO, UTC). */
  at: string;
  /** HH:mm at the location. */
  label: string;
}

/**
 * The later moments today for the time slider: every `stepMinutes` from each service window's start until its end,
 * after `now`. Windows are instants, so one past midnight simply goes on (23:30, 00:00, 00:30); labels use the
 * location's time zone, never the browser's.
 */
export function laterSteps(
  windows: readonly { start: string; end: string }[],
  now: number,
  stepMinutes: number,
  timeZone: string,
): TimeStep[] {
  const step = Math.max(1, stepMinutes) * 60_000;
  const seen = new Set<number>();
  for (const w of windows) {
    for (let t = Date.parse(w.start); t < Date.parse(w.end); t += step) {
      if (t > now) seen.add(t);
    }
  }
  return [...seen]
    .sort((a, b) => a - b)
    .map((t) => {
      const at = new Date(t).toISOString();
      return { at, label: clockTime(at, timeZone) };
    });
}

/** `?at=` of the address as an instant, or null (Now) when missing or not a date and time. */
export function momentFromAddress(value: string | null): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) || !/T\d{2}:\d{2}/.test(value) ? null : new Date(t).toISOString();
}

/** The step closest to `at` (the slider's position for an `?at=` between steps); -1 without steps. */
export function nearestStep(steps: readonly TimeStep[], at: string): number {
  const t = Date.parse(at);
  let best = -1;
  for (const [i, s] of steps.entries()) {
    if (best === -1 || Math.abs(Date.parse(s.at) - t) < Math.abs(Date.parse(steps[best]!.at) - t)) {
      best = i;
    }
  }
  return best;
}

/** The most a table takes: its rule's max covers, or its seats. */
const capacity = (table: ReservationsFloorTable) => table.maxParty ?? table.seats;
