import {
  FLOOR_PLAN_MAX_PIECES,
  type FloorPlanTable,
  type SeatSides,
  TABLE_PRESETS,
  type TablePresetKey,
  FLOOR_PLAN_MAX_TABLES,
  FLOOR_PLAN_MIN_PIECE,
  FLOOR_PLAN_MIN_TABLE,
  type FloorPlanBox,
  type FloorPlanLayout,
  type FloorPlanPieceKind,
  type FloorPlanRoom,
  intoRoom,
  type NewFloorTable,
  overlap,
  rotationOf,
  snap,
  snapItem,
} from '@durby/shared';
import {
  type CurrentTables,
  editTable,
  lookOf,
  nextName,
  readingOrder,
  setSeatSides,
  type TableValues,
  withVersion,
} from './plan-tables';

/** The floor plan designer's state (ADR 0073): one pure reducer, so every step can be undone and tested. */

export interface EditorState {
  layout: FloorPlanLayout;
  past: readonly FloorPlanLayout[];
  future: readonly FloorPlanLayout[];
  /** The item the panel shows: the one selected last. */
  selected: string | null;
  /** Every selected item (D1: Shift-click and the box select more than one); `selected` is among them. */
  selection: readonly string[];
  /** The layout when a drag started: the whole drag is one step. */
  before: FloorPlanLayout | null;
}

export type EditorAction =
  | { type: 'load'; layout: FloorPlanLayout }
  /** `add`: Shift-click, adds or removes the item. */
  | { type: 'select'; key: string | null; add?: boolean }
  /** The box drawn on the floor; `add` keeps what was selected. */
  | { type: 'selectMany'; keys: readonly string[]; add?: boolean }
  | { type: 'dragStart'; key: string }
  /** Moves the selection by this much from where the drag started (one step at its end), on the grid. */
  | { type: 'moveGroup'; dx: number; dy: number }
  /** Moves the selection now, one step (arrow keys). */
  | { type: 'nudge'; dx: number; dy: number; exact?: boolean }
  | { type: 'dragEnd' }
  /** Gives up a drag: back to where it started. */
  | { type: 'dragCancel' }
  /** A new place or size, snapped and kept in the room. */
  | { type: 'place'; key: string; box: Partial<FloorPlanBox>; exact?: boolean }
  /** A new angle in degrees (any number: kept in 0–359, whole); moved back into the room if it pokes out. */
  | { type: 'rotate'; key: string; rotation: number }
  | { type: 'addPiece'; kind: FloorPlanPieceKind }
  | { type: 'addTable'; tableId: string; seats: number }
  | { type: 'rename'; key: string; create: Partial<NewFloorTable> }
  | { type: 'remove'; key: string }
  | { type: 'removeSelected' }
  /** D1: fields of these tables (`current`: existing tables' fields now). */
  | { type: 'edit'; keys: readonly string[]; fields: Partial<TableValues>; current: CurrentTables }
  /** D1: seats per side, or Auto (null); fixed sides set the seats to their sum. */
  | { type: 'seatSides'; keys: readonly string[]; sides: SeatSides | null; current: CurrentTables }
  /** D1: a new table from a preset, named `name`. */
  | { type: 'addPreset'; preset: TablePresetKey; name: string }
  /** D1: `count` copies of each selected table, as new tables; `taken`: names in use at the location. */
  | {
      type: 'duplicate';
      count: number;
      current: CurrentTables;
      taken: ReadonlySet<string>;
    }
  /** D1: the selected tables (or all) named prefix + number in reading order. */
  | { type: 'renumber'; prefix: string; start: number; current: CurrentTables }
  | { type: 'room'; room: FloorPlanRoom }
  /** A whole new layout as one step (the generator). */
  | { type: 'replace'; layout: FloorPlanLayout }
  | { type: 'undo' }
  | { type: 'redo' };

const HISTORY = 100;

export const EMPTY_LAYOUT: FloorPlanLayout = {
  room: { width: 1000, height: 600 },
  tables: [],
  pieces: [],
};

