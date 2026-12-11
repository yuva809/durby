import { z } from 'zod';
import { TABLE_MAX_SEATS, TABLE_NAME_MAX_LENGTH, TABLE_SHAPES } from '../api/pos-tables';
import { TABLE_BOOKING_MODES } from '../api/reservations';
import { MAX_PARTY_SIZE } from '../reservation-settings';

/**
 * A floor plan's layout (docs/modules/pos.md → Step 8, ADR 0073): a room and what stands in it. Units are the same both
 * ways; the room's longer side is 1000. Positions are the top left corner. Pure: the designer and the api share it.
 */

export const FLOOR_PLAN_UNITS = 1000;
/** The room's shorter side: at most 1 : 5. */
export const FLOOR_PLAN_MIN_SIDE = 200;
export const FLOOR_PLAN_SNAP = 10;
export const FLOOR_PLAN_MAX_TABLES = 100;
export const FLOOR_PLAN_MAX_PIECES = 100;
/** Small enough for a crowded room, big enough to tap. */
export const FLOOR_PLAN_MIN_TABLE = 40;
export const FLOOR_PLAN_MIN_PIECE = 10;

export const FLOOR_PLAN_PIECES = ['wall', 'door', 'bar', 'decor'] as const;
export type FloorPlanPieceKind = (typeof FLOOR_PLAN_PIECES)[number];

/**
 * Version 2 lets items stand at an angle (ADR 0073 amendment 2026-12-09). A layout without `schemaVersion` is version 1:
 * the old shape, no rotation. Layouts are stored and served as sent; readers take `rotation ?? 0`.
 *
 * Version 3 sets tables up in the plan (amendment 2026-12-11): seats per side, pending changes to the table (`update`)
 * and the booking fields of a new table. D1-0 read it; from D1 the designer writes it, but only once a plan needs it
 * (`needsTableSetup`): other plans keep their version.
 */
export const FLOOR_PLAN_SCHEMA_VERSION = 3;
/** The newest version readers take. */
export const FLOOR_PLAN_READ_VERSION = 3;

/** Whole degrees clockwise around the item's centre; 360 is 0. */
export const floorPlanRotationSchema = z
  .int()
  .min(0)
  .max(360)
  .transform((degrees) => degrees % 360);

// The unrotated box's corner may lie outside the room when the item is rotated; the rotated item must be inside.
const coordinate = z.int().min(-FLOOR_PLAN_UNITS).max(FLOOR_PLAN_UNITS);
const side = (min: number) => z.int().min(min).max(FLOOR_PLAN_UNITS);

/** Identifies an item inside one layout (new tables have no id yet). */
const key = z.string().regex(/^[a-z0-9-]{1,40}$/);

export const floorPlanRoomSchema = z
  .strictObject({ width: side(FLOOR_PLAN_MIN_SIDE), height: side(FLOOR_PLAN_MIN_SIDE) })
  .refine((room) => Math.max(room.width, room.height) === FLOOR_PLAN_UNITS);

const tableName = z.string().trim().min(1).max(TABLE_NAME_MAX_LENGTH);
const tableSeats = z.int().min(1).max(TABLE_MAX_SEATS);
const partySize = z.int().min(1).max(MAX_PARTY_SIZE);

/** The booking rule's fields (reservations): the covers range (max null = the seats) and who may book (version 3). */
const bookingFields = {
  bookingMode: z.enum(TABLE_BOOKING_MODES).optional(),
  minParty: partySize.optional(),
  maxParty: partySize.nullable().optional(),
};

const coversInOrder = (t: { minParty?: number; maxParty?: number | null }) =>
  t.minParty === undefined || t.maxParty == null || t.minParty <= t.maxParty;

export const newFloorTableSchema = z
  .strictObject({
    name: tableName,
    seats: tableSeats,
    shape: z.enum(TABLE_SHAPES),
    ...bookingFields,
  })
  .refine(coversInOrder, { message: 'Min covers above max covers' });

/** Where chairs stand, in the table's own frame (they turn with it). */
export const SEAT_SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type SeatSide = (typeof SEAT_SIDES)[number];

const sideSeats = z.int().min(0).max(TABLE_MAX_SEATS);

