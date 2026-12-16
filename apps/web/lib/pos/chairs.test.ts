import type { FloorPlanLayout, SeatSide } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import {
  CHAIR_DEPTH,
  CHAIR_GAP,
  type Chair,
  chairInRoom,
  chairsFor,
  crowdedTables,
  hiddenSeats,
  seatingOf,
} from './chairs';

const sides = (chairs: Chair[]) =>
  chairs.reduce<Record<number, number>>(
    (n, c) => ({ ...n, [c.facing]: (n[c.facing] ?? 0) + 1 }),
    {},
  );
const OUT = CHAIR_GAP + CHAIR_DEPTH / 2;

describe('chairsFor (Feature C)', () => {
  it('puts one chair per seat for 1–20 seats on every shape', () => {
    for (const shape of ['round', 'square', 'long'] as const) {
      for (let seats = 1; seats <= 20; seats++) {
        const size = seats > 8 ? [240, 100] : [100, 100];
        const [w, h] = shape === 'long' ? [Math.max(size[0]!, 200), 80] : [size[0]!, size[0]!];
        expect(chairsFor(shape, seats, w, h), `${shape} ${seats}`).toHaveLength(seats);
      }
    }
    expect(chairsFor('square', 0, 80, 80)).toEqual([]);
  });

  it('spreads a round table evenly around the circle, the first at the top', () => {
    const chairs = chairsFor('round', 4, 80, 80);
    expect(chairs.map((c) => c.facing)).toEqual([0, 90, 180, 270]);
    expect(chairs[0]).toMatchObject({ x: 40, facing: 0 });
    expect(chairs[0]!.y).toBeCloseTo(-OUT);
    expect(chairs[1]!.x).toBeCloseTo(80 + OUT);
    // Every chair the same distance from the middle.
    const radii = chairsFor('round', 7, 80, 80).map((c) => Math.hypot(c.x - 40, c.y - 40));
    for (const r of radii) expect(r).toBeCloseTo(40 + OUT);
  });

  it('Auto: a square table seats opposite sides first, two each, then the ends (no cross for a 4-top)', () => {
    expect(sides(chairsFor('square', 1, 80, 80))).toEqual({ 0: 1 });
    expect(sides(chairsFor('square', 2, 80, 80))).toEqual({ 0: 1, 180: 1 });
    expect(sides(chairsFor('square', 4, 80, 80))).toEqual({ 0: 2, 180: 2 });
    expect(sides(chairsFor('square', 6, 80, 80))).toEqual({ 0: 2, 180: 2, 90: 1, 270: 1 });
    expect(sides(chairsFor('square', 8, 80, 80))).toEqual({ 0: 2, 90: 2, 180: 2, 270: 2 });
    // Two on a side sit at a quarter and three quarters.
    expect(
      chairsFor('square', 4, 80, 80)
        .filter((c) => c.facing === 0)
        .map((c) => c.x),
    ).toEqual([20, 60]);
  });

  it('Auto: a long table fills both long sides with elbow room, then the ends, then closer', () => {
    expect(sides(chairsFor('long', 2, 120, 70))).toEqual({ 0: 1, 180: 1 });
    expect(sides(chairsFor('long', 4, 120, 70))).toEqual({ 0: 2, 180: 2 });
    expect(sides(chairsFor('long', 6, 200, 80))).toEqual({ 0: 3, 180: 3 });
    // 200 units: 6 a side with elbow room, 2 at each end; then closer, along the long sides first.
    expect(sides(chairsFor('long', 16, 200, 80))).toEqual({ 0: 6, 180: 6, 90: 2, 270: 2 });
    expect(sides(chairsFor('long', 20, 200, 80))).toEqual({ 0: 8, 180: 8, 90: 2, 270: 2 });
    // Standing on end: the long sides are left and right.
    expect(sides(chairsFor('long', 4, 80, 200))).toEqual({ 90: 2, 270: 2 });
  });

  it('Auto: blocked sides get no chairs, and their seats move to the free sides', () => {
    const blocked = (...s: SeatSide[]) => ({ blocked: new Set(s) });
    // A 4-top against a wall on top: all four below, while they fit with elbow room... then the ends.
    expect(sides(chairsFor('long', 4, 120, 70, blocked('top')))).toEqual({ 180: 4 });
    expect(sides(chairsFor('long', 6, 120, 70, blocked('top')))).toEqual({ 180: 4, 90: 1, 270: 1 });
    // In a corner.
    expect(sides(chairsFor('square', 4, 80, 80, blocked('top', 'left')))).toEqual({
      180: 2,
      90: 2,
    });
    // Nowhere to sit.
    expect(chairsFor('square', 4, 80, 80, blocked('top', 'right', 'bottom', 'left'))).toEqual([]);
  });

  it('fixed sides: exactly their counts, none on a blocked side, at most what fits', () => {
    const fixed = { top: 2, right: 0, bottom: 2, left: 0 };
    expect(sides(chairsFor('square', 4, 80, 80, { sides: fixed, blocked: new Set() }))).toEqual({
      0: 2,
      180: 2,
    });
    // A booth: one long side only.
    const booth = { top: 0, right: 0, bottom: 4, left: 0 };
    expect(sides(chairsFor('long', 4, 160, 60, { sides: booth, blocked: new Set() }))).toEqual({
      180: 4,
    });
    expect(
      sides(chairsFor('square', 4, 80, 80, { sides: fixed, blocked: new Set(['top'] as const) })),
    ).toEqual({ 180: 2 });
    expect(
      chairsFor('square', 40, 40, 40, {
        sides: { top: 10, right: 10, bottom: 10, left: 10 },
        blocked: new Set(),
      }),
    ).toHaveLength(8);
  });

  it('round tables lose the chairs that face a blocked side', () => {
    const all = chairsFor('round', 8, 80, 80);
    const some = chairsFor('round', 8, 80, 80, { blocked: new Set(['top'] as const) });
    // 8 around: the top quarter runs from 315° up to (not including) 45°.
    expect(all).toHaveLength(8);
    expect(some.map((c) => c.facing)).toEqual([45, 90, 135, 180, 225, 270]);
  });

  it('draws as many chairs as fit when there are more seats than room', () => {
    expect(chairsFor('square', 100, 40, 40).length).toBe(8);
    expect(chairsFor('round', 100, 40, 40).length).toBeLessThan(100);
    expect(chairsFor('round', 100, 40, 40).length).toBeGreaterThan(8);
  });

  it('turns chairs with their table, around its centre', () => {
    const table = { x: 100, y: 100, width: 80, height: 80, rotation: 90 };
    const top = chairInRoom(table, chairsFor('square', 1, 80, 80)[0]!);
    // The top chair of a table turned 90° stands on its right.
    expect(top.x + top.width / 2).toBeCloseTo(180 + OUT);
    expect(top.y + top.height / 2).toBeCloseTo(140);
    expect(top.rotation).toBe(90);
  });
});

