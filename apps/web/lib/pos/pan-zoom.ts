import {
  type FloorPlanBox,
  type FloorPlanLayout,
  type FloorPlanRoom,
  type FloorPlanRotatedBox,
  type FloorPlanTable,
  rotatedBounds,
} from '@durby/shared';

/**
 * Zoom and pan for a published floor plan on Service (ADR 0073, amended 2026-12-08). Pure: no DOM, no clock. The plan is
 * drawn at "fit" size (the whole room in the viewport) and a view scales and moves it from there. Pixels are CSS pixels
 * of the viewport; boxes are room units. Every number comes from the room and its tables, never from a restaurant.
 */

/** How the plan sits on screen at fit: the viewport's size and the pixels per room unit. */
export interface PlanFrame {
  width: number;
  height: number;
  unit: number;
  room: FloorPlanRoom;
}

/** Scale over fit (1 = the whole room) and where the room's top left corner is, in viewport pixels. */
export interface PlanView {
  scale: number;
  x: number;
  y: number;
}

export interface Point {
  x: number;
  y: number;
}

/** The viewport may be at most this share of the window's height, so the page can always scroll past it. */
export const PLAN_MAX_HEIGHT_SHARE = 0.7;
/** A very wide room still gets a viewport this high (or the cap above, if lower), to zoom into. */
export const PLAN_MIN_HEIGHT = 200;
/** At the strongest zoom the smallest table is about this many pixels across. */
export const PLAN_ZOOM_TARGET = 96;
export const PLAN_MIN_MAX_SCALE = 2;
export const PLAN_MAX_MAX_SCALE = 6;
/** A finger needs this much to hit a table (WCAG target size). */
export const PLAN_TAP_MIN = 44;
/** Below this a table shows only its name, state and ready badge. */
export const PLAN_DETAIL_MIN = 56;
/** A pointer that moved more than this was a drag, not a tap. */
export const PLAN_TAP_SLOP = 8;
/** Zoom in and out buttons multiply the scale by this. */
export const PLAN_ZOOM_STEP = 1.5;

/** Close up (phones): room units kept around the tables, for their badges. */
export const PLAN_CROP_MARGIN = 30;
/** Close up: what stays free under the plan for the phone's bottom bar, in pixels. */
export const PLAN_BOTTOM_SPACE = 96;
/** Close up: at least this share of the window's height, however far down the page the plan starts. */
export const PLAN_MIN_HEIGHT_SHARE = 0.4;

const EPSILON = 1e-6;

/** The frame for a viewport of `width` pixels in a window `windowHeight` high. Null while there's nothing to measure. */
export function planFrame(
  room: FloorPlanRoom,
  width: number,
  windowHeight: number,
): PlanFrame | null {
  if (!(width > 0) || !(windowHeight > 0)) return null;
  const maxHeight = windowHeight * PLAN_MAX_HEIGHT_SHARE;
  const unit = Math.min(width / room.width, maxHeight / room.height);
  const minHeight = Math.min(PLAN_MIN_HEIGHT, maxHeight);
  return { width, height: Math.max(room.height * unit, minHeight), unit, room };
}

/**
 * The part of a plan where its `drawn` tables stand (phones, ADR 0073 amended 2026-12-16): the empty floor around them
 * is left out, with the pieces that stand only there. Without tables the plan stays as it is.
 */
export function cropToTables(
  layout: FloorPlanLayout,
  drawn: readonly FloorPlanTable[],
): FloorPlanLayout {
  if (drawn.length === 0) return layout;
  const boxes = drawn.map(rotatedBounds);
  const left = Math.min(...boxes.map((b) => b.x)) - PLAN_CROP_MARGIN;
  const top = Math.min(...boxes.map((b) => b.y)) - PLAN_CROP_MARGIN;
  const width = Math.max(...boxes.map((b) => b.x + b.width)) + PLAN_CROP_MARGIN - left;
  const height = Math.max(...boxes.map((b) => b.y + b.height)) + PLAN_CROP_MARGIN - top;
  const moved = <T extends FloorPlanBox>(box: T): T => ({
    ...box,
    x: box.x - left,
    y: box.y - top,
  });
  const room = { x: 0, y: 0, width, height };
  return {
    ...layout,
    room: { width, height },
    tables: drawn.map(moved),
    pieces: layout.pieces.map(moved).filter((piece) => overlaps(rotatedBounds(piece), room)),
  };
}

/**
 * The frame of a close-up that starts `top` pixels down the page: what is left of the screen with `fill`, else only as
 * high as its tables need at the starting zoom (something follows below it). Few tables don't grow beyond the strongest zoom.
 */
