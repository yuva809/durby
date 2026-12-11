import {
  BOOKING_FIELDS,
  type FloorPlanLayout,
  type FloorPlanTable,
  needsTableSetup,
  rotatedBounds,
  type SeatSides,
  seatsOfSides,
  type TableBookingMode,
  type TableField,
  type TableShape,
} from '@durby/shared';

/**
 * Setting tables up in the plan (docs/modules/pos.md → D1, ADR 0073 decision 12): what a table on the plan looks like
 * with the draft's changes, and the pure steps that change it. A new table's fields go in `create`; an existing
 * table's in `update` (`to`, and `from`: its value when the draft first changed that field).
 */

/** A table's fields: its own (pos) and its booking rule's (reservations). */
export interface TableValues {
  name: string;
  seats: number;
  shape: TableShape;
  bookingMode: TableBookingMode;
  minParty: number;
  /** null: the seats. */
  maxParty: number | null;
}

/** The fields of the location's existing tables now, by table id. */
export type CurrentTables = ReadonlyMap<string, TableValues>;

export const BOOKING_DEFAULTS = {
  bookingMode: 'all',
  minParty: 1,
  maxParty: null,
} as const satisfies Pick<TableValues, (typeof BOOKING_FIELDS)[number]>;

/** What the table will be once the plan is published; null for a table that is gone. */
export function lookOf(item: FloorPlanTable, current: CurrentTables): TableValues | null {
  if (item.create) {
    const { bookingMode, minParty, maxParty, ...own } = item.create;
    return {
      ...own,
      bookingMode: bookingMode ?? BOOKING_DEFAULTS.bookingMode,
      minParty: minParty ?? BOOKING_DEFAULTS.minParty,
      maxParty: maxParty ?? BOOKING_DEFAULTS.maxParty,
    };
  }
  const base = item.tableId ? current.get(item.tableId) : undefined;
  return base ? { ...base, ...item.update?.to } : null;
}

const isDefaultBooking = (field: TableField, value: unknown) =>
  (BOOKING_FIELDS as readonly string[]).includes(field) &&
  BOOKING_DEFAULTS[field as keyof typeof BOOKING_DEFAULTS] === value;

/**
 * Sets fields of a table on the plan. A new table takes them in `create` (booking fields at their defaults are left
 * out). An existing one records them in `update`; a field set back to where it started drops out. Round tables have
 * no seats per side.
 */
export function editTable(
  item: FloorPlanTable,
  fields: Partial<TableValues>,
  current: CurrentTables,
): FloorPlanTable {
  let next: FloorPlanTable;
  if (item.create) {
    const create: Record<string, unknown> = { ...item.create };
    for (const [field, value] of Object.entries(fields) as [TableField, unknown][]) {
      if (isDefaultBooking(field, value)) delete create[field];
      else create[field] = value;
    }
    next = { ...item, create: create as FloorPlanTable['create'] };
  } else {
    const base = item.tableId ? current.get(item.tableId) : undefined;
    if (!base) return item;
    const to: Record<string, unknown> = { ...item.update?.to };
    const from: Record<string, unknown> = { ...item.update?.from };
    for (const [field, value] of Object.entries(fields) as [TableField, unknown][]) {
      if (!(field in from)) from[field] = base[field];
      to[field] = value;
      if (to[field] === from[field]) {
        delete to[field];
        delete from[field];
      }
    }
    const rest = withoutKey(item, 'update');
    next = Object.keys(to).length === 0 ? rest : { ...rest, update: { to, from } };
  }
  if (fields.shape === 'round' && next.seatSides) {
    next = withoutKey(next, 'seatSides');
  }
  return next;
}

/** The table without an optional field. */
function withoutKey(item: FloorPlanTable, key: 'update' | 'seatSides'): FloorPlanTable {
  const copy = { ...item };
  delete copy[key];
  return copy;
}

/**
 * Seats per side, or Auto (null). The one capacity rule: with fixed sides the seats are their sum, so they change too.
 */
export function setSeatSides(
  item: FloorPlanTable,
  sides: SeatSides | null,
  current: CurrentTables,
): FloorPlanTable {
  const look = lookOf(item, current);
  if (!look) return item;
  if (sides === null) {
    return withoutKey(item, 'seatSides');
  }
  if (look.shape === 'round') return item;
  const seats = seatsOfSides(sides);
  if (seats < 1) return item;
  return { ...editTable(item, { seats }, current), seatSides: sides };
}

/** The layout's version: 3 once it sets tables up, else as it was (ADR 0073 decision 12). */
export function withVersion(layout: FloorPlanLayout): FloorPlanLayout {
  if (needsTableSetup(layout))
    return layout.schemaVersion === 3 ? layout : { ...layout, schemaVersion: 3 };
  return layout;
}

/** The next free name after `name`: `T5` → `T6`, `Bar` → `Bar 2`. */
export function nextName(name: string, taken: ReadonlySet<string>): string {
  const numbered = /^(.*?)(\d+)$/.exec(name);
  const prefix = numbered ? numbered[1]! : `${name} `;
  let n = numbered ? Number(numbered[2]) + 1 : 2;
  while (taken.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}

/** Reading order: rows from the top (centres within half a small table count as one row), then from the left. */
export function readingOrder<T extends Parameters<typeof rotatedBounds>[0]>(
  items: readonly T[],
): T[] {
  const centre = (item: T) => {
    const b = rotatedBounds(item);
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const sorted = [...items].sort((a, b) => centre(a).y - centre(b).y);
  const rows: T[][] = [];
  for (const item of sorted) {
    const row = rows.at(-1);
    if (row && Math.abs(centre(row[0]!).y - centre(item).y) < 40) row.push(item);
    else rows.push([item]);
  }
  return rows.flatMap((row) => row.sort((a, b) => centre(a).x - centre(b).x));
}

/** The longest start the names share, without trailing digits; `T` when they share none. */
export function commonPrefix(names: readonly string[]): string {
  if (names.length === 0) return 'T';
  let prefix = names[0]!;
  for (const name of names) {
    while (!name.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  prefix = prefix.replace(/\d+$/, '');
  return prefix.trim() === '' ? 'T' : prefix;
}