/** Fixed seats per side (version 3); absent means Auto. At least one seat in all. */
export const seatSidesSchema = z
  .strictObject({ top: sideSeats, right: sideSeats, bottom: sideSeats, left: sideSeats })
  .refine((sides) => {
    const seats = seatsOfSides(sides);
    return seats >= 1 && seats <= TABLE_MAX_SEATS;
  });
export type SeatSides = z.infer<typeof seatSidesSchema>;

/** The one capacity rule: with fixed sides, a table's seats are the sum of its sides. */
export function seatsOfSides(sides: SeatSides): number {
  return sides.top + sides.right + sides.bottom + sides.left;
}

/**
 * A max covers above the seats (or a min that is) is allowed: some restaurants squeeze in a chair. The designer warns.
 * `maxParty` null means the seats.
 */
export function coversWarning(table: {
  seats: number;
  minParty: number;
  maxParty: number | null;
}): 'above_seats' | null {
  return Math.max(table.minParty, table.maxParty ?? 0) > table.seats ? 'above_seats' : null;
}

/** The fields a draft may set on a table: the table's own (pos) and its booking rule's (reservations). */
export const TABLE_FIELDS = [
  'name',
  'seats',
  'shape',
  'bookingMode',
  'minParty',
  'maxParty',
] as const;
export type TableField = (typeof TABLE_FIELDS)[number];
export const BOOKING_FIELDS = [
  'bookingMode',
  'minParty',
  'maxParty',
] as const satisfies readonly TableField[];
export type BookingField = (typeof BOOKING_FIELDS)[number];

/** Fields of an existing table a draft may change (version 3): the table's own and its booking rule's. */
const tableChangeSchema = z
  .strictObject({
    name: tableName.optional(),
    seats: tableSeats.optional(),
    shape: z.enum(TABLE_SHAPES).optional(),
    ...bookingFields,
  })
  .refine(coversInOrder, { message: 'Min covers above max covers' });

/**
 * A draft's change to an existing table, applied when the plan is published: `to` the new values, `from` what they were
 * when the draft changed them (to spot a change made elsewhere since). Both name the same fields, at least one.
 */
export const floorTableUpdateSchema = z
  .strictObject({ to: tableChangeSchema, from: tableChangeSchema })
  .refine((u) => {
    const to = Object.keys(u.to);
    return (
      to.length > 0 && to.every((k) => k in u.from) && Object.keys(u.from).length === to.length
    );
  });
export type FloorTableUpdate = z.infer<typeof floorTableUpdateSchema>;

const box = (min: number) => ({
  key,
  x: coordinate,
  y: coordinate,
  width: side(min),
  height: side(min),
  rotation: floorPlanRotationSchema.optional(),
});

export const floorPlanTableSchema = z
  .strictObject({
    ...box(FLOOR_PLAN_MIN_TABLE),
    tableId: z.uuid().nullable(),
    /** A table that doesn't exist yet: created when the plan is published. */
    create: newFloorTableSchema.nullable(),
    /** Version 3: fixed seats per side; absent = Auto. */
    seatSides: seatSidesSchema.optional(),
    /** Version 3: changes to an existing table, applied when the plan is published. */
    update: floorTableUpdateSchema.optional(),
  })
  .refine((table) => (table.tableId === null) !== (table.create === null))
  .refine((table) => !(table.create && table.update), { message: 'A new table has no update' })
  .refine(
    (table) => {
      if (!table.seatSides) return true;
      const shape = table.create?.shape ?? table.update?.to.shape;
      if (shape === 'round') return false;
      const seats = table.create?.seats ?? table.update?.to.seats;
      return seats === undefined || seats === seatsOfSides(table.seatSides);
    },
    { message: 'Seats per side: not on a round table, and their sum is the seats' },
  );

export const floorPlanPieceSchema = z.strictObject({
  ...box(FLOOR_PLAN_MIN_PIECE),
  kind: z.enum(FLOOR_PLAN_PIECES),
});

const unique = (values: readonly string[]) => new Set(values).size === values.length;

