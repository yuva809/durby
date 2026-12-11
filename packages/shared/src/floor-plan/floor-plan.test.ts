import { describe, expect, it } from 'vitest';
import { TABLE_SHAPES } from '../api/pos-tables';
import { generateFloorPlan, type GeneratorInput } from './generate';
import {
  corners,
  FLOOR_PLAN_MAX_TABLES,
  floorPlanLayoutSchema,
  intoRoom,
  overlap,
  overlappingTables,
  coversWarning,
  FLOOR_PLAN_SCHEMA_VERSION,
  roomFromMetres,
  rotatedBounds,
  seatsOfSides,
  rotationOf,
  snap,
  snapItem,
  needsTableSetup,
} from './layout';
import { TABLE_PRESET_KEYS, TABLE_PRESETS } from './presets';

const id = (n: number) => `0190a000-0000-7000-8000-000000000${String(n).padStart(3, '0')}`;
const room = { width: 1000, height: 600 };
const table = (key: string, extra: object = {}) => ({
  key,
  x: 100,
  y: 100,
  width: 80,
  height: 80,
  tableId: id(1),
  create: null,
  ...extra,
});
const fresh = (name: string) => ({
  tableId: null,
  create: { name, seats: 4, shape: 'square' as const },
});
const piece = (key: string, extra: object = {}) => ({
  key,
  kind: 'wall',
  x: 0,
  y: 0,
  width: 200,
  height: 10,
  ...extra,
});
const ok = (layout: object) => floorPlanLayoutSchema.safeParse(layout).success;

describe('floor plan layout (ADR 0073)', () => {
  it('takes tables and pieces inside the room', () => {
    expect(ok({ room, tables: [], pieces: [] })).toBe(true);
    expect(
      ok({
        room,
        tables: [table('a'), table('b', { x: 920, y: 520, ...fresh('T2') })],
        pieces: [piece('w'), piece('d', { kind: 'decor', x: 800 })],
      }),
    ).toBe(true);
  });

  it('refuses rooms that are not 1000 on their longer side, or too narrow', () => {
    for (const bad of [
      { width: 900, height: 600 },
      { width: 1001, height: 600 },
      { width: 1000, height: 199 },
      { width: 1000 },
    ]) {
      expect(ok({ room: bad, tables: [], pieces: [] })).toBe(false);
    }
    expect(ok({ room: { width: 400, height: 1000 }, tables: [], pieces: [] })).toBe(true);
  });

  it('refuses what is outside, too small, not whole or unknown', () => {
    for (const extra of [
      { x: 921 },
      { y: 521 },
      { x: -1 },
      { width: 39 },
      { x: 10.5 },
      { width: 1001 },
      { rotation: 90 },
      { tableId: 'T1' },
      { tableId: null },
      { create: { name: 'T9', seats: 4, shape: 'square' } },
      { tableId: null, create: { name: ' ', seats: 4, shape: 'square' } },
      { tableId: null, create: { name: 'T9', seats: 0, shape: 'square' } },
      { tableId: null, create: { name: 'T9', seats: 4, shape: 'star' } },
      { key: 'A B' },
    ]) {
      expect(ok({ room, tables: [table('a', extra)], pieces: [] }), JSON.stringify(extra)).toBe(
        false,
      );
    }
    expect(ok({ room, tables: [], pieces: [piece('w', { kind: 'lamp' })] })).toBe(false);
    expect(ok({ room, tables: [], pieces: [piece('w', { height: 9 })] })).toBe(false);
  });

  it('refuses anything twice, and too many', () => {
    const two = (b: object) =>
      ok({ room, tables: [table('a'), table('b', { tableId: id(2), ...b })], pieces: [] });
    expect(two({})).toBe(true);
    expect(two({ key: 'a' })).toBe(false);
    expect(two({ tableId: id(1) })).toBe(false);
    expect(
      ok({ room, tables: [table('a', fresh('T1')), table('b', fresh(' T1 '))], pieces: [] }),
    ).toBe(false);
    const many = (n: number) =>
      ok({
        room,
        tables: Array.from({ length: n }, (_, i) => table(`t-${i}`, fresh(`T${i}`))),
        pieces: [],
      });
    expect(many(FLOOR_PLAN_MAX_TABLES)).toBe(true);
    expect(many(FLOOR_PLAN_MAX_TABLES + 1)).toBe(false);
    expect(
      ok({ room, tables: [], pieces: Array.from({ length: 101 }, (_, i) => piece(`p-${i}`)) }),
    ).toBe(false);
  });

  it('snaps, keeps boxes in the room and finds overlaps', () => {
    expect([0, 4, 5, 14, 996].map((v) => snap(v))).toEqual([0, 0, 10, 10, 1000]);
    expect(Object.is(snap(-3), 0)).toBe(true);
    const box = { x: 990, y: -20, width: 80, height: 80 };
    expect(intoRoom(box, room, 40)).toEqual({ x: 920, y: 0, width: 80, height: 80 });
    expect(intoRoom({ ...box, width: 5000, height: 1 }, room, 40)).toEqual({
      x: 0,
      y: 0,
      width: 1000,
      height: 40,
    });
    const a = { x: 0, y: 0, width: 10, height: 10 };
    expect(overlap(a, { ...a, x: 10 })).toBe(false);
    expect(overlap(a, { ...a, x: 9 })).toBe(true);
  });

  it('marks tables on tables, walls, doors and bars, but not on decor', () => {
    const layout = floorPlanLayoutSchema.parse({
      room,
      tables: [
        table('a'),
        table('b', { x: 150, tableId: id(2) }),
        table('c', { x: 400, tableId: id(3) }),
        table('d', { x: 600, tableId: id(4) }),
        table('e', { x: 800, tableId: id(5) }),
      ],
      pieces: [
        piece('w', { x: 390, y: 120 }),
        piece('p', { kind: 'decor', x: 790, y: 90, height: 100 }),
      ].map((p) => (p.key === 'w' ? { ...p, width: 100 } : p)),
    });
    expect([...overlappingTables(layout)].sort()).toEqual(['a', 'b', 'c']);
  });

  it('turns metres into a room', () => {
    expect(roomFromMetres(10, 6)).toEqual({ width: 1000, height: 600 });
    expect(roomFromMetres(6, 12)).toEqual({ width: 500, height: 1000 });
    expect(roomFromMetres(20, 2)).toBeNull();
  });
});

