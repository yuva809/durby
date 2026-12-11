import type { FloorPlanLayout, FloorPlanTable } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import {
  commonPrefix,
  type CurrentTables,
  editTable,
  lookOf,
  nextName,
  readingOrder,
  setSeatSides,
  withVersion,
} from './plan-tables';

const ID = '0190a000-0000-7000-8000-000000000001';
const current: CurrentTables = new Map([
  [
    ID,
    {
      name: 'T1',
      seats: 4,
      shape: 'square',
      bookingMode: 'all',
      minParty: 1,
      maxParty: null,
    },
  ],
]);
const existing: FloorPlanTable = {
  key: 't-1',
  x: 100,
  y: 100,
  width: 80,
  height: 80,
  tableId: ID,
  create: null,
};
const fresh: FloorPlanTable = {
  key: 't-2',
  x: 300,
  y: 100,
  width: 80,
  height: 80,
  tableId: null,
  create: { name: 'T2', seats: 4, shape: 'square' },
};

describe('plan tables (D1)', () => {
  it('records changes to an existing table with where they started, and drops a field set back', () => {
    const renamed = editTable(existing, { name: 'Window', seats: 6 }, current);
    expect(renamed.update).toEqual({
      to: { name: 'Window', seats: 6 },
      from: { name: 'T1', seats: 4 },
    });
    expect(lookOf(renamed, current)).toMatchObject({ name: 'Window', seats: 6, shape: 'square' });
    // A second change keeps the first `from`.
    const again = editTable(renamed, { seats: 8 }, current);
    expect(again.update?.from).toEqual({ name: 'T1', seats: 4 });
    const back = editTable(again, { name: 'T1', seats: 4 }, current);
    expect(back.update).toBeUndefined();
  });

  it('sets a new table in create, leaving booking defaults out', () => {
    const edited = editTable(fresh, { minParty: 2, bookingMode: 'staff_only' }, current);
    expect(edited.create).toEqual({
      name: 'T2',
      seats: 4,
      shape: 'square',
      minParty: 2,
      bookingMode: 'staff_only',
    });
    expect(editTable(edited, { minParty: 1, bookingMode: 'all' }, current).create).toEqual(
      fresh.create,
    );
  });

  it('keeps the seats the sum of fixed sides, and drops sides for a round table', () => {
    const sides = { top: 3, right: 1, bottom: 3, left: 1 };
    const fixed = setSeatSides(existing, sides, current);
    expect(fixed.seatSides).toEqual(sides);
    expect(lookOf(fixed, current)?.seats).toBe(8);
    expect(setSeatSides(fixed, null, current).seatSides).toBeUndefined();
    expect(editTable(fixed, { shape: 'round' }, current).seatSides).toBeUndefined();
    // No sides with no seats.
    expect(setSeatSides(existing, { top: 0, right: 0, bottom: 0, left: 0 }, current)).toBe(
      existing,
    );
  });

  it('writes version 3 only when the layout sets tables up', () => {
    const layout: FloorPlanLayout = {
      room: { width: 1000, height: 600 },
      tables: [existing],
      pieces: [],
    };
    expect(withVersion(layout)).toBe(layout);
    const changed = withVersion({
      ...layout,
      tables: [editTable(existing, { seats: 6 }, current)],
    });
    expect(changed.schemaVersion).toBe(3);
  });

  it('names copies and renumbers in reading order', () => {
    expect(nextName('T5', new Set(['T6']))).toBe('T7');
    expect(nextName('Bar', new Set())).toBe('Bar 2');
    expect(commonPrefix(['T1', 'T12', 'T3'])).toBe('T');
    expect(commonPrefix(['Patio 1', 'Patio 2'])).toBe('Patio ');
    expect(commonPrefix(['A', 'B'])).toBe('T');
    const at = (key: string, x: number, y: number) => ({ key, x, y, width: 80, height: 80 });
    // b sits a little lower than a but in the same row; c is the next row.
    const order = readingOrder([at('c', 0, 300), at('b', 100, 20), at('a', 300, 0)]);
    expect(order.map((i) => i.key)).toEqual(['b', 'a', 'c']);
  });
});