describe('crowdedTables (Feature C: the designer hint)', () => {
  const layout = (tables: object[], pieces: object[] = []) =>
    ({ schemaVersion: 2, room: { width: 1000, height: 600 }, tables, pieces }) as FloorPlanLayout;
  const t = (key: string, x: number, y: number, rotation = 0) => ({
    key,
    x,
    y,
    width: 80,
    height: 80,
    rotation,
    tableId: null,
    create: { name: key, seats: 4, shape: 'square' },
  });
  // One chair a side, so the geometry checks every direction.
  const cross = { sides: { top: 1, right: 1, bottom: 1, left: 1 }, blocked: new Set<SeatSide>() };
  const chairsOf = (table: FloorPlanLayout['tables'][number]) =>
    chairsFor('square', 4, table.width, table.height, cross);

  it('finds chairs of two tables that touch, and leaves tables with room between them alone', () => {
    // 10 units apart: the chairs (13 units out) meet.
    expect(
      [...crowdedTables(layout([t('a', 100, 100), t('b', 190, 100)]), chairsOf)].sort(),
    ).toEqual(['a', 'b']);
    expect(crowdedTables(layout([t('a', 100, 100), t('b', 220, 100)]), chairsOf).size).toBe(0);
  });

  it('finds a chair that crosses a wall, at an angle too', () => {
    const wall = { key: 'w', kind: 'wall', x: 0, y: 90, width: 400, height: 6 };
    expect([...crowdedTables(layout([t('a', 100, 100)], [wall]), chairsOf)]).toEqual(['a']);
    expect(crowdedTables(layout([t('a', 100, 120)], [wall]), chairsOf).size).toBe(0);
    // Turned 45°, the chairs stand at the corners' sides and clear the wall.
    expect(crowdedTables(layout([t('a', 100, 112, 45)], [wall]), chairsOf).size).toBe(0);
  });

  it('leaves tables that overlap each other to the overlap warning', () => {
    expect(crowdedTables(layout([t('a', 100, 100), t('b', 120, 100)]), chairsOf).size).toBe(0);
  });
});