describe('floor plan generator (ADR 0073)', () => {
  const input = (extra: Partial<GeneratorInput> = {}): GeneratorInput => ({
    width: 10,
    height: 8,
    tables: 12,
    seats: 4,
    shape: 'square',
    existing: [],
    takenNames: [],
    ...extra,
  });
  const existing = (n: number, seats = 4) =>
    Array.from({ length: n }, (_, i) => ({
      id: id(i + 1),
      name: `T${i + 1}`,
      seats,
      shape: 'square' as const,
    }));
  const draft = (extra: Partial<GeneratorInput> = {}) => {
    const result = generateFloorPlan(input(extra));
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.layout;
  };

  it('fills rows with new tables', () => {
    const layout = draft();
    expect(layout.room).toEqual({ width: 1000, height: 800 });
    expect(layout.tables).toHaveLength(12);
    expect(layout.tables.map((t) => t.create?.name)).toEqual(
      Array.from({ length: 12 }, (_, i) => `T${i + 1}`),
    );
    // As many in each row as in the others: 4 + 4 + 4, spread over the room.
    const perRow = new Map<number, number>();
    for (const t of layout.tables) perRow.set(t.y, (perRow.get(t.y) ?? 0) + 1);
    expect([...perRow.values()]).toEqual([4, 4, 4]);
    expect(layout.tables[0]).toMatchObject({ width: 90, height: 90 });
    // 10 m - 4 x 0.9 m - 3 x 1.2 m - 2 x 0.6 m leaves 1.6 m for five gaps.
    expect(layout.tables.slice(0, 4).map((t) => t.x)).toEqual([92, 334, 576, 818]);
    const right = layout.tables[3]!;
    expect(1000 - right.x - right.width).toBe(layout.tables[0]!.x);
  });

  it('places the existing tables first and creates only the rest', () => {
    const layout = draft({ tables: 7, existing: existing(5) });
    expect(layout.tables.map((t) => t.tableId)).toEqual([
      ...existing(5).map((t) => t.id),
      null,
      null,
    ]);
    expect(layout.tables.slice(5).map((t) => t.create)).toEqual([
      { name: 'T6', seats: 4, shape: 'square' },
      { name: 'T7', seats: 4, shape: 'square' },
    ]);
    expect(draft({ tables: 5, existing: existing(5) }).tables.every((t) => t.tableId)).toBe(true);
  });

  it('never leaves an existing table out', () => {
    expect(generateFloorPlan(input({ tables: 3, existing: existing(5) }))).toEqual({
      ok: false,
      reason: 'existing',
      existing: 5,
    });
  });

  it('numbers on with the names in use and skips taken ones', () => {
    const names = (extra: Partial<GeneratorInput>) =>
      draft(extra).tables.flatMap((t) => (t.create ? [t.create.name] : []));
    expect(names({ tables: 3, takenNames: ['T1', 'T3'] })).toEqual(['T2', 'T4', 'T5']);
    const terrace = [{ id: id(1), name: 'Terrace 1', seats: 4, shape: 'round' as const }];
    expect(names({ tables: 3, existing: terrace, takenNames: ['T1'] })).toEqual([
      'Terrace 2',
      'Terrace 3',
    ]);
    expect(names({ tables: 2, takenNames: ['Window'] })).toEqual(['T1', 'T2']);
  });

  it('says how many fit, and makes no draft', () => {
    const result = generateFloorPlan(input({ width: 4.2, height: 4.2, tables: 30 }));
    expect(result).toEqual({ ok: false, reason: 'too_many', fits: 4 });
    expect(generateFloorPlan(input({ width: 4.2, height: 4.2, tables: 4 })).ok).toBe(true);
    expect(generateFloorPlan(input({ width: 4.2, height: 4.2, tables: 5 })).ok).toBe(false);
    // Already too many existing ones: none of them fit together.
    expect(
      generateFloorPlan(input({ width: 3, height: 3, tables: 9, existing: existing(9) })),
    ).toEqual({ ok: false, reason: 'too_many', fits: 0 });
    expect(
      generateFloorPlan(input({ width: 60, height: 60, tables: 101, seats: 2 })),
    ).toMatchObject({ ok: false, reason: 'too_many', fits: 100 });
  });

  it('refuses rooms out of range', () => {
    for (const [width, height] of [
      [1, 5],
      [61, 30],
      [50, 5],
      [Number.NaN, 5],
      [0, 0],
    ] as const) {
      expect(generateFloorPlan(input({ width, height }))).toEqual({ ok: false, reason: 'room' });
    }
  });

  it('always makes a valid layout without overlaps, the same one each time', () => {
    let made = 0;
    for (const [width, height] of [
      [4, 4],
      [10, 8],
      [7.3, 12.9],
      [25, 9],
      [60, 60],
      [60, 13],
    ] as const) {
      for (const shape of TABLE_SHAPES) {
        for (const seats of [1, 2, 4, 6, 10, 100]) {
          for (const tables of [1, 5, 17, 60, 100]) {
            const ask = input({ width, height, shape, seats, tables, existing: existing(1, 6) });
            const result = generateFloorPlan(ask);
            expect(generateFloorPlan(ask)).toEqual(result);
            if (!result.ok) {
              expect(result.reason).toBe('too_many');
              continue;
            }
            made += 1;
            const parsed = floorPlanLayoutSchema.safeParse(result.layout);
            expect(parsed.success, JSON.stringify(ask)).toBe(true);
            expect([...overlappingTables(result.layout)], JSON.stringify(ask)).toEqual([]);
            expect(result.layout.tables).toHaveLength(tables);
          }
        }
      }
    }
    expect(made).toBeGreaterThan(100);
  });

  it('what it says fits does fit', () => {
    for (const seats of [2, 4, 8]) {
      const result = generateFloorPlan(input({ width: 9, height: 7, tables: 100, seats }));
      if (result.ok || result.reason !== 'too_many') throw new Error('expected too many');
      expect(generateFloorPlan(input({ width: 9, height: 7, tables: result.fits, seats })).ok).toBe(
        true,
      );
      expect(
        generateFloorPlan(input({ width: 9, height: 7, tables: result.fits + 1, seats })).ok,
      ).toBe(false);
    }
  });
});

