import { type FloorPlanBox, rotatedBounds } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import {
  clampView,
  closeFrame,
  closeView,
  cropToTables,
  fitView,
  isFit,
  maxScale,
  overflowsDown,
  panBy,
  PLAN_BOTTOM_SPACE,
  PLAN_CROP_MARGIN,
  PLAN_DETAIL_MIN,
  PLAN_MAX_MAX_SCALE,
  PLAN_MIN_MAX_SCALE,
  type PlanFrame,
  type PlanView,
  pinch,
  pixelsPerUnit,
  planFrame,
  refit,
  reveal,
  rotatedTapTargets,
  tableDetail,
  tapTargets,
  zoomAt,
} from './pan-zoom';

const frame = (width: number, height: number, room = { width: 1000, height: 600 }): PlanFrame =>
  planFrame(room, width, height)!;
const close = (view: PlanView, expected: PlanView) => {
  expect(view.scale).toBeCloseTo(expected.scale, 6);
  expect(view.x).toBeCloseTo(expected.x, 6);
  expect(view.y).toBeCloseTo(expected.y, 6);
};
/** Where a room point is on screen. */
const onScreen = (f: PlanFrame, v: PlanView, x: number, y: number) => ({
  x: v.x + x * f.unit * v.scale,
  y: v.y + y * f.unit * v.scale,
});

describe('the frame', () => {
  it('fills the width of a wide room', () => {
    const f = frame(390, 800);
    expect(f.unit).toBeCloseTo(0.39);
    expect(f.width).toBe(390);
    expect(f.height).toBeCloseTo(234);
    close(fitView(f), { scale: 1, x: 0, y: 0 });
  });

  it('keeps a deep room within 70 % of the window and centres it', () => {
    const f = frame(390, 800, { width: 200, height: 1000 });
    expect(f.height).toBeCloseTo(560);
    expect(f.unit).toBeCloseTo(0.56);
    const fit = fitView(f);
    expect(fit.x).toBeCloseTo((390 - 200 * 0.56) / 2);
    expect(fit.y).toBeCloseTo(0);
  });

  it('gives a very wide room some height to zoom into, with the room centred', () => {
    const f = frame(390, 800, { width: 1000, height: 200 });
    expect(f.height).toBe(200);
    const fit = fitView(f);
    expect(fit.x).toBeCloseTo(0);
    expect(fit.y).toBeCloseTo((200 - 78) / 2);
  });

  it('is null with nothing to measure', () => {
    expect(planFrame({ width: 1000, height: 500 }, 0, 800)).toBeNull();
    expect(planFrame({ width: 1000, height: 500 }, 390, 0)).toBeNull();
    expect(planFrame({ width: 1000, height: 500 }, Number.NaN, 800)).toBeNull();
  });
});

describe('the strongest zoom', () => {
  const f = frame(390, 800);
  const table = (side: number): FloorPlanBox => ({ x: 0, y: 0, width: side, height: side * 2 });

  it('brings the smallest table to about 96 px', () => {
    // 60 units at 0.39 px: 23.4 px, 96 / 23.4 ≈ 4.1.
    expect(maxScale(f, [table(200), table(60)])).toBeCloseTo(96 / 23.4);
  });

  it('stays between 2× and 6× for tiny and huge tables', () => {
    expect(maxScale(f, [table(10)])).toBe(PLAN_MAX_MAX_SCALE);
    expect(maxScale(f, [table(900)])).toBe(PLAN_MIN_MAX_SCALE);
    expect(maxScale(f, [])).toBe(PLAN_MIN_MAX_SCALE);
  });

  it('works out for a hundred tables', () => {
    const many = Array.from({ length: 100 }, (_, i) => table(40 + (i % 7) * 10));
    expect(maxScale(f, many)).toBeCloseTo(Math.min(96 / (40 * 0.39), 6));
  });
});

