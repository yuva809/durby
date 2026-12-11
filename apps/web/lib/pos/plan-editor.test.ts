import {
  type FloorPlanLayout,
  floorPlanLayoutSchema,
  overlap,
  overlappingTables,
} from '@durby/shared';
import { describe, expect, it } from 'vitest';
import {
  type EditorAction,
  editorReducer,
  type EditorState,
  initialEditor,
  sameLayout,
  withExisting,
  withoutGone,
} from './plan-editor';

const id = (n: number) => `0190a000-0000-7000-8000-000000000${String(n).padStart(3, '0')}`;
const LAYOUT: FloorPlanLayout = {
  room: { width: 1000, height: 600 },
  tables: [
    { key: 't-1', x: 100, y: 100, width: 80, height: 80, tableId: id(1), create: null },
    {
      key: 't-2',
      x: 300,
      y: 100,
      width: 80,
      height: 80,
      tableId: null,
      create: { name: 'T2', seats: 4, shape: 'square' },
    },
  ],
  pieces: [{ key: 'wall-1', kind: 'wall', x: 0, y: 0, width: 300, height: 20 }],
};

const run = (state: EditorState, ...actions: EditorAction[]) =>
  actions.reduce((s, action) => {
    const next = editorReducer(s, action);
    // Whatever happens, the layout can be saved.
    expect(floorPlanLayoutSchema.safeParse(next.layout).success, JSON.stringify(action)).toBe(true);
    return next;
  }, state);
const start = () => initialEditor(LAYOUT);
const box = (state: EditorState, key: string) => {
  const item = [...state.layout.tables, ...state.layout.pieces].find((i) => i.key === key)!;
  return [item.x, item.y, item.width, item.height];
};
const place = (key: string, b: object, exact = false): EditorAction => ({
  type: 'place',
  key,
  box: b,
  exact,
});