describe('layout schema version 2: rotation (ADR 0073 amendment 2026-12-09)', () => {
  const v2 = (tables: object[], pieces: object[] = []) => ({
    schemaVersion: 2,
    room,
    tables,
    pieces,
  });

  it('reads a version 1 layout exactly as stored: no schemaVersion, no rotation, every item at 0°', () => {
    const stored = { room, tables: [table('a')], pieces: [piece('w')] };
    const parsed = floorPlanLayoutSchema.parse(stored);
    expect(parsed).toEqual(stored);
    expect(parsed.tables.map(rotationOf)).toEqual([0]);
  });

  it('refuses a rotation in a version 1 layout', () => {
    expect(ok({ room, tables: [table('a', { rotation: 45 })], pieces: [] })).toBe(false);
    expect(ok({ room, tables: [], pieces: [piece('w', { rotation: 90 })] })).toBe(false);
  });

  it('takes version 2 with rotated tables and pieces, and items without rotation', () => {
    const parsed = floorPlanLayoutSchema.parse(
      v2(
        [table('a', { rotation: 45 }), table('b', { x: 300, ...fresh('T2') })],
        [piece('w', { y: 300, rotation: 90 })],
      ),
    );
    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.tables.map(rotationOf)).toEqual([45, 0]);
    expect(parsed.pieces[0]!.rotation).toBe(90);
  });

  it('takes whole degrees 0–359, stores 360 as 0, refuses negative or decimal degrees', () => {
    for (const degrees of [0, 15, 359]) {
      expect(
        floorPlanLayoutSchema.parse(v2([table('a', { rotation: degrees })])).tables[0]!.rotation,
      ).toBe(degrees);
    }
    expect(
      floorPlanLayoutSchema.parse(v2([table('a', { rotation: 360 })])).tables[0]!.rotation,
    ).toBe(0);
    for (const bad of [-15, 7.5, 361, '90', null])
      expect(ok(v2([table('a', { rotation: bad })]))).toBe(false);
  });

  it('refuses another schemaVersion', () => {
    expect(ok({ schemaVersion: 1, room, tables: [], pieces: [] })).toBe(false);
    expect(ok({ schemaVersion: 4, room, tables: [], pieces: [] })).toBe(false);
  });

  it('checks the rotated item against the room, not its unrotated box', () => {
    // 40 × 200 against the top wall: upright it pokes out above, turned 90° it lies flat inside.
    const long = { x: 300, y: -80, width: 40, height: 200 };
    expect(ok(v2([table('a', long)]))).toBe(false);
    expect(ok(v2([table('a', { ...long, rotation: 90 })]))).toBe(true);
    // A square in the corner fits upright, but its corners leave the room at 45°.
    const corner = { x: 0, y: 0, width: 80, height: 80 };
    expect(ok(v2([table('a', corner)]))).toBe(true);
    expect(ok(v2([table('a', { ...corner, rotation: 45 })]))).toBe(false);
  });
});