describe('zoom and pan', () => {
  const f = frame(390, 800);
  const max = 4;

  it('never goes below fit or above the strongest zoom', () => {
    close(clampView({ scale: 0.5, x: 30, y: 30 }, f, max), fitView(f));
    expect(clampView({ scale: 9, x: 0, y: 0 }, f, max).scale).toBe(max);
  });

  it('keeps the room point under the finger while zooming', () => {
    const focus = { x: 120, y: 90 };
    const view = zoomAt(fitView(f), f, focus, 2, max);
    expect(view.scale).toBe(2);
    // The room point under the focus at fit.
    const point = { x: 120 / f.unit, y: 90 / f.unit };
    const after = onScreen(f, view, point.x, point.y);
    expect(after.x).toBeCloseTo(120);
    expect(after.y).toBeCloseTo(90);
  });

  it('never leaves a gap at an edge', () => {
    const zoomed = zoomAt(fitView(f), f, { x: 0, y: 0 }, 2, max);
    close(zoomed, { scale: 2, x: 0, y: 0 });
    // Dragging right past the left wall stops at it.
    close(panBy(zoomed, f, 500, 500, max), { scale: 2, x: 0, y: 0 });
    // And left past the right wall.
    const far = panBy(zoomed, f, -5000, -5000, max);
    expect(far.x).toBeCloseTo(f.width - 1000 * f.unit * 2);
    expect(far.y).toBeCloseTo(f.height - 600 * f.unit * 2);
  });

  it('cannot move the room at fit', () => {
    close(panBy(fitView(f), f, 80, -40, max), fitView(f));
  });

  it('pinches around the middle of the fingers', () => {
    const start = fitView(f);
    const view = pinch(
      start,
      f,
      [
        { x: 150, y: 100 },
        { x: 250, y: 100 },
      ],
      [
        { x: 100, y: 100 },
        { x: 300, y: 100 },
      ],
      max,
    );
    expect(view.scale).toBeCloseTo(2);
    const point = onScreen(f, view, 200 / f.unit, 100 / f.unit);
    expect(point.x).toBeCloseTo(200);
    expect(point.y).toBeCloseTo(100);
    expect(isFit(view)).toBe(false);
  });

  it('pinches no further than the strongest zoom and no smaller than fit', () => {
    const near = [
      { x: 190, y: 100 },
      { x: 200, y: 100 },
    ] as const;
    const far = [
      { x: 0, y: 100 },
      { x: 390, y: 100 },
    ] as const;
    expect(pinch(fitView(f), f, near, far, max).scale).toBe(max);
    expect(isFit(pinch({ scale: 2, x: 0, y: 0 }, f, far, near, max))).toBe(true);
  });

  it('shows a table that is out of sight, and leaves the view alone when it is in sight', () => {
    const zoomed = { scale: 4, x: 0, y: 0 };
    const near: FloorPlanBox = { x: 10, y: 10, width: 50, height: 50 };
    expect(reveal(zoomed, f, near, max)).toBe(zoomed);
    const far: FloorPlanBox = { x: 800, y: 300, width: 80, height: 80 };
    const view = reveal(zoomed, f, far, max);
    const middle = onScreen(f, view, 840, 340);
    expect(middle.x).toBeCloseTo(195);
    expect(middle.y).toBeCloseTo(f.height / 2);
  });
});

describe('a turned phone or a resized window', () => {
  const portrait = frame(390, 800);
  const landscape = frame(800, 390);
  const max = 4;

  it('stays at fit when nobody zoomed', () => {
    close(refit(fitView(portrait), portrait, landscape, max), fitView(landscape));
    expect(landscape.width).toBe(800);
    // 70 % of 390 limits the height: the room is centred sideways.
    expect(landscape.height).toBeCloseTo(273);
  });

  it('keeps the middle point when zoomed', () => {
    const view = zoomAt(fitView(portrait), portrait, { x: 300, y: 150 }, 3, max);
    const centre = {
      x: (portrait.width / 2 - view.x) / pixelsPerUnit(portrait, view),
      y: (portrait.height / 2 - view.y) / pixelsPerUnit(portrait, view),
    };
    const after = refit(view, portrait, landscape, max);
    expect(after.scale).toBe(3);
    const point = onScreen(landscape, after, centre.x, centre.y);
    expect(point.x).toBeCloseTo(landscape.width / 2);
    expect(point.y).toBeCloseTo(landscape.height / 2);
  });
});

describe('level of detail', () => {
  const box = (width: number, height: number) => ({ x: 0, y: 0, width, height });

  it('is compact under 56 px on screen and full from 56 px', () => {
    expect(PLAN_DETAIL_MIN).toBe(56);
    expect(tableDetail(box(100, 100), 0.55)).toBe('compact');
    expect(tableDetail(box(100, 100), 0.56)).toBe('full');
    expect(tableDetail(box(100, 100), 0.5599)).toBe('compact');
  });

  it('goes by the shorter side', () => {
    expect(tableDetail(box(300, 50), 1)).toBe('compact');
    expect(tableDetail(box(50, 300), 1.2)).toBe('full');
  });

  it('turns full as the plan zooms in', () => {
    const f = frame(390, 800);
    const table = box(80, 80);
    expect(tableDetail(table, pixelsPerUnit(f, fitView(f)))).toBe('compact');
    expect(tableDetail(table, pixelsPerUnit(f, { scale: 2, x: 0, y: 0 }))).toBe('full');
  });
});