export const floorPlanLayoutSchema = z
  .strictObject({
    schemaVersion: z.union([z.literal(2), z.literal(FLOOR_PLAN_READ_VERSION)]).optional(),
    room: floorPlanRoomSchema,
    tables: z.array(floorPlanTableSchema).max(FLOOR_PLAN_MAX_TABLES),
    pieces: z.array(floorPlanPieceSchema).max(FLOOR_PLAN_MAX_PIECES),
  })
  .superRefine((layout, ctx) => {
    const items = [...layout.tables, ...layout.pieces];
    if (layout.schemaVersion === undefined && items.some((i) => i.rotation !== undefined)) {
      ctx.addIssue({ code: 'custom', message: 'Rotation needs schemaVersion 2' });
    }
    if (needsTableSetup(layout) && (layout.schemaVersion ?? 1) < 3) {
      ctx.addIssue({
        code: 'custom',
        message: 'Seats per side and table changes need schemaVersion 3',
      });
    }
    if (items.some((i) => !insideRoom(rotatedBounds(i), layout.room))) {
      ctx.addIssue({ code: 'custom', message: 'An item is outside the room' });
    }
    if (!unique(items.map((i) => i.key))) {
      ctx.addIssue({ code: 'custom', message: 'A key is used twice' });
    }
    if (!unique(layout.tables.flatMap((t) => (t.tableId ? [t.tableId] : [])))) {
      ctx.addIssue({ code: 'custom', message: 'A table is on the plan twice' });
    }
    if (!unique(layout.tables.flatMap((t) => (t.create ? [t.create.name] : [])))) {
      ctx.addIssue({ code: 'custom', message: 'A new table name is used twice' });
    }
  });

/** Whether a layout carries version 3 data: seats per side, a change to a table, or a new table's booking fields. */
export function needsTableSetup(layout: {
  tables: readonly {
    seatSides?: unknown;
    update?: unknown;
    create: Record<string, unknown> | null;
  }[];
}): boolean {
  return layout.tables.some(
    (t) =>
      t.seatSides !== undefined ||
      t.update !== undefined ||
      (t.create !== null && Object.keys(t.create).some((k) => k in bookingFields)),
  );
}

export type FloorPlanRoom = z.infer<typeof floorPlanRoomSchema>;
export type FloorPlanTable = z.infer<typeof floorPlanTableSchema>;
export type FloorPlanPiece = z.infer<typeof floorPlanPieceSchema>;
export type FloorPlanLayout = z.infer<typeof floorPlanLayoutSchema>;
export type NewFloorTable = z.infer<typeof newFloorTableSchema>;

export interface FloorPlanBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A box at an angle: degrees clockwise around its centre (absent: 0). */
export interface FloorPlanRotatedBox extends FloorPlanBox {
  rotation?: number;
}

/** An item's angle: version 1 layouts have none. */
export const rotationOf = (item: { rotation?: number }): number => item.rotation ?? 0;

/** The axis-aligned box around a rotated item (the item itself at 0°). */
export function rotatedBounds(item: FloorPlanRotatedBox): FloorPlanBox {
  const degrees = rotationOf(item) % 180;
  if (degrees === 0) return { x: item.x, y: item.y, width: item.width, height: item.height };
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  const width = item.width * cos + item.height * sin;
  const height = item.width * sin + item.height * cos;
  const cx = item.x + item.width / 2;
  const cy = item.y + item.height / 2;
  return { x: cx - width / 2, y: cy - height / 2, width, height };
}

/** Rounding of rotated corners: a hair over the wall still counts as inside. */
const EPSILON = 1e-6;

export function insideRoom(box: FloorPlanBox, room: FloorPlanRoom): boolean {
  return (
    box.x >= -EPSILON &&
    box.y >= -EPSILON &&
    box.x + box.width <= room.width + EPSILON &&
    box.y + box.height <= room.height + EPSILON
  );
}