describe('floor plan editor', () => {
  it('snaps and keeps items in the room', () => {
    const state = run(start(), place('t-1', { x: 127, y: 583 }));
    expect(box(state, 't-1')).toEqual([130, 520, 80, 80]);
    expect(box(run(state, place('t-1', { x: -50 })), 't-1')).toEqual([0, 520, 80, 80]);
    expect(box(run(state, place('t-1', { width: 5, height: 3000 })), 't-1')).toEqual([
      130, 0, 40, 600,
    ]);
    // Exact values from the fields; nonsense is ignored.
    expect(box(run(state, place('t-1', { x: 127.4 }, true)), 't-1')[0]).toBe(127);
    expect(run(state, place('t-1', { x: Number.NaN }))).toBe(state);
    expect(box(run(state, place('wall-1', { height: 1 })), 'wall-1')).toEqual([0, 0, 300, 10]);
  });

  it('a drag is one step, whatever it passes through', () => {
    const state = run(
      start(),
      { type: 'dragStart', key: 't-1' },
      place('t-1', { x: 150 }),
      place('t-1', { x: 200 }),
      place('t-1', { x: 250 }),
    );
    expect(state.selected).toBe('t-1');
    expect(state.past).toHaveLength(0);
    // No undo in the middle of a drag.
    expect(run(state, { type: 'undo' })).toBe(state);
    const ended = run(state, { type: 'dragEnd' });
    expect(ended.past).toEqual([LAYOUT]);
    expect(box(ended, 't-1')[0]).toBe(250);
    expect(run(ended, { type: 'undo' }).layout).toBe(LAYOUT);
    expect(run(state, { type: 'dragCancel' }).layout).toBe(LAYOUT);
    // A tap that moves nothing is no step.
    expect(run(start(), { type: 'dragStart', key: 't-1' }, { type: 'dragEnd' }).past).toEqual([]);
  });

  it('undoes and redoes; a new change drops what was undone', () => {
    let state = run(start(), place('t-1', { x: 200 }), place('t-1', { x: 400 }));
    state = run(state, { type: 'undo' });
    expect(box(state, 't-1')[0]).toBe(200);
    state = run(state, { type: 'redo' });
    expect(box(state, 't-1')[0]).toBe(400);
    state = run(state, { type: 'undo' }, { type: 'undo' });
    expect(state.layout).toBe(LAYOUT);
    expect(run(state, { type: 'undo' })).toBe(state);
    state = run(state, place('t-2', { x: 500 }));
    expect(state.future).toEqual([]);
    expect(run(state, { type: 'redo' })).toBe(state);
    // Setting what is there already is no step.
    expect(run(state, place('t-2', { x: 500 }))).toBe(state);
  });

  it('adds pieces and tables where there is room, once', () => {
    let state = run(start(), { type: 'addPiece', kind: 'bar' }, { type: 'addPiece', kind: 'bar' });
    expect(state.layout.pieces.map((p) => p.key)).toEqual(['wall-1', 'bar-1', 'bar-2']);
    expect(state.selected).toBe('bar-2');
    state = run(
      state,
      { type: 'addTable', tableId: id(3), seats: 4 },
      { type: 'addTable', tableId: id(3), seats: 4 },
    );
    expect(state.layout.tables.map((t) => t.key)).toEqual(['t-1', 't-2', 't-3']);
    expect([...overlappingTables(state.layout)]).toEqual([]);
    const all = [...state.layout.pieces, ...state.layout.tables];
    for (const [i, a] of all.entries()) {
      for (const b of all.slice(i + 1)) expect(overlap(a, b), `${a.key} ${b.key}`).toBe(false);
    }
    expect(run(start(), { type: 'addTable', tableId: id(1), seats: 4 }).layout).toBe(LAYOUT);
  });

  it('a wide piece fits a narrow room', () => {
    const narrow = initialEditor({ room: { width: 200, height: 1000 }, tables: [], pieces: [] });
    expect(box(run(narrow, { type: 'addPiece', kind: 'bar' }), 'bar-1')[2]).toBe(200);
  });

  it('a room full of things still takes one more', () => {
    let state = initialEditor({
      room: { width: 1000, height: 200 },
      tables: [],
      pieces: [{ key: 'wall-1', kind: 'wall', x: 0, y: 0, width: 1000, height: 200 }],
    });
    state = run(state, { type: 'addTable', tableId: id(1), seats: 8 });
    expect(box(state, 't-1')).toEqual([0, 0, 110, 80]);
  });

  it('changes new tables only, and removes anything', () => {
    let state = run(
      start(),
      { type: 'rename', key: 't-2', create: { name: 'Window' } },
      { type: 'rename', key: 't-1', create: { name: 'No' } },
    );
    expect(state.layout.tables.map((t) => t.create?.name)).toEqual([undefined, 'Window']);
    state = run(state, { type: 'select', key: 't-1' }, { type: 'remove', key: 't-1' });
    expect(state.layout.tables.map((t) => t.key)).toEqual(['t-2']);
    expect(state.selected).toBeNull();
    expect(run(state, { type: 'remove', key: 'wall-1' }).layout.pieces).toEqual([]);
  });

  it('a smaller room pulls everything inside', () => {
    const state = run(start(), place('t-1', { x: 900, y: 500 }), {
      type: 'room',
      room: { width: 300, height: 1000 },
    });
    expect(box(state, 't-1')).toEqual([220, 500, 80, 80]);
    expect(box(state, 'wall-1')).toEqual([0, 0, 300, 20]);
  });

  it('a generated layout is one step back', () => {
    const generated = { ...LAYOUT, tables: [] };
    const state = run(start(), { type: 'replace', layout: generated });
    expect(state.layout).toBe(generated);
    expect(run(state, { type: 'undo' }).layout).toBe(LAYOUT);
  });

  it('loading starts over', () => {
    const state = run(start(), place('t-1', { x: 200 }), { type: 'load', layout: LAYOUT });
    expect(state).toEqual(initialEditor(LAYOUT));
  });

  it('leaves out tables that are gone, keeps new ones', () => {
    expect(withoutGone(LAYOUT, new Set([id(1)]))).toBe(LAYOUT);
    expect(withoutGone(LAYOUT, new Set()).tables.map((t) => t.key)).toEqual(['t-2']);
    expect(sameLayout(LAYOUT, structuredClone(LAYOUT))).toBe(true);
    expect(sameLayout(LAYOUT, withoutGone(LAYOUT, new Set()))).toBe(false);
  });

  it('compares content, not the order of fields', () => {
    const reversed = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(reversed)
        : value !== null && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .reverse()
                .map(([k, v]) => [k, reversed(v)]),
            )
          : value;
    const stored = reversed(LAYOUT) as FloorPlanLayout;
    expect(JSON.stringify(stored)).not.toBe(JSON.stringify(LAYOUT));
    expect(sameLayout(LAYOUT, stored)).toBe(true);
    const [first, second] = LAYOUT.tables;
    expect(sameLayout(LAYOUT, { ...LAYOUT, tables: [second!, first!] })).toBe(false);
    expect(sameLayout(LAYOUT, { ...LAYOUT, tables: [{ ...first!, x: 110 }, second!] })).toBe(false);
  });

  it('recognises new tables that exist by now', () => {
    const t2 = { id: id(2), name: 'T2' };
    expect(withExisting(LAYOUT, [{ id: id(1), name: 'T1' }])).toBe(LAYOUT);
    const found = withExisting(LAYOUT, [{ id: id(1), name: 'T1' }, t2]);
    expect(found.tables[1]).toMatchObject({ tableId: id(2), create: null, x: 300 });
    expect(floorPlanLayoutSchema.safeParse(found).success).toBe(true);
    // A table that is on the plan already isn't put there twice.
    const renamed = [{ id: id(1), name: 'T2' }];
    expect(withExisting(LAYOUT, renamed)).toBe(LAYOUT);
  });

  it('keeps a version 2 layout and its rotations through every edit (C0 reads them, it does not draw them)', () => {
    const v2: FloorPlanLayout = {
      ...LAYOUT,
      schemaVersion: 2,
      tables: LAYOUT.tables.map((t, i) => (i === 0 ? { ...t, rotation: 90 } : t)),
      pieces: LAYOUT.pieces.map((p) => ({ ...p, y: 200, rotation: 90 })),
    };
    const state = run(
      initialEditor(v2),
      place('t-1', { x: 200 }),
      { type: 'addPiece', kind: 'bar' },
      { type: 'rename', key: 't-2', create: { name: 'Window' } },
      { type: 'room', room: { width: 1000, height: 800 } },
      { type: 'undo' },
      { type: 'redo' },
    );
    expect(state.layout.schemaVersion).toBe(2);
    expect(state.layout.tables.map((t) => t.rotation)).toEqual([90, undefined]);
    expect(state.layout.pieces[0]!.rotation).toBe(90);
    expect(withoutGone(state.layout, new Set()).schemaVersion).toBe(2);
  });

  it('rotates as one step each, whole degrees 0–359, and makes the plan version 2', () => {
    let state = run(start(), { type: 'rotate', key: 't-1', rotation: 15 });
    expect(state.layout.tables[0]!.rotation).toBe(15);
    expect(state.layout.schemaVersion).toBe(2);
    state = run(
      state,
      { type: 'rotate', key: 't-1', rotation: -15 },
      { type: 'rotate', key: 'wall-1', rotation: 372.4 },
    );
    expect(state.layout.tables[0]!.rotation).toBe(345);
    expect(state.layout.pieces[0]!.rotation).toBe(12);
    expect(state.past).toHaveLength(3);
    state = run(state, { type: 'undo' }, { type: 'undo' });
    expect(state.layout.tables[0]!.rotation).toBe(15);
    state = run(state, { type: 'redo' });
    expect(state.layout.tables[0]!.rotation).toBe(345);
    // Back to 0: no angle stored.
    expect(
      run(state, { type: 'rotate', key: 't-1', rotation: 360 }).layout.tables[0]!.rotation,
    ).toBeUndefined();
    // The same angle again changes nothing.
    expect(run(state, { type: 'rotate', key: 't-1', rotation: 345 })).toBe(state);
    // A version 3 plan (ADR 0073 amendment 2026-12-11) stays version 3.
    const v3 = initialEditor({ ...LAYOUT, schemaVersion: 3 });
    expect(run(v3, { type: 'rotate', key: 't-1', rotation: 15 }).layout.schemaVersion).toBe(3);
  });

  it('a rotate handle drag is one step, and Escape-like cancel goes back', () => {
    const dragged = run(
      start(),
      { type: 'dragStart', key: 't-1' },
      { type: 'rotate', key: 't-1', rotation: 15 },
      { type: 'rotate', key: 't-1', rotation: 30 },
      { type: 'rotate', key: 't-1', rotation: 45 },
      { type: 'dragEnd' },
    );
    expect(dragged.layout.tables[0]!.rotation).toBe(45);
    expect(dragged.past).toHaveLength(1);
    expect(run(dragged, { type: 'undo' }).layout).toBe(LAYOUT);
    const cancelled = run(
      start(),
      { type: 'dragStart', key: 't-1' },
      { type: 'rotate', key: 't-1', rotation: 90 },
      { type: 'dragCancel' },
    );
    expect(cancelled.layout).toBe(LAYOUT);
  });

  it('turning an item against a wall moves it back into the room', () => {
    // The wall is 300 × 20 at the top: upright at y 0; turned 90° it would poke out above, so it moves down.
    const state = run(start(), { type: 'rotate', key: 'wall-1', rotation: 90 });
    const wall = state.layout.pieces[0]!;
    expect(wall.y).toBeGreaterThanOrEqual(140);
    expect(wall.x).toBe(0);
  });

  it('snaps the centre of a turned table to the grid when dragged', () => {
    const state = run(
      start(),
      { type: 'rotate', key: 't-1', rotation: 45 },
      place('t-1', { x: 213, y: 207 }),
    );
    const t = state.layout.tables[0]!;
    expect((t.x + t.width / 2) % 10).toBe(0);
    expect((t.y + t.height / 2) % 10).toBe(0);
  });
});