describe('rotatedBounds', () => {
  it('is the box itself at 0° and 180°, and swaps the sides at 90°', () => {
    const box = { x: 100, y: 100, width: 200, height: 40 };
    expect(rotatedBounds(box)).toEqual(box);
    expect(rotatedBounds({ ...box, rotation: 180 })).toEqual(box);
    const turned = rotatedBounds({ ...box, rotation: 90 });
    expect(turned.width).toBeCloseTo(40);
    expect(turned.height).toBeCloseTo(200);
    expect(turned.x).toBeCloseTo(180);
    expect(turned.y).toBeCloseTo(20);
  });

  it('grows a square to its diagonal at 45°, around the same centre', () => {
    const b = rotatedBounds({ x: 100, y: 100, width: 80, height: 80, rotation: 45 });
    expect(b.width).toBeCloseTo(80 * Math.SQRT2);
    expect(b.x + b.width / 2).toBeCloseTo(140);
    expect(b.y + b.height / 2).toBeCloseTo(140);
  });
});

describe('geometry at an angle (Feature C)', () => {
  const at = (x: number, y: number, width: number, height: number, rotation = 0) => ({
    x,
    y,
    width,
    height,
    rotation,
  });

  it('overlap: boxes that meet only through their bounds are apart at 45°; a real overlap is found', () => {
    // Two squares at 45° on a diagonal: their bounds overlap, the diamonds only come near.
    const one = at(100, 100, 80, 80, 45);
    const two = at(200, 200, 80, 80, 45);
    expect(overlap(rotatedBounds(one), rotatedBounds(two))).toBe(true);
    expect(overlap(one, two)).toBe(false);
    expect(overlap(at(100, 100, 80, 80), at(200, 100, 80, 80))).toBe(false);
    expect(overlap(at(100, 100, 80, 80, 45), at(160, 100, 80, 80, 45))).toBe(true);
    // A long table turned 90° reaches a table above it that it misses upright.
    expect(overlap(at(100, 200, 200, 40), at(180, 100, 40, 40))).toBe(false);
    expect(overlap(at(100, 200, 200, 40, 90), at(180, 100, 40, 40))).toBe(true);
    // Touching edges don't overlap, also turned by 90°.
    expect(overlap(at(0, 0, 80, 80, 90), at(80, 0, 80, 80, 90))).toBe(false);
  });

  it('marks overlapping tables at their angle', () => {
    const layout = {
      schemaVersion: 2 as const,
      room,
      tables: [
        { ...table('a'), ...at(100, 200, 200, 40, 90) },
        { ...table('b'), ...at(180, 100, 40, 40), tableId: id(2) },
      ],
      pieces: [],
    };
    expect([...overlappingTables(layout)].sort()).toEqual(['a', 'b']);
    expect(
      overlappingTables({
        ...layout,
        tables: [{ ...layout.tables[0]!, rotation: 0 }, layout.tables[1]!],
      }).size,
    ).toBe(0);
  });

  it('intoRoom moves a rotated item until it is inside, in whole units', () => {
    const moved = intoRoom(at(-20, -20, 80, 80, 45), room, 40);
    expect(Number.isInteger(moved.x) && Number.isInteger(moved.y)).toBe(true);
    const b = rotatedBounds(moved);
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.x).toBeLessThan(1);
    // A long table turned 90° against the bottom wall.
    const low = intoRoom(at(400, 560, 200, 40, 90), room, 40);
    expect(rotatedBounds(low).y + rotatedBounds(low).height).toBeLessThanOrEqual(600);
    expect(low.x).toBe(400);
    // Inside already: unchanged.
    expect(intoRoom(at(300, 300, 80, 80, 30), room, 40)).toEqual(at(300, 300, 80, 80, 30));
  });

  it('snapItem snaps the corner upright and the centre at an angle', () => {
    expect(snapItem(at(103, 98, 80, 80))).toMatchObject({ x: 100, y: 100 });
    // 110 wide at 45°: centre 168 → 170, corner 115.
    expect(snapItem(at(113, 100, 110, 80, 45))).toMatchObject({ x: 115, y: 100 });
  });

  it('corners turn around the centre', () => {
    const [topLeft] = corners(at(0, 0, 100, 40, 90));
    expect(topLeft!.x).toBeCloseTo(70);
    expect(topLeft!.y).toBeCloseTo(-30);
  });
});

