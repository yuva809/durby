import type { FloorPlanLayout } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import {
  CHAIR_DEPTH,
  CHAIR_GAP,
  type Chair,
  chairInRoom,
  chairsFor,
  crowdedTables,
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

  it('spreads a square table over the four sides, opposite sides first', () => {
    expect(sides(chairsFor('square', 1, 80, 80))).toEqual({ 0: 1 });
    expect(sides(chairsFor('square', 2, 80, 80))).toEqual({ 0: 1, 180: 1 });
    expect(sides(chairsFor('square', 4, 80, 80))).toEqual({ 0: 1, 90: 1, 180: 1, 270: 1 });
    expect(sides(chairsFor('square', 8, 80, 80))).toEqual({ 0: 2, 90: 2, 180: 2, 270: 2 });
    // Two on a side sit at a quarter and three quarters.
    expect(
      chairsFor('square', 8, 80, 80)
        .filter((c) => c.facing === 0)
        .map((c) => c.x),
    ).toEqual([20, 60]);
  });

  it('fills the long sides of a long table first, the ends only when they are full', () => {
    expect(sides(chairsFor('long', 6, 200, 80))).toEqual({ 0: 3, 180: 3 });
    // 200 units take 12 chairs a side: 24 only with the ends.
    expect(sides(chairsFor('long', 24, 200, 80))).toEqual({ 0: 12, 180: 12 });
    expect(sides(chairsFor('long', 26, 200, 80))).toEqual({ 0: 12, 180: 12, 90: 1, 270: 1 });
    // Standing on end: the long sides are left and right.
    expect(sides(chairsFor('long', 4, 80, 200))).toEqual({ 90: 2, 270: 2 });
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
  const chairsOf = (table: FloorPlanLayout['tables'][number]) =>
    chairsFor('square', 4, table.width, table.height);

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