export function snap(value: number, step = FLOOR_PLAN_SNAP): number {
  // `+ 0`: never -0.
  return Math.round(value / step) * step + 0;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * The box at its size, moved into the room (a box larger than the room is cut to it first). A rotated item is moved
 * until the rotated item is inside, in whole units; one too big for the room at its angle is centred.
 */
export function intoRoom<T extends FloorPlanRotatedBox>(
  box: T,
  room: FloorPlanRoom,
  min: number,
): T {
  const width = clamp(box.width, min, room.width);
  const height = clamp(box.height, min, room.height);
  if (rotationOf(box) % 180 === 0) {
    return {
      ...box,
      width,
      height,
      x: clamp(box.x, 0, room.width - width),
      y: clamp(box.y, 0, room.height - height),
    };
  }
  const sized = { ...box, width, height };
  const bounds = rotatedBounds(sized);
  const axis = (position: number, start: number, size: number, wall: number) => {
    if (size > wall) return Math.round(position + (wall - size) / 2 - start);
    if (start < 0) return position + Math.ceil(-start - EPSILON);
    const over = start + size - wall;
    return over > 0 ? position - Math.ceil(over - EPSILON) : position;
  };
  return {
    ...sized,
    x: axis(box.x, bounds.x, bounds.width, room.width),
    y: axis(box.y, bounds.y, bounds.height, room.height),
  };
}

/** The four corners of an item at its angle, clockwise from its top left. */
export function corners(item: FloorPlanRotatedBox): { x: number; y: number }[] {
  const cx = item.x + item.width / 2;
  const cy = item.y + item.height / 2;
  const radians = (rotationOf(item) * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx, sy]) => {
    const dx = (sx! * item.width) / 2;
    const dy = (sy! * item.height) / 2;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  });
}

/** Whether two convex polygons overlap (separating axis test); touching edges don't. */
export function polygonsOverlap(
  a: readonly { x: number; y: number }[],
  b: readonly { x: number; y: number }[],
): boolean {
  for (const polygon of [a, b]) {
    for (let i = 0; i < polygon.length; i++) {
      const p = polygon[i]!;
      const q = polygon[(i + 1) % polygon.length]!;
      const axis = { x: q.y - p.y, y: p.x - q.x };
      const project = (points: readonly { x: number; y: number }[]) => {
        let min = Infinity;
        let max = -Infinity;
        for (const point of points) {
          const value = point.x * axis.x + point.y * axis.y;
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
        return { min, max };
      };
      const one = project(a);
      const two = project(b);
      const scale = Math.hypot(axis.x, axis.y) * EPSILON;
      if (one.max <= two.min + scale || two.max <= one.min + scale) return false;
    }
  }
  return true;
}

/** Touching edges don't overlap. Items at an angle are compared at their angle. */
export function overlap(a: FloorPlanRotatedBox, b: FloorPlanRotatedBox): boolean {
  const bounds = overlap0(rotatedBounds(a), rotatedBounds(b));
  // Square to the walls, the bounds are the items; otherwise bounds that don't meet rule it out quickly.
  if (!bounds || (rotationOf(a) % 90 === 0 && rotationOf(b) % 90 === 0)) return bounds;
  return polygonsOverlap(corners(a), corners(b));
}

function overlap0(a: FloorPlanBox, b: FloorPlanBox): boolean {
  const e = EPSILON;
  return (
    a.x < b.x + b.width - e &&
    b.x < a.x + a.width - e &&
    a.y < b.y + b.height - e &&
    b.y < a.y + a.height - e
  );
}

/** Snaps an item to the grid: its corner at 0°, its centre at an angle (whole units). */
export function snapItem<T extends FloorPlanRotatedBox>(item: T, step = FLOOR_PLAN_SNAP): T {
  if (rotationOf(item) % 180 === 0)
    return { ...item, x: snap(item.x, step), y: snap(item.y, step) };
  return {
    ...item,
    x: Math.round(snap(item.x + item.width / 2, step) - item.width / 2),
    y: Math.round(snap(item.y + item.height / 2, step) - item.height / 2),
  };
}

/** Keys of the tables that overlap another table or a wall, door or bar; decor may lie under a table (a carpet). */
export function overlappingTables(layout: FloorPlanLayout): Set<string> {
  const solid = layout.pieces.filter((p) => p.kind !== 'decor');
  const found = new Set<string>();
  layout.tables.forEach((table, i) => {
    if (solid.some((piece) => overlap(table, piece))) found.add(table.key);
    for (const other of layout.tables.slice(i + 1)) {
      if (!overlap(table, other)) continue;
      found.add(table.key);
      found.add(other.key);
    }
  });
  return found;
}

/** A room in metres as units: its longer side becomes 1000. Null when the sides differ too much. */
export function roomFromMetres(width: number, height: number): FloorPlanRoom | null {
  const scale = FLOOR_PLAN_UNITS / Math.max(width, height);
  const room = { width: Math.round(width * scale), height: Math.round(height * scale) };
  return floorPlanRoomSchema.safeParse(room).success ? room : null;
}
