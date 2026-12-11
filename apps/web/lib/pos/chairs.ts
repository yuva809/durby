import {
  corners,
  type FloorPlanLayout,
  type FloorPlanRotatedBox,
  polygonsOverlap,
  rotatedBounds,
  rotationOf,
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

/** A chair's centre in the table's own frame (its top left corner is 0,0) and where its back faces: 0 = up, clockwise. */
export interface Chair {
  x: number;
  y: number;
  facing: number;
}

type Side = 'top' | 'right' | 'bottom' | 'left';
const FACING: Record<Side, number> = { top: 0, right: 90, bottom: 180, left: 270 };

/**
 * The chairs of a table: one per seat, spread evenly. Round tables around the circle from the top; square tables over
 * the four sides, opposite sides first; long tables along both long sides first, the ends only once those are full.
 * More seats than fit at the least spacing: as many chairs as fit (the table's label says the real count).
 */
export function chairsFor(
  shape: TableShape,
  seats: number,
  width: number,
  height: number,
): Chair[] {
  const wanted = Math.max(0, Math.floor(seats));
  if (wanted === 0) return [];
  if (shape === 'round') return roundChairs(wanted, width, height);
  const capacity = (side: Side) =>
    Math.max(1, Math.floor((side === 'top' || side === 'bottom' ? width : height) / PITCH));
  const counts: Record<Side, number> = { top: 0, right: 0, bottom: 0, left: 0 };
  const order: Side[] =
    shape === 'long'
      ? width >= height
        ? ['top', 'bottom', 'left', 'right']
        : ['left', 'right', 'top', 'bottom']
      : ['top', 'bottom', 'left', 'right'];
  let left = wanted;
  if (shape === 'long') {
    // The long sides, alternating, until they are full; then the ends.
    for (const pair of [order.slice(0, 2), order.slice(2)]) {
      let placed = true;
      while (left > 0 && placed) {
        placed = false;
        for (const side of pair) {
          if (left > 0 && counts[side] < capacity(side)) {
            counts[side]++;
            left--;
            placed = true;
          }
        }
      }
    }
  } else {
    let placed = true;
    while (left > 0 && placed) {
      placed = false;
      for (const side of order) {
        if (left > 0 && counts[side] < capacity(side)) {
          counts[side]++;
          left--;
          placed = true;
        }
      }
    }
  }
  const out = CHAIR_GAP + CHAIR_DEPTH / 2;
  return (['top', 'right', 'bottom', 'left'] as const).flatMap((side) =>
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