describe('setting tables up (D1)', () => {
  const current = new Map([
    [
      id(1),
      {
        name: 'T1',
        seats: 4,
        shape: 'square' as const,
        bookingMode: 'all' as const,
        minParty: 1,
        maxParty: null,
      },
    ],
  ]);
  const keysOf = (state: EditorState) => state.layout.tables.map((t) => t.key);

  it('selects more with Shift and with a box, and moves the selection as one step', () => {
    const state = run(
      start(),
      { type: 'select', key: 't-1' },
      { type: 'select', key: 't-2', add: true },
    );
    expect(state.selection).toEqual(['t-1', 't-2']);
    expect(run(state, { type: 'select', key: 't-1', add: true }).selection).toEqual(['t-2']);
    expect(run(start(), { type: 'selectMany', keys: ['t-2', 'wall-1'] }).selection).toEqual([
      't-2',
      'wall-1',
    ]);
    const moved = run(
      state,
      { type: 'dragStart', key: 't-1' },
      { type: 'moveGroup', dx: 48, dy: 0 },
      { type: 'moveGroup', dx: 103, dy: 0 },
      { type: 'dragEnd' },
    );
    expect([box(moved, 't-1')[0], box(moved, 't-2')[0]]).toEqual([200, 400]);
    expect(moved.selection).toEqual(['t-1', 't-2']);
    const undone = run(moved, { type: 'undo' });
    expect([box(undone, 't-1')[0], box(undone, 't-2')[0]]).toEqual([100, 300]);
    const nudged = run(state, { type: 'nudge', dx: 10, dy: 0 });
    expect([box(nudged, 't-1')[0], box(nudged, 't-2')[0]]).toEqual([110, 310]);
    expect(nudged.past).toHaveLength(1);
  });

  it('edits several tables at once and removes the selection', () => {
    const state = run(
      start(),
      { type: 'selectMany', keys: ['t-1', 't-2'] },
      { type: 'edit', keys: ['t-1', 't-2'], fields: { seats: 6 }, current },
    );
    expect(state.layout.schemaVersion).toBe(3);
    expect(state.layout.tables[0]!.update).toEqual({ to: { seats: 6 }, from: { seats: 4 } });
    expect(state.layout.tables[1]!.create?.seats).toBe(6);
    const gone = run(state, { type: 'removeSelected' });
    expect(keysOf(gone)).toEqual([]);
    expect(gone.selection).toEqual([]);
  });

  it('adds a preset, duplicates with the next free names, and renumbers in reading order', () => {
    const booth = run(start(), { type: 'addPreset', preset: 'booth', name: 'T3' });
    const added = booth.layout.tables.at(-1)!;
    expect(added).toMatchObject({
      create: { name: 'T3', seats: 4, shape: 'long' },
      seatSides: { top: 2, right: 0, bottom: 2, left: 0 },
    });
    expect(booth.layout.schemaVersion).toBe(3);
    const copies = run(booth, {
      type: 'duplicate',
      count: 2,
      current,
      taken: new Set(['T4']),
    });
    const made = copies.layout.tables.slice(-2);
    expect(made.map((t) => t.create?.name)).toEqual(['T5', 'T6']);
    expect(made.every((t) => t.seatSides?.top === 2)).toBe(true);
    expect(overlappingTables(copies.layout).size).toBe(0);
    expect(copies.selection).toEqual(made.map((t) => t.key));

    const renumbered = run(start(), { type: 'renumber', prefix: 'A', start: 10, current });
    expect(renumbered.layout.tables[0]!.update?.to).toEqual({ name: 'A10' });
    expect(renumbered.layout.tables[1]!.create?.name).toBe('A11');
    expect(renumbered.past).toHaveLength(1);
  });

  it('caps copies at 20', () => {
    const state = run(
      start(),
      { type: 'select', key: 't-2' },
      { type: 'duplicate', count: 50, current, taken: new Set() },
    );
    expect(state.layout.tables).toHaveLength(22);
  });
});