export function closeFrame(
  room: FloorPlanRoom,
  tables: readonly FloorPlanBox[],
  width: number,
  windowHeight: number,
  top: number,
  fill = false,
): PlanFrame | null {
  if (!(width > 0) || !(windowHeight > 0)) return null;
  const maxHeight = Math.min(
    Math.max(windowHeight - top - PLAN_BOTTOM_SPACE, windowHeight * PLAN_MIN_HEIGHT_SHARE),
    windowHeight * PLAN_MAX_HEIGHT_SHARE,
  );
  const unit = Math.min(
    width / room.width,
    maxHeight / room.height,
    PLAN_ZOOM_TARGET / smallestSide(tables),
  );
  const frame = { width, height: maxHeight, unit, room };
  if (fill) return frame;
  const { scale } = closeView(frame, tables, maxScale(frame, tables));
  const needed = Math.max(room.height * unit * scale, PLAN_MIN_HEIGHT);
  return { ...frame, height: Math.min(needed, maxHeight) };
}

/** Where a close-up starts: the top left corner, with the smallest table just large enough for its details. */
export function closeView(
  frame: PlanFrame,
  tables: readonly FloorPlanBox[],
  max: number,
): PlanView {
  const wanted = (PLAN_DETAIL_MIN * (1 + EPSILON)) / (smallestSide(tables) * frame.unit);
  return clampView({ scale: wanted, x: 0, y: 0 }, frame, max);
}

/** Whether part of the room is above or below the viewport. */
export function overflowsDown(frame: PlanFrame, view: PlanView): boolean {
  return frame.room.height * frame.unit * view.scale > frame.height + EPSILON;
}

/** Infinity without tables. */
function smallestSide(tables: readonly FloorPlanBox[]): number {
  return Math.min(...tables.map((t) => Math.min(t.width, t.height)));
}

/** The whole room, centred. */
export function fitView(frame: PlanFrame): PlanView {
  return clampView({ scale: 1, x: 0, y: 0 }, frame, Infinity);
}

export function isFit(view: PlanView): boolean {
  return view.scale <= 1 + EPSILON;
}

/** The strongest zoom: the smallest table at about 96 px, between 2× and 6×. */
export function maxScale(frame: PlanFrame, tables: readonly FloorPlanBox[]): number {
  const smallest = smallestSide(tables);
  if (!Number.isFinite(smallest) || smallest <= 0 || !(frame.unit > 0)) return PLAN_MIN_MAX_SCALE;
  const wanted = PLAN_ZOOM_TARGET / (smallest * frame.unit);
  return Math.min(Math.max(wanted, PLAN_MIN_MAX_SCALE), PLAN_MAX_MAX_SCALE);
}

/** Within 1× and `max`; a room smaller than the viewport is centred, a larger one never leaves a gap at an edge. */
export function clampView(view: PlanView, frame: PlanFrame, max: number): PlanView {
  const scale = Math.min(Math.max(view.scale, 1), Math.max(max, 1));
  const axis = (position: number, room: number, viewport: number) => {
    const size = room * frame.unit * scale;
    if (size <= viewport + EPSILON) return (viewport - size) / 2;
    return Math.min(Math.max(position, viewport - size), 0);
  };
  return {
    scale,
    x: axis(view.x, frame.room.width, frame.width),
    y: axis(view.y, frame.room.height, frame.height),
  };
}

/** Zoom to `scale` keeping the room point under `focus` where it is. */
export function zoomAt(
  view: PlanView,
  frame: PlanFrame,
  focus: Point,
  scale: number,
  max: number,
): PlanView {
  const target = Math.min(Math.max(scale, 1), Math.max(max, 1));
  const ratio = target / view.scale;
  return clampView(
    {
      scale: target,
      x: focus.x - (focus.x - view.x) * ratio,
      y: focus.y - (focus.y - view.y) * ratio,
    },
    frame,
    max,
  );
}

export function panBy(view: PlanView, frame: PlanFrame, dx: number, dy: number, max: number) {
  return clampView({ ...view, x: view.x + dx, y: view.y + dy }, frame, max);
}

/** Two fingers that started at `from` with the view `start` and are now at `to`. */
export function pinch(
  start: PlanView,
  frame: PlanFrame,
  from: readonly [Point, Point],
  to: readonly [Point, Point],
  max: number,
): PlanView {
  const before = distance(from[0], from[1]);
  const after = distance(to[0], to[1]);
  const scale = before > 0 ? (start.scale * after) / before : start.scale;
  const a = middle(from[0], from[1]);
  const b = middle(to[0], to[1]);
  const target = Math.min(Math.max(scale, 1), Math.max(max, 1));
  // The room point under the first middle stays under the fingers' middle now.
  const ratio = target / start.scale;
  return clampView(
    { scale: target, x: b.x - (a.x - start.x) * ratio, y: b.y - (a.y - start.y) * ratio },
    frame,
    max,
  );
}

/**
 * The view after the viewport changed size (a phone turned, a window resized): at fit it stays at fit, otherwise the
 * room point in the middle of the old viewport is in the middle of the new one, at the same scale.
 */
