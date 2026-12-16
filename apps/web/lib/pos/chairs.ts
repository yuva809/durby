import {
  corners,
  insideRoom,
  type FloorPlanLayout,
  type FloorPlanRotatedBox,
  polygonsOverlap,
  rotatedBounds,
  rotationOf,
  SEAT_SIDES,
  type SeatSide,
  type SeatSides,
  type TableShape,
} from '@durby/shared';

/**
 * Chairs around a table (Feature C, ADR 0073 amendment 2026-12-09): drawn from the table's seats and shape, never
 * stored. Pure. Units are room units; a chair is a small rounded rectangle just outside the table, its back away from it.
 */

/** Along the table's edge. */
export const CHAIR_WIDTH = 14;
/** Away from the table. */
export const CHAIR_DEPTH = 10;
/** Between the table's edge and the chair. */
export const CHAIR_GAP = 3;
/** Between two chairs on one side, at the least. */
const CHAIR_SPACING = 2;
const PITCH = CHAIR_WIDTH + CHAIR_SPACING;
/** Room per guest along an edge when seats are spread in Auto (D1-0): elbow room before chairs close up. */
const COMFORT_PITCH = 30;
/** How close something may come to where a side's chairs stand before that side gets none (ADR 0073, D1). */
export const TOUCH_GAP = 8;

/** A chair's centre in the table's own frame (its top left corner is 0,0) and where its back faces: 0 = up, clockwise. */
export interface Chair {
  x: number;
  y: number;
  facing: number;
}

const FACING: Record<SeatSide, number> = { top: 0, right: 90, bottom: 180, left: 270 };

/** How a table's chairs are set out (D1-0): fixed seats per side (absent: Auto) and the sides where nothing fits. */
export interface TableSeating {
  sides?: SeatSides;
  blocked: ReadonlySet<SeatSide>;
}

const NO_SEATING: TableSeating = { blocked: new Set() };

/**
 * The chairs of a table. Fixed sides: their counts, none on a blocked side. Auto: round tables around the circle from
 * the top; others along both long sides first (a square's are top and bottom), with elbow room, then the ends, then
 * closer together; blocked sides take none and their seats move to the free ones. More seats than fit: as many chairs
 * as fit (the table's label says the real count).
 */
export function chairsFor(
  shape: TableShape,
  seats: number,
  width: number,
  height: number,
  seating: TableSeating = NO_SEATING,
): Chair[] {
  const wanted = Math.max(0, Math.floor(seats));
  const { sides, blocked } = seating;
  if (shape === 'round') {
    if (wanted === 0) return [];
    return roundChairs(wanted, width, height).filter((c) => !blocked.has(sideFacing(c.facing)));
  }
  const length = (side: SeatSide) => (side === 'top' || side === 'bottom' ? width : height);
  const fits = (side: SeatSide, pitch: number) => Math.max(1, Math.floor(length(side) / pitch));
  const counts: Record<SeatSide, number> = { top: 0, right: 0, bottom: 0, left: 0 };
  if (sides) {
    for (const side of SEAT_SIDES) {
      counts[side] = blocked.has(side) ? 0 : Math.min(sides[side], fits(side, PITCH));
    }
  } else {
    const across: SeatSide[] = width >= height ? ['top', 'bottom'] : ['left', 'right'];
    const ends: SeatSide[] = width >= height ? ['left', 'right'] : ['top', 'bottom'];
    let left = wanted;
    // Elbow room first, then closer; at each spacing the long sides, alternating, before the ends.
    for (const pitch of [COMFORT_PITCH, PITCH]) {
      for (const pair of [across, ends]) {
        const open = pair.filter((side) => !blocked.has(side));
        let placed = true;
        while (left > 0 && placed) {
          placed = false;
          for (const side of open) {
            if (left > 0 && counts[side] < fits(side, pitch)) {
              counts[side]++;
              left--;
              placed = true;
            }
          }
        }
      }
    }
  }
  const out = CHAIR_GAP + CHAIR_DEPTH / 2;
  return SEAT_SIDES.flatMap((side) =>
    Array.from({ length: counts[side] }, (_, k) => {
      const along = (k + 0.5) / counts[side];
      switch (side) {
        case 'top':
          return { x: along * width, y: -out, facing: FACING.top };
        case 'bottom':
          return { x: (1 - along) * width, y: height + out, facing: FACING.bottom };
        case 'right':
          return { x: width + out, y: along * height, facing: FACING.right };
        case 'left':
          return { x: -out, y: (1 - along) * height, facing: FACING.left };
      }
    }),
  );
}