describe('layout schema version 3: tables set up in the plan (ADR 0073 amendment 2026-12-11)', () => {
  const v3 = (tables: object[], pieces: object[] = []) => ({
    schemaVersion: 3,
    room,
    tables,
    pieces,
  });
  const sides = { top: 2, right: 0, bottom: 2, left: 0 };

  it('writes version 3 from D1', () => {
    expect(FLOOR_PLAN_SCHEMA_VERSION).toBe(3);
  });

  it('reads versions 1 and 2 unchanged next to version 3', () => {
    expect(ok({ room, tables: [table('a')], pieces: [] })).toBe(true);
    expect(ok({ schemaVersion: 2, room, tables: [table('a', { rotation: 30 })], pieces: [] })).toBe(
      true,
    );
    const parsed = floorPlanLayoutSchema.parse(
      v3([table('a', { rotation: 30, seatSides: sides })]),
    );
    expect(parsed.schemaVersion).toBe(3);
    expect(parsed.tables[0]!.seatSides).toEqual(sides);
  });

  it('keeps seatSides, update and booking fields to version 3', () => {
    const v2 = (tables: object[]) => ({ schemaVersion: 2, room, tables, pieces: [] });
    expect(ok(v2([table('a', { seatSides: sides })]))).toBe(false);
    expect(ok(v2([table('a', { update: { to: { name: 'T9' }, from: { name: 'T1' } } })]))).toBe(
      false,
    );
    expect(
      ok(v2([table('a', { tableId: null, create: { ...fresh('T2').create, minParty: 2 } })])),
    ).toBe(false);
    expect(ok({ room, tables: [table('a', { seatSides: sides })], pieces: [] })).toBe(false);
  });

  it('takes an update of the table and its booking rule, with the values it started from', () => {
    const update = {
      to: { name: 'T9', seats: 6, bookingMode: 'staff_only', minParty: 2, maxParty: null },
      from: { name: 'T1', seats: 4, bookingMode: 'all', minParty: 1, maxParty: 4 },
    };
    expect(floorPlanLayoutSchema.parse(v3([table('a', { update })])).tables[0]!.update).toEqual(
      update,
    );
    // Nothing changed, or a change without where it started.
    expect(ok(v3([table('a', { update: { to: {}, from: {} } })]))).toBe(false);
    expect(ok(v3([table('a', { update: { to: { name: 'T9' }, from: {} } })]))).toBe(false);
    // A new table has nothing to update.
    expect(
      ok(v3([table('a', { ...fresh('T2'), update: { to: { name: 'x' }, from: { name: 'y' } } })])),
    ).toBe(false);
    expect(ok(v3([table('a', { update: { to: { bookingMode: 'nobody' }, from: {} } })]))).toBe(
      false,
    );
  });

  it('takes the booking mode and covers of a new table', () => {
    const create = { name: 'T2', seats: 4, shape: 'square', bookingMode: 'walk_in_only' };
    expect(
      floorPlanLayoutSchema.parse(
        v3([table('a', { tableId: null, create: { ...create, minParty: 2, maxParty: 4 } })]),
      ).tables[0]!.create,
    ).toEqual({ ...create, minParty: 2, maxParty: 4 });
  });

  it('refuses min covers above max covers', () => {
    const create = { name: 'T2', seats: 4, shape: 'square', minParty: 5, maxParty: 4 };
    expect(ok(v3([table('a', { tableId: null, create })]))).toBe(false);
    const update = { to: { minParty: 5 }, from: { minParty: 1 } };
    expect(ok(v3([table('a', { update: { ...update, to: { minParty: 5, maxParty: 4 } } })]))).toBe(
      false,
    );
  });

  it('takes 0 to the most seats per side, at least one seat in all, and no sides on round tables', () => {
    expect(ok(v3([table('a', { seatSides: { top: 1, right: 0, bottom: 0, left: 0 } })]))).toBe(
      true,
    );
    expect(ok(v3([table('a', { seatSides: { top: 0, right: 0, bottom: 0, left: 0 } })]))).toBe(
      false,
    );
    expect(ok(v3([table('a', { seatSides: { top: -1, right: 0, bottom: 2, left: 0 } })]))).toBe(
      false,
    );
    expect(ok(v3([table('a', { seatSides: { top: 2, bottom: 2 } })]))).toBe(false);
    const round = { name: 'R1', seats: 4, shape: 'round' };
    expect(ok(v3([table('a', { tableId: null, create: round, seatSides: sides })]))).toBe(false);
    expect(
      ok(
        v3([
          table('a', {
            seatSides: sides,
            update: { to: { shape: 'round' }, from: { shape: 'square' } },
          }),
        ]),
      ),
    ).toBe(false);
  });

  it('one capacity rule: with fixed sides the seats are their sum, where the layout carries both', () => {
    expect(seatsOfSides(sides)).toBe(4);
    expect(seatsOfSides({ top: 3, right: 1, bottom: 3, left: 1 })).toBe(8);
    const create = (seats: number) => ({ name: 'T2', seats, shape: 'long' });
    expect(ok(v3([table('a', { tableId: null, create: create(4), seatSides: sides })]))).toBe(true);
    expect(ok(v3([table('a', { tableId: null, create: create(5), seatSides: sides })]))).toBe(
      false,
    );
    const update = (seats: number) => ({ to: { seats }, from: { seats: 2 } });
    expect(ok(v3([table('a', { seatSides: sides, update: update(4) })]))).toBe(true);
    expect(ok(v3([table('a', { seatSides: sides, update: update(6) })]))).toBe(false);
    // Auto (no sides): any seats.
    expect(ok(v3([table('a', { tableId: null, create: create(7) })]))).toBe(true);
  });

  it('warns, without refusing, when max covers is above the seats', () => {
    expect(coversWarning({ seats: 4, minParty: 1, maxParty: null })).toBeNull();
    expect(coversWarning({ seats: 4, minParty: 2, maxParty: 4 })).toBeNull();
    expect(coversWarning({ seats: 4, minParty: 1, maxParty: 6 })).toBe('above_seats');
    expect(coversWarning({ seats: 4, minParty: 5, maxParty: null })).toBe('above_seats');
    const create = { name: 'T2', seats: 4, shape: 'square', maxParty: 6 };
    expect(ok(v3([table('a', { tableId: null, create })]))).toBe(true);
  });
});