describe('seatingOf (D1-0: sides that touch something)', () => {
  const room = { width: 1000, height: 600 };
  const layout = (tables: object[], pieces: object[] = []) =>
    ({ schemaVersion: 3, room, tables, pieces }) as FloorPlanLayout;
  const t = (key: string, x: number, y: number, extra: object = {}) => ({
    key,
    x,
    y,
    width: 80,
    height: 80,
    tableId: null,
    create: { name: key, seats: 4, shape: 'square' },
    ...extra,
  });
  const blocked = (l: FloorPlanLayout, key: string) =>
    [...(seatingOf(l).get(key)?.blocked ?? [])].sort();

  it('blocks nothing for a table standing free', () => {
    expect(blocked(layout([t('a', 400, 300)]), 'a')).toEqual([]);
  });

  it('blocks the sides facing a close table, not those of a table with room between', () => {
    // 15 apart: within the chairs (13) and the gap (8).
    const close = layout([t('a', 100, 100), t('b', 195, 100)]);
    expect(blocked(close, 'a')).toEqual(['right']);
    expect(blocked(close, 'b')).toEqual(['left']);
    // 30 apart: chairs fit.
    expect(blocked(layout([t('a', 100, 100), t('b', 210, 100)]), 'a')).toEqual([]);
    // Diagonally across, corner to corner: neither side.
    expect(blocked(layout([t('a', 100, 100), t('b', 185, 185)]), 'a')).toEqual([]);
  });

  it('blocks sides against the room edge, a wall or a bar, but not a door or decor', () => {
    expect(blocked(layout([t('a', 0, 300)]), 'a')).toEqual(['left']);
    expect(blocked(layout([t('a', 920, 0)]), 'a')).toEqual(['right', 'top']);
    const wall = { key: 'w', kind: 'wall', x: 300, y: 90, width: 400, height: 6 };
    expect(blocked(layout([t('a', 400, 100)], [wall]), 'a')).toEqual(['top']);
    const bar = { key: 'b', kind: 'bar', x: 300, y: 190, width: 400, height: 40 };
    expect(blocked(layout([t('a', 400, 100)], [bar]), 'a')).toEqual(['bottom']);
    for (const kind of ['door', 'decor']) {
      expect(blocked(layout([t('a', 400, 100)], [{ ...wall, kind }]), 'a')).toEqual([]);
    }
  });

  it('turns the sides with the table', () => {
    // Turned 90°, the table's own top side faces right: a table close on the right blocks "top".
    const l = layout([t('a', 100, 100, { rotation: 90 }), t('b', 195, 100)]);
    expect(blocked(l, 'a')).toEqual(['top']);
    // Turned 45° tight into a corner, its own right side faces into the room; the other three reach a wall.
    expect(blocked(layout([t('a', 17, 17, { rotation: 45 })]), 'a')).toEqual([
      'bottom',
      'left',
      'top',
    ]);
  });

  it('carries fixed sides, and says which of their seats a blocked side hides', () => {
    const sides = { top: 2, right: 0, bottom: 2, left: 0 };
    const l = layout([t('a', 400, 6, { seatSides: sides })]);
    const seating = seatingOf(l).get('a')!;
    expect(seating.sides).toEqual(sides);
    expect([...seating.blocked]).toEqual(['top']);
    expect(hiddenSeats(seating)).toEqual([{ side: 'top', seats: 2 }]);
    // Auto moves seats instead of hiding them.
    expect(hiddenSeats(seatingOf(layout([t('a', 400, 6)])).get('a')!)).toEqual([]);
  });
});