/** The side a chair of a round table faces: the quarter around that side's direction. */
function sideFacing(facing: number): SeatSide {
  const quarter = Math.floor(((((facing + 45) % 360) + 360) % 360) / 90);
  return SEAT_SIDES[quarter]!;
}

function roundChairs(wanted: number, width: number, height: number): Chair[] {
  const rx = width / 2 + CHAIR_GAP + CHAIR_DEPTH / 2;
  const ry = height / 2 + CHAIR_GAP + CHAIR_DEPTH / 2;
  // Ramanujan's perimeter of the ellipse the chairs stand on.
  const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const count = Math.min(wanted, Math.max(1, Math.floor(perimeter / PITCH)));
  return Array.from({ length: count }, (_, i) => {
    const angle = (360 * i) / count;
    const radians = (angle * Math.PI) / 180;
    return {
      x: width / 2 + rx * Math.sin(radians),
      y: height / 2 - ry * Math.cos(radians),
      facing: angle,
    };
  });
}

/** A chair as a box in the room, at the table's angle plus its own. */
export function chairInRoom(table: FloorPlanRotatedBox, chair: Chair): FloorPlanRotatedBox {
  const radians = (rotationOf(table) * Math.PI) / 180;
  const dx = chair.x - table.width / 2;
  const dy = chair.y - table.height / 2;
  const cx = table.x + table.width / 2 + dx * Math.cos(radians) - dy * Math.sin(radians);
  const cy = table.y + table.height / 2 + dx * Math.sin(radians) + dy * Math.cos(radians);
  return {
    x: cx - CHAIR_WIDTH / 2,
    y: cy - CHAIR_DEPTH / 2,
    width: CHAIR_WIDTH,
    height: CHAIR_DEPTH,
    rotation: (rotationOf(table) + chair.facing) % 360,
  };
}

/** What chairs need to know about a table on the plan: its seats and shape (from the table, or the new one). */
export type ChairsOf = (table: FloorPlanLayout['tables'][number]) => Chair[];

/**
 * Keys of the tables whose chairs touch another table or its chairs, or cross a wall (Feature C: a soft hint in the
 * designer, never blocking). Tables that already overlap each other are the overlap warning's, not this one's.
 */
export function crowdedTables(layout: FloorPlanLayout, chairsOf: ChairsOf): Set<string> {
  const reach = CHAIR_GAP + CHAIR_DEPTH + 1;
  const walls = layout.pieces.filter((p) => p.kind === 'wall').map((w) => corners(w));
  const placed = layout.tables.map((table) => {
    const chairs = chairsOf(table).map((c) => corners(chairInRoom(table, c)));
    const b = rotatedBounds(table);
    return {
      key: table.key,
      body: corners(table),
      chairs,
      area: {
        x: b.x - reach,
        y: b.y - reach,
        width: b.width + 2 * reach,
        height: b.height + 2 * reach,
      },
    };
  });
  const found = new Set<string>();
  placed.forEach((one, i) => {
    if (one.chairs.some((chair) => walls.some((wall) => polygonsOverlap(chair, wall)))) {
      found.add(one.key);
    }
    for (const two of placed.slice(i + 1)) {
      if (!meet(one.area, two.area) || polygonsOverlap(one.body, two.body)) continue;
      const touch =
        one.chairs.some(
          (c) => polygonsOverlap(c, two.body) || two.chairs.some((d) => polygonsOverlap(c, d)),
        ) || two.chairs.some((d) => polygonsOverlap(d, one.body));
      if (touch) {
        found.add(one.key);
        found.add(two.key);
      }
    }
  });
  return found;
}