describe('tap targets', () => {
  const t = (key: string, x: number, y: number, width = 20, height = 20) => ({
    key,
    x,
    y,
    width,
    height,
  });

  it('grows a lone small table to the minimum around its middle', () => {
    expect(tapTargets([t('a', 100, 100)], 44).get('a')).toEqual({
      x: 88,
      y: 88,
      width: 44,
      height: 44,
    });
  });

  it('leaves a table that is large enough as drawn', () => {
    expect(tapTargets([t('a', 100, 100, 60, 50)], 44).get('a')).toEqual({
      x: 100,
      y: 100,
      width: 60,
      height: 50,
    });
  });

  it('cuts two neighbours at the midline between them', () => {
    // 10 units apart: each may take 5.
    const targets = tapTargets([t('a', 100, 100), t('b', 130, 100)], 44);
    expect(targets.get('a')).toEqual({ x: 88, y: 88, width: 37, height: 44 });
    expect(targets.get('b')).toEqual({ x: 125, y: 88, width: 37, height: 44 });
  });

  it('cuts diagonal neighbours along their wider gap', () => {
    const targets = tapTargets([t('a', 100, 100), t('b', 125, 130)], 44);
    const a = targets.get('a')!;
    const b = targets.get('b')!;
    // The vertical gap (10) is wider than the horizontal one (5).
    expect(a.y + a.height).toBe(125);
    expect(b.y).toBe(125);
  });

  it('never lets targets overlap, in a crowded room', () => {
    const tables = Array.from({ length: 30 }, (_, i) =>
      t(`t${i}`, (i % 6) * 26 + (i % 2) * 3, Math.floor(i / 6) * 27, 20, 18),
    );
    const targets = [...tapTargets(tables, 44).values()];
    targets.forEach((a, i) =>
      targets.slice(i + 1).forEach((b) => {
        const apart =
          a.x + a.width <= b.x + 1e-9 ||
          b.x + b.width <= a.x + 1e-9 ||
          a.y + a.height <= b.y + 1e-9 ||
          b.y + b.height <= a.y + 1e-9;
        expect(apart).toBe(true);
      }),
    );
    // And every target still holds its drawn table.
    tables.forEach((table) => {
      const target = tapTargets(tables, 44).get(table.key)!;
      expect(target.x).toBeLessThanOrEqual(table.x);
      expect(target.x + target.width).toBeGreaterThanOrEqual(table.x + table.width);
    });
  });

  it('keeps tables drawn on top of each other at their drawn size', () => {
    const targets = tapTargets([t('a', 100, 100), t('b', 110, 110)], 44);
    expect(targets.get('a')).toEqual({ x: 100, y: 100, width: 20, height: 20 });
    expect(targets.get('b')).toEqual({ x: 110, y: 110, width: 20, height: 20 });
  });
});

describe('at an angle (Feature C)', () => {
  const t = (key: string, x: number, y: number, width: number, height: number, rotation = 0) => ({
    key,
    x,
    y,
    width,
    height,
    rotation,
  });
  const inside = (box: FloorPlanBox, outer: FloorPlanBox) =>
    box.x >= outer.x - 1e-9 &&
    box.y >= outer.y - 1e-9 &&
    box.x + box.width <= outer.x + outer.width + 1e-9 &&
    box.y + box.height <= outer.y + outer.height + 1e-9;

  it('is the same as upright at 0°', () => {
    const tables = [t('a', 100, 100, 20, 20), t('b', 125, 100, 20, 20)];
    expect(rotatedTapTargets(tables, 44)).toEqual(tapTargets(tables, 44));
  });

  it('covers the whole turned table and keeps 44 px', () => {
    const long = t('a', 100, 100, 100, 20, 45);
    const target = rotatedTapTargets([long], 44).get('a')!;
    expect(inside(rotatedBounds(long), target)).toBe(true);
    expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(44);
    // A small table at 30° still gets 44 × 44.
    const small = rotatedTapTargets([t('s', 300, 300, 20, 20, 30)], 44).get('s')!;
    expect([small.width, small.height]).toEqual([44, 44]);
  });

  it('never lets two neighbours at an angle share a target', () => {
    const targets = rotatedTapTargets(
      [t('a', 100, 100, 20, 20, 45), t('b', 135, 100, 20, 20, 45)],
      44,
    );
    const a = targets.get('a')!;
    const b = targets.get('b')!;
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1e-9);
  });

  it('keyboard focus brings a turned table whole into view: its corners, not just its box', () => {
    const f = frame(400, 300);
    const zoomed: PlanView = { scale: 3, x: -80, y: 0 };
    // Upright the narrow table is on screen; turned 45° its corner pokes out at the left, so the view moves left.
    const table = t('a', 90, 50, 20, 60, 45);
    expect(reveal(zoomed, f, table, 6)).toBe(zoomed);
    expect(reveal(zoomed, f, rotatedBounds(table), 6).x).toBeGreaterThan(zoomed.x);
  });
});