export function refit(view: PlanView, before: PlanFrame, after: PlanFrame, max: number): PlanView {
  if (isFit(view)) return fitView(after);
  const centre = {
    x: (before.width / 2 - view.x) / (before.unit * view.scale),
    y: (before.height / 2 - view.y) / (before.unit * view.scale),
  };
  return clampView(
    {
      scale: view.scale,
      x: after.width / 2 - centre.x * after.unit * view.scale,
      y: after.height / 2 - centre.y * after.unit * view.scale,
    },
    after,
    max,
  );
}

/** The view that shows `box` whole: unchanged when it is, else the box in the middle. */
export function reveal(view: PlanView, frame: PlanFrame, box: FloorPlanBox, max: number): PlanView {
  const px = frame.unit * view.scale;
  const left = view.x + box.x * px;
  const top = view.y + box.y * px;
  const inside =
    left >= -EPSILON &&
    top >= -EPSILON &&
    left + box.width * px <= frame.width + EPSILON &&
    top + box.height * px <= frame.height + EPSILON;
  if (inside) return view;
  return clampView(
    {
      scale: view.scale,
      x: frame.width / 2 - (box.x + box.width / 2) * px,
      y: frame.height / 2 - (box.y + box.height / 2) * px,
    },
    frame,
    max,
  );
}

/** Pixels on screen per room unit. */
export function pixelsPerUnit(frame: PlanFrame, view: PlanView): number {
  return frame.unit * view.scale;
}

export type TableDetail = 'compact' | 'full';

/** A table under 56 px on screen shows its name, state and ready badge; a larger one also minutes, bill and booking. */
export function tableDetail(box: FloorPlanBox, pixels: number): TableDetail {
  return Math.min(box.width, box.height) * pixels < PLAN_DETAIL_MIN ? 'compact' : 'full';
}

/**
 * Where a finger hits each table, in room units: the drawn box grown to `min` (44 px in units) around its middle, then
 * cut back at the midline to every neighbour it would reach, so two targets never overlap. Never smaller than the drawn
 * box. Tables drawn on top of each other keep their drawn boxes against each other.
 */
export function tapTargets<T extends FloorPlanBox & { key: string }>(
  tables: readonly T[],
  min: number,
): Map<string, FloorPlanBox> {
  const grown = tables.map((t) => grow(t, min));
  const result = new Map<string, FloorPlanBox>();
  tables.forEach((drawn, i) => {
    let left = grown[i]!.x;
    let top = grown[i]!.y;
    let right = left + grown[i]!.width;
    let bottom = top + grown[i]!.height;
    tables.forEach((other, j) => {
      if (i === j || !overlaps(grown[i]!, grown[j]!)) return;
      const gapX = Math.max(other.x - (drawn.x + drawn.width), drawn.x - (other.x + other.width));
      const gapY = Math.max(other.y - (drawn.y + drawn.height), drawn.y - (other.y + other.height));
      if (gapX < 0 && gapY < 0) {
        // Drawn on top of each other: the drawn box only.
        left = Math.max(left, drawn.x);
        right = Math.min(right, drawn.x + drawn.width);
        top = Math.max(top, drawn.y);
        bottom = Math.min(bottom, drawn.y + drawn.height);
        return;
      }
      if (gapX >= gapY) {
        if (other.x >= drawn.x + drawn.width)
          right = Math.min(right, drawn.x + drawn.width + gapX / 2);
        else left = Math.max(left, drawn.x - gapX / 2);
      } else if (other.y >= drawn.y + drawn.height) {
        bottom = Math.min(bottom, drawn.y + drawn.height + gapY / 2);
      } else {
        top = Math.max(top, drawn.y - gapY / 2);
      }
    });
    // Never smaller than what is drawn.
    left = Math.min(left, drawn.x);
    top = Math.min(top, drawn.y);
    right = Math.max(right, drawn.x + drawn.width);
    bottom = Math.max(bottom, drawn.y + drawn.height);
    result.set(drawn.key, { x: left, y: top, width: right - left, height: bottom - top });
  });
  return result;
}

/**
 * Where a finger hits each table at its angle (Feature C): the targets of the boxes around the rotated tables, so a
 * turned table is hit wherever it is drawn and keeps its 44 px.
 */
export function rotatedTapTargets<T extends FloorPlanRotatedBox & { key: string }>(
  tables: readonly T[],
  min: number,
): Map<string, FloorPlanBox> {
  return tapTargets(
    tables.map((t) => ({ ...rotatedBounds(t), key: t.key })),
    min,
  );
}

function grow(box: FloorPlanBox, min: number): FloorPlanBox {
  const width = Math.max(box.width, min);
  const height = Math.max(box.height, min);
  return {
    x: box.x - (width - box.width) / 2,
    y: box.y - (height - box.height) / 2,
    width,
    height,
  };
}

function overlaps(a: FloorPlanBox, b: FloorPlanBox): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function middle(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