function meet(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

type Point = { x: number; y: number };
/** A strip's ends stop short of the table's corners, so a table diagonally across blocks neither side. */
const STRIP_INSET = 2;

/** A point of the table's own frame (its top left corner is 0,0), in the room at the table's angle. */
function toRoom(table: FloorPlanRotatedBox, x: number, y: number): Point {
  const radians = (rotationOf(table) * Math.PI) / 180;
  const dx = x - table.width / 2;
  const dy = y - table.height / 2;
  return {
    x: table.x + table.width / 2 + dx * Math.cos(radians) - dy * Math.sin(radians),
    y: table.y + table.height / 2 + dx * Math.sin(radians) + dy * Math.cos(radians),
  };
}

/** Where a side's chairs stand, and a gap beyond: a strip outside that side, in the room. */
export function sideStrip(table: FloorPlanRotatedBox, side: SeatSide, reach: number): Point[] {
  const { width: w, height: h } = table;
  const i = STRIP_INSET;
  const box: [number, number, number, number] =
    side === 'top'
      ? [i, -reach, w - i, 0]
      : side === 'bottom'
        ? [i, h, w - i, h + reach]
        : side === 'left'
          ? [-reach, i, 0, h - i]
          : [w, i, w + reach, h - i];
  const [x0, y0, x1, y1] = box;
  return [
    toRoom(table, x0, y0),
    toRoom(table, x1, y0),
    toRoom(table, x1, y1),
    toRoom(table, x0, y1),
  ];
}

function boundsOf(points: readonly Point[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/**
 * How each table on a plan sets out its chairs (D1-0, ADR 0073 amendment 2026-12-11): its fixed sides (`seatSides`,
 * absent: Auto), and the sides that touch something: where another table, a wall or a bar, or the room's edge comes
 * within the chairs' reach plus `TOUCH_GAP`, at the items' angles. Those sides get no chairs.
 */
export function seatingOf(layout: FloorPlanLayout): ReadonlyMap<string, TableSeating> {
  // Layouts are never changed in place (the editor makes a new one): one answer per layout object.
  let seating = SEATING.get(layout);
  if (!seating) {
    seating = computeSeating(layout);
    SEATING.set(layout, seating);
  }
  return seating;
}

const SEATING = new WeakMap<FloorPlanLayout, ReadonlyMap<string, TableSeating>>();

function computeSeating(layout: FloorPlanLayout): Map<string, TableSeating> {
  const reach = CHAIR_GAP + CHAIR_DEPTH + TOUCH_GAP;
  const obstacles = [
    ...layout.tables,
    ...layout.pieces.filter((p) => p.kind === 'wall' || p.kind === 'bar'),
  ].map((item) => ({ key: item.key, shape: corners(item), box: rotatedBounds(item) }));
  const seating = new Map<string, TableSeating>();
  for (const table of layout.tables) {
    const blocked = new Set<SeatSide>();
    for (const side of SEAT_SIDES) {
      const strip = sideStrip(table, side, reach);
      const box = boundsOf(strip);
      const hit =
        !insideRoom(box, layout.room) ||
        obstacles.some(
          (o) => o.key !== table.key && meet(box, o.box) && polygonsOverlap(strip, o.shape),
        );
      if (hit) blocked.add(side);
    }
    seating.set(table.key, table.seatSides ? { sides: table.seatSides, blocked } : { blocked });
  }
  return seating;
}

/**
 * The seats a table's fixed sides would put on its blocked sides: the designer says "left side against T2: no chairs".
 * Auto moves them instead, so it hides none.
 */
export function hiddenSeats(seating: TableSeating): { side: SeatSide; seats: number }[] {
  const { sides } = seating;
  if (!sides) return [];
  return SEAT_SIDES.filter((side) => seating.blocked.has(side) && sides[side] > 0).map((side) => ({
    side,
    seats: sides[side],
  }));
}