describe('close up on the tables (phones)', () => {
  const at = (key: string, x: number, y: number, extra: object = {}) => ({
    key,
    x,
    y,
    width: 80,
    height: 80,
    tableId: null,
    create: null,
    ...extra,
  });
  const piece = (key: string, x: number, y: number) => ({
    key,
    kind: 'bar' as const,
    x,
    y,
    width: 50,
    height: 50,
  });
  const layout = {
    room: { width: 1000, height: 1000 },
    tables: [at('a', 400, 300), at('b', 700, 500), at('gone', 0, 900)],
    pieces: [piece('near', 500, 400), piece('far', 0, 0)],
  };
  const drawn = layout.tables.slice(0, 2);

  it('crops the room to the drawn tables with a margin, and leaves out pieces beyond it', () => {
    const close = cropToTables(layout, drawn);
    const m = PLAN_CROP_MARGIN;
    expect(close.room).toEqual({ width: 380 + 2 * m, height: 280 + 2 * m });
    expect(close.tables.map((t) => [t.key, t.x, t.y])).toEqual([
      ['a', m, m],
      ['b', 300 + m, 200 + m],
    ]);
    expect(close.pieces.map((p) => [p.key, p.x, p.y])).toEqual([['near', 100 + m, 100 + m]]);
  });

  it('crops to a turned table as it is drawn, and keeps a room without tables', () => {
    const turned = [at('a', 400, 300, { width: 200, rotation: 90 })];
    expect(cropToTables({ ...layout, tables: turned }, turned).room).toEqual({
      width: expect.closeTo(80 + 2 * PLAN_CROP_MARGIN) as number,
      height: expect.closeTo(200 + 2 * PLAN_CROP_MARGIN) as number,
    });
    expect(cropToTables(layout, [])).toBe(layout);
  });

  it('starts in the top left corner with the smallest table large enough for its details', () => {
    const room = { width: 1000, height: 400 };
    const tables = [at('a', 30, 30), at('b', 890, 290, { width: 60, height: 60 })];
    const f = closeFrame(room, tables, 360, 800, 250)!;
    const v = closeView(f, tables, maxScale(f, tables));
    expect(60 * pixelsPerUnit(f, v)).toBeCloseTo(PLAN_DETAIL_MIN, 3);
    expect(tableDetail(tables[1]!, pixelsPerUnit(f, v))).toBe('full');
    expect([v.x, v.y]).toEqual([0, 0]);
    // All of its height is in view: the page scrolls up and down, the plan only sideways.
    expect(f.height).toBeCloseTo(400 * pixelsPerUnit(f, v), 3);
    expect(overflowsDown(f, v)).toBe(false);
    expect(room.width * pixelsPerUnit(f, v)).toBeGreaterThan(f.width);
  });

  it('takes the height left on the screen at most, between 40 and 70 % of the window', () => {
    const room = { width: 1000, height: 3000 };
    const tables = [at('a', 30, 30)];
    const height = (top: number) => closeFrame(room, tables, 360, 800, top)!.height;
    expect(height(300)).toBe(800 - 300 - PLAN_BOTTOM_SPACE);
    expect(height(0)).toBeCloseTo(560);
    expect(height(700)).toBeCloseTo(320);
    const f = closeFrame(room, tables, 360, 800, 300)!;
    expect(overflowsDown(f, closeView(f, tables, maxScale(f, tables)))).toBe(true);
    expect(closeFrame(room, tables, 0, 800, 0)).toBeNull();
  });

  it('takes all that is left of the screen when nothing follows, with the tables in the middle', () => {
    const room = { width: 1000, height: 400 };
    const tables = [at('a', 30, 30, { width: 200, height: 200 })];
    const f = closeFrame(room, tables, 360, 800, 300, true)!;
    expect(f.height).toBe(800 - 300 - PLAN_BOTTOM_SPACE);
    expect(closeFrame(room, tables, 360, 800, 300)!.height).toBe(200);
    const v = closeView(f, tables, maxScale(f, tables));
    expect(v.y).toBeCloseTo((f.height - 400 * pixelsPerUnit(f, v)) / 2);
    expect(overflowsDown(f, v)).toBe(false);
  });

  it('never blows a few tables up beyond the strongest zoom', () => {
    const room = { width: 140, height: 140 };
    const tables = [at('a', 30, 30)];
    const f = closeFrame(room, tables, 360, 800, 250)!;
    expect(80 * f.unit).toBeCloseTo(96);
    const v = closeView(f, tables, maxScale(f, tables));
    expect(isFit(v)).toBe(true);
    expect(v.x).toBeCloseTo((360 - 140 * f.unit) / 2);
  });
});