export const initialEditor = (layout: FloorPlanLayout = EMPTY_LAYOUT): EditorState => ({
  layout,
  past: [],
  future: [],
  selected: null,
  selection: [],
  before: null,
});

/** Copies per duplicate (docs/modules/pos.md → D1): a technical limit next to the plan's 100 tables. */
export const MAX_COPIES = 20;

const only = (key: string | null) => ({ selected: key, selection: key ? [key] : [] });

export const PIECE_SIZES: Record<FloorPlanPieceKind, { width: number; height: number }> = {
  wall: { width: 300, height: 20 },
  door: { width: 90, height: 20 },
  bar: { width: 300, height: 70 },
  decor: { width: 60, height: 60 },
};

type Item = FloorPlanBox & { key: string; rotation?: number };

function freeKey(layout: FloorPlanLayout, prefix: string): string {
  const used = new Set([...layout.tables, ...layout.pieces].map((i) => i.key));
  let n = 1;
  while (used.has(`${prefix}-${n}`)) n += 1;
  return `${prefix}-${n}`;
}

/** The first free place from the top left, else the corner. */
function freePlace(layout: FloorPlanLayout, { width, height }: { width: number; height: number }) {
  const { room } = layout;
  const others: FloorPlanBox[] = [...layout.tables, ...layout.pieces];
  for (let y = 30; y + height <= room.height; y += 30) {
    for (let x = 30; x + width <= room.width; x += 30) {
      if (!others.some((o) => overlap({ x, y, width, height }, o))) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

/** A free place next to `box` (right, below, left, above, further out), else the first free one. */
function placeNear(layout: FloorPlanLayout, box: FloorPlanBox & { rotation?: number }) {
  const { room } = layout;
  const others: FloorPlanBox[] = [...layout.tables, ...layout.pieces];
  const gap = 20;
  for (let ring = 1; ring <= 6; ring++) {
    for (const [sx, sy] of [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
      [1, 1],
    ] as const) {
      const at = intoRoom(
        {
          ...box,
          x: box.x + sx * ring * (box.width + gap),
          y: box.y + sy * ring * (box.height + gap),
        },
        room,
        FLOOR_PLAN_MIN_TABLE,
      );
      if (!others.some((o) => overlap(at, o))) return { x: at.x, y: at.y };
    }
  }
  return freePlace(layout, box);
}

function change(state: EditorState, layout: FloorPlanLayout): EditorState {
  if (layout === state.layout) return state;
  // While dragging only the picture changes; the step is recorded at the end.
  if (state.before) return { ...state, layout };
  return {
    ...state,
    layout,
    past: [...state.past.slice(-HISTORY + 1), state.layout],
    future: [],
  };
}

/** Changes the selected tables (and only tables). */
function mapSelected(
  state: EditorState,
  fn: (item: FloorPlanTable) => FloorPlanTable,
  keys: readonly string[] = state.selection,
): FloorPlanLayout {
  const chosen = new Set(keys);
  let changed = false;
  const tables = state.layout.tables.map((item) => {
    if (!chosen.has(item.key)) return item;
    const next = fn(item);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? withVersion({ ...state.layout, tables }) : state.layout;
}

/** Moves the selected items of `base` by (dx, dy), each kept in the room. */
function shifted(
  base: FloorPlanLayout,
  keys: readonly string[],
  dx: number,
  dy: number,
): FloorPlanLayout {
  if (dx === 0 && dy === 0) return base;
  const chosen = new Set(keys);
  const move = <T extends Item>(items: T[], min: number) =>
    items.map((item) =>
      chosen.has(item.key)
        ? intoRoom({ ...item, x: item.x + dx, y: item.y + dy }, base.room, min)
        : item,
    );
  return {
    ...base,
    tables: move(base.tables, FLOOR_PLAN_MIN_TABLE),
    pieces: move(base.pieces, FLOOR_PLAN_MIN_PIECE),
  };
}

const same = (a: Item, b: Item) =>
  a.x === b.x &&
  a.y === b.y &&
  a.width === b.width &&
  a.height === b.height &&
  rotationOf(a) === rotationOf(b);

/** Whole degrees 0–359. */
export const normalDegrees = (degrees: number): number => ((Math.round(degrees) % 360) + 360) % 360;

function updateItem(
  layout: FloorPlanLayout,
  key: string,
  update: <T extends Item>(item: T, min: number) => T,
): FloorPlanLayout {
  let changed = false;
  const each = <T extends Item>(items: T[], min: number): T[] =>
    items.map((item) => {
      if (item.key !== key) return item;
      const next = update(item, min);
      if (same(next, item)) return item;
      changed = true;
      return next;
    });
  const tables = each(layout.tables, FLOOR_PLAN_MIN_TABLE);
  const pieces = each(layout.pieces, FLOOR_PLAN_MIN_PIECE);
  return changed ? { ...layout, tables, pieces } : layout;
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  const { layout } = state;
  switch (action.type) {
    case 'load':
      return initialEditor(action.layout);
    case 'select': {
      if (!action.add || action.key === null) return { ...state, ...only(action.key) };
      const has = state.selection.includes(action.key);
      const selection = has
        ? state.selection.filter((k) => k !== action.key)
        : [...state.selection, action.key];
      return { ...state, selection, selected: has ? (selection.at(-1) ?? null) : action.key };
    }
    case 'selectMany': {
      const selection = action.add
        ? [...state.selection, ...action.keys.filter((k) => !state.selection.includes(k))]
        : [...action.keys];
      return { ...state, selection, selected: selection.at(-1) ?? null };
    }
    case 'dragStart': {
      // Grabbing one of several selected moves them all; grabbing another selects only it.
      const keep = state.selection.includes(action.key) ? state.selection : [action.key];
      return { ...state, selected: action.key, selection: keep, before: layout };
    }
    case 'moveGroup': {
      const base = state.before;
      const lead = base && [...base.tables, ...base.pieces].find((i) => i.key === state.selected);
      if (!base || !lead) return state;
      // The lead item lands on the grid; the others move by as much.
      const snapped = snapItem({
        ...lead,
        x: Math.round(lead.x + action.dx),
        y: Math.round(lead.y + action.dy),
      });
      return change(state, shifted(base, state.selection, snapped.x - lead.x, snapped.y - lead.y));
    }
    case 'nudge': {
      if (state.selection.length === 0) return state;
      const step = action.exact ? (v: number) => Math.round(v) : (v: number) => snap(v);
      return change(state, shifted(layout, state.selection, step(action.dx), step(action.dy)));
    }
    case 'dragEnd': {
      if (!state.before) return state;
      const { before } = state;
      const ended = { ...state, before: null };
      return before === layout ? ended : { ...change({ ...ended, layout: before }, layout) };
    }
    case 'dragCancel':
      return state.before ? { ...state, layout: state.before, before: null } : state;
    case 'place': {
      const step = action.exact ? (v: number) => Math.round(v) : (v: number) => snap(v);
      return change(
        state,
        updateItem(layout, action.key, (item, min) => {
          const next = { ...item };
          for (const side of ['width', 'height'] as const) {
            const value = action.box[side];
            if (value !== undefined && Number.isFinite(value)) next[side] = step(value);
          }
          const moved = { ...next };
          for (const side of ['x', 'y'] as const) {
            const value = action.box[side];
            if (value !== undefined && Number.isFinite(value)) moved[side] = Math.round(value);
          }
          // On the grid: the corner upright, the centre at an angle; only along the axes that were given.
          const snapped = action.exact ? moved : snapItem(moved);
          for (const side of ['x', 'y'] as const) {
            if (action.box[side] !== undefined && Number.isFinite(action.box[side])) {
              next[side] = snapped[side];
            }
          }
          return intoRoom(next, layout.room, min);
        }),
      );
    }
    case 'rotate': {
      const rotation = normalDegrees(action.rotation);
      const next = updateItem(layout, action.key, (item, min) =>
        intoRoom({ ...item, rotation: rotation === 0 ? undefined : rotation }, layout.room, min),
      );
      // A plan with an angle is layout version 2 at least (ADR 0073 amendment 2026-12-09); a version 3 plan stays 3.
      return next === layout
        ? state
        : change(state, { ...next, schemaVersion: layout.schemaVersion === 3 ? 3 : 2 });
    }
    case 'addPiece': {
      if (layout.pieces.length >= FLOOR_PLAN_MAX_PIECES) return state;
      const key = freeKey(layout, action.kind);
      const size = intoRoom(
        { x: 0, y: 0, ...PIECE_SIZES[action.kind] },
        layout.room,
        FLOOR_PLAN_MIN_PIECE,
      );
      const piece = { ...size, ...freePlace(layout, size), key, kind: action.kind };
      return {
        ...change(state, { ...layout, pieces: [...layout.pieces, piece] }),
        ...only(key),
      };
    }
    case 'addTable': {
      if (
        layout.tables.length >= FLOOR_PLAN_MAX_TABLES ||
        layout.tables.some((t) => t.tableId === action.tableId)
      ) {
        return state;
      }
      const key = freeKey(layout, 't');
      const edge = action.seats > 4 ? 110 : 80;
      const size = { width: edge, height: 80 };
      const table = {
        ...size,
        ...freePlace(layout, size),
        key,
        tableId: action.tableId,
        create: null,
      };
      return {
        ...change(state, { ...layout, tables: [...layout.tables, table] }),
        ...only(key),
      };
    }
    case 'rename':
      return change(state, {
        ...layout,
        tables: layout.tables.map((t) =>
          t.key === action.key && t.create
            ? { ...t, create: { ...t.create, ...action.create } }
            : t,
        ),
      });
    case 'remove': {
      const keep = (item: Item) => item.key !== action.key;
      return {
        ...change(state, {
          ...layout,
          tables: layout.tables.filter(keep),
          pieces: layout.pieces.filter(keep),
        }),
        selected: state.selected === action.key ? null : state.selected,
        selection: state.selection.filter((k) => k !== action.key),
      };
    }
    case 'removeSelected': {
      if (state.selection.length === 0) return state;
      const gone = new Set(state.selection);
      const keep = (item: Item) => !gone.has(item.key);
      return {
        ...change(state, {
          ...layout,
          tables: layout.tables.filter(keep),
          pieces: layout.pieces.filter(keep),
        }),
        ...only(null),
      };
    }
    case 'edit':
      return change(
        state,
        mapSelected(state, (item) => editTable(item, action.fields, action.current), action.keys),
      );
    case 'seatSides':
      return change(
        state,
        mapSelected(state, (item) => setSeatSides(item, action.sides, action.current), action.keys),
      );
    case 'addPreset': {
      if (layout.tables.length >= FLOOR_PLAN_MAX_TABLES) return state;
      const preset = TABLE_PRESETS[action.preset];
      const key = freeKey(layout, 't');
      const size = intoRoom(
        { x: 0, y: 0, width: preset.width, height: preset.height },
        layout.room,
        FLOOR_PLAN_MIN_TABLE,
      );
      const table: FloorPlanTable = {
        ...size,
        ...freePlace(layout, size),
        key,
        tableId: null,
        create: {
          name: action.name,
          seats: preset.seats,
          shape: preset.shape,
          ...(preset.bookingMode && { bookingMode: preset.bookingMode }),
        },
        ...(preset.seatSides && { seatSides: preset.seatSides }),
      };
      return {
        ...change(state, withVersion({ ...layout, tables: [...layout.tables, table] })),
        ...only(key),
      };
    }
    case 'duplicate': {
      const count = Math.min(Math.max(Math.trunc(action.count), 1), MAX_COPIES);
      const sources = layout.tables.filter((t) => state.selection.includes(t.key));
      if (sources.length === 0) return state;
      const taken = new Set(action.taken);
      for (const t of layout.tables) {
        const look = lookOf(t, action.current);
        if (look) taken.add(look.name);
      }
      let next = layout;
      const added: string[] = [];
      for (const source of sources) {
        const look = lookOf(source, action.current);
        if (!look) continue;
        let name = look.name;
        for (let i = 0; i < count; i++) {
          if (next.tables.length >= FLOOR_PLAN_MAX_TABLES) break;
          name = nextName(name, taken);
          taken.add(name);
          const key = freeKey(next, 't');
          const { bookingMode, minParty, maxParty, ...own } = look;
          const copy: FloorPlanTable = {
            key,
            ...placeNear(next, source),
            width: source.width,
            height: source.height,
            ...(source.rotation !== undefined && { rotation: source.rotation }),
            tableId: null,
            create: {
              ...own,
              name,
              ...(bookingMode !== 'all' && { bookingMode }),
              ...(minParty !== 1 && { minParty }),
              ...(maxParty !== null && { maxParty }),
            },
            ...(source.seatSides && { seatSides: source.seatSides }),
          };
          next = { ...next, tables: [...next.tables, copy] };
          added.push(key);
        }
      }
      if (added.length === 0) return state;
      return {
        ...change(state, withVersion(next)),
        selection: added,
        selected: added.at(-1) ?? null,
      };
    }
    case 'renumber': {
      const chosen = state.selection.length > 0 ? new Set(state.selection) : null;
      const tables = layout.tables.filter((t) => !chosen || chosen.has(t.key));
      const names = new Map(
        readingOrder(tables).map((t, i) => [t.key, `${action.prefix}${action.start + i}`] as const),
      );
      return change(
        state,
        mapSelected(
          state,
          (item) => editTable(item, { name: names.get(item.key)! }, action.current),
          [...names.keys()],
        ),
      );
    }
    case 'room': {
      const { room } = action;
      // `...layout`: a version 2 layout keeps its schemaVersion (ADR 0073 amendment 2026-12-09).
      return change(state, {
        ...layout,
        room,
        tables: layout.tables.map((t) => intoRoom(t, room, FLOOR_PLAN_MIN_TABLE)),
        pieces: layout.pieces.map((p) => intoRoom(p, room, FLOOR_PLAN_MIN_PIECE)),
      });
    }
    case 'replace':
      return { ...change({ ...state, before: null }, action.layout), ...only(null) };
    case 'undo': {
      const previous = state.past.at(-1);
      if (!previous || state.before) return state;
      return {
        ...state,
        layout: previous,
        past: state.past.slice(0, -1),
        future: [layout, ...state.future],
        ...only(null),
      };
    }
    case 'redo': {
      const [next, ...future] = state.future;
      if (!next || state.before) return state;
      return { ...state, layout: next, past: [...state.past, layout], future, ...only(null) };
    }
  }
}

/** A saved layout without tables that left the area or went out of service. */
export function withoutGone(
  layout: FloorPlanLayout,
  tableIds: ReadonlySet<string>,
): FloorPlanLayout {
  const tables = layout.tables.filter((t) => t.tableId === null || tableIds.has(t.tableId));
  return tables.length === layout.tables.length ? layout : { ...layout, tables };
}

/**
 * New tables that exist by now (an old draft, restored after it was published once) become those tables: same name, in
 * this area, not on the plan already.
 */
export function withExisting(
  layout: FloorPlanLayout,
  areaTables: readonly { id: string; name: string }[],
): FloorPlanLayout {
  const placed = new Set(layout.tables.map((t) => t.tableId));
  const free = new Map(
    areaTables.filter((t) => !placed.has(t.id)).map((t) => [t.name, t.id] as const),
  );
  if (!layout.tables.some((t) => t.create && free.has(t.create.name))) return layout;
  return {
    ...layout,
    tables: layout.tables.map((t) => {
      const tableId = t.create ? free.get(t.create.name) : undefined;
      return tableId === undefined ? t : { ...t, tableId, create: null };
    }),
  };
}

/** Equal content; the order of an object's fields doesn't count (the database doesn't keep it). */
export function sameLayout(a: FloorPlanLayout, b: FloorPlanLayout): boolean {
  return a === b || canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_, part: unknown) =>
    part !== null && typeof part === 'object' && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)))
      : part,
  );
}