describe('table presets (D1)', () => {
  it('each is a valid new table in a version 3 layout', () => {
    for (const key of TABLE_PRESET_KEYS) {
      const preset = TABLE_PRESETS[key];
      const layout = {
        schemaVersion: 3,
        room: { width: 1000, height: 600 },
        tables: [
          {
            key: 't-1',
            x: 100,
            y: 100,
            width: preset.width,
            height: preset.height,
            tableId: null,
            create: {
              name: 'T1',
              seats: preset.seats,
              shape: preset.shape,
              ...(preset.bookingMode && { bookingMode: preset.bookingMode }),
            },
            ...(preset.seatSides && { seatSides: preset.seatSides }),
          },
        ],
        pieces: [],
      };
      expect(floorPlanLayoutSchema.safeParse(layout).success, key).toBe(true);
    }
  });

  it('keeps the one capacity rule: fixed sides add up to the seats', () => {
    const { booth } = TABLE_PRESETS;
    expect(seatsOfSides(booth.seatSides!)).toBe(booth.seats);
  });

  it('knows when a layout needs version 3', () => {
    const base = { key: 'a', x: 0, y: 0, width: 80, height: 80 };
    const plain = { ...base, tableId: null, create: { name: 'A', seats: 2, shape: 'square' } };
    expect(needsTableSetup({ tables: [plain] })).toBe(false);
    expect(
      needsTableSetup({ tables: [{ ...plain, create: { ...plain.create, minParty: 2 } }] }),
    ).toBe(true);
    expect(needsTableSetup({ tables: [{ ...plain, seatSides: { top: 1 } }] })).toBe(true);
  });
});
