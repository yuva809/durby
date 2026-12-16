'use client';

import {
  type DiningTable,
  FLOOR_PLAN_SNAP,
  type FloorPlanBox,
  overlappingTables,
  rotationOf,
} from '@durby/shared';
import { type Dispatch, type KeyboardEvent, type PointerEvent, useRef } from 'react';
import { useT } from '../../../app/labels-provider';
import { seatingOf } from '../../../lib/pos/chairs';
import type { EditorAction, EditorState } from '../../../lib/pos/plan-editor';
import { cn } from '../../../lib/utils';
import { boxStyle, PieceShape, PlanCanvas, TableShapeBox } from './plan-canvas';

type Placed = FloorPlanBox & { key: string; rotation?: number };

/** The rotate handle snaps to this; Shift turns freely. `[` and `]` turn by it. */
export const ROTATE_STEP = 15;

interface Gesture {
  key: string;
  mode: 'move' | 'resize' | 'rotate';
  pointer: number;
  /** Where the pointer went down, in CSS pixels, and the item's box then. */
  x: number;
  y: number;
  box: FloorPlanBox;
}

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * The canvas to edit on: drag, resize at the corner, turn at the handle above, arrow keys, `[` and `]`, Delete (ADR 0073,
 * amended 2026-12-09). Each item is drawn at its angle, its label upright, a table with its chairs.
 */
export function DesignerCanvas({
  state,
  dispatch,
  tables,
  crowded,
}: {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
  tables: ReadonlyMap<string, DiningTable>;
  /** Tables whose chairs touch another table or a wall: a soft hint. */
  crowded: ReadonlySet<string>;
}) {
  const t = useT();
  const canvas = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const { layout, selected } = state;
  const overlaps = overlappingTables(layout);

  function down(event: PointerEvent, item: Placed, mode: Gesture['mode']) {
    if (event.button !== 0 || gesture.current) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = {
      key: item.key,
      mode,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      box: { x: item.x, y: item.y, width: item.width, height: item.height },
    };
    dispatch({ type: 'dragStart', key: item.key });
  }

  function move(event: PointerEvent) {
    const g = gesture.current;
    const bounds = canvas.current?.getBoundingClientRect();
    if (g?.pointer !== event.pointerId || !bounds || bounds.width === 0) return;
    // The canvas keeps the room's proportions, so one factor does for both ways.
    const scale = layout.room.width / bounds.width;
    if (g.mode === 'rotate') {
      // The angle of the pointer around the item's centre; 0° straight up, where the handle sits.
      const cx = bounds.left + (g.box.x + g.box.width / 2) / scale;
      const cy = bounds.top + (g.box.y + g.box.height / 2) / scale;
      const degrees = (Math.atan2(event.clientX - cx, cy - event.clientY) * 180) / Math.PI;
      const rotation = event.shiftKey ? degrees : Math.round(degrees / ROTATE_STEP) * ROTATE_STEP;
      dispatch({ type: 'rotate', key: g.key, rotation });
      return;
    }
    const dx = (event.clientX - g.x) * scale;
    const dy = (event.clientY - g.y) * scale;
    dispatch({
      type: 'place',
      key: g.key,
      box:
        g.mode === 'move'
          ? { x: g.box.x + dx, y: g.box.y + dy }
          : { width: g.box.width + dx, height: g.box.height + dy },
    });
  }

  function end(event: PointerEvent, type: 'dragEnd' | 'dragCancel') {
    if (gesture.current?.pointer !== event.pointerId) return;
    gesture.current = null;
    dispatch({ type });
  }

  function keyDown(event: KeyboardEvent, item: Placed) {
    const arrow = ARROWS[event.key];
    if (event.key === '[' || event.key === ']') {
      event.preventDefault();
      const turn = event.key === ']' ? ROTATE_STEP : -ROTATE_STEP;
      dispatch({ type: 'rotate', key: item.key, rotation: rotationOf(item) + turn });
    } else if (arrow) {
      event.preventDefault();
      // Alt: single units, past the grid.
      const step = event.altKey ? 1 : FLOOR_PLAN_SNAP;
      dispatch({
        type: 'place',
        key: item.key,
        box: { x: item.x + arrow[0] * step, y: item.y + arrow[1] * step },
        exact: event.altKey,
      });
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      dispatch({ type: 'remove', key: item.key });
    } else if (event.key === 'Escape') {
      dispatch({ type: 'select', key: null });
    }
  }

  const common = (item: Placed, name: string) => ({
    key: item.key,
    type: 'button' as const,
    // The whole item turns, so it is grabbed where it is drawn.
    style: {
      ...boxStyle(item, layout.room),
      ...(rotationOf(item) === 0 ? {} : { transform: `rotate(${rotationOf(item)}deg)` }),
    },
    'data-rotation': rotationOf(item),
    'data-testid': 'plan-item',
    'data-key': item.key,
    'aria-label': name,
    'aria-pressed': selected === item.key,
    className: cn(
      'cursor-grab touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing',
      selected === item.key && 'z-10 ring-2 ring-primary ring-offset-2',
    ),
    onFocus: () => dispatch({ type: 'select', key: item.key }),
    onPointerDown: (event: PointerEvent) => down(event, item, 'move'),
    onPointerMove: move,
    onPointerUp: (event: PointerEvent) => end(event, 'dragEnd'),
    onPointerCancel: (event: PointerEvent) => end(event, 'dragCancel'),
    onKeyDown: (event: KeyboardEvent) => keyDown(event, item),
  });

  // Its events bubble through the item, which does the moving; the corner only says that this is a resize.
  const corner = (item: Placed, name: string) =>
    selected === item.key ? (
      <>
        <span
          title={t('pos.plan.resize', { name })}
          data-testid="plan-resize"
          className="absolute -right-2 -bottom-2 size-5 cursor-nwse-resize touch-none rounded-full border-2 border-primary bg-background"
          onPointerDown={(event) => down(event, item, 'resize')}
        />
        {/* A 44 px target above the item, turning with it; touch-none: a finger on it turns, never pans or scrolls. */}
        <span
          title={t('pos.plan.rotate', { name })}
          data-testid="plan-rotate"
          className="absolute -top-14 left-1/2 flex size-11 -translate-x-1/2 cursor-grab touch-none items-center justify-center"
          onPointerDown={(event) => down(event, item, 'rotate')}
        >
          <span
            aria-hidden
            className="absolute top-full left-1/2 h-3 w-0.5 -translate-x-1/2 bg-primary"
          />
          <span aria-hidden className="size-5 rounded-full border-2 border-primary bg-background" />
        </span>
      </>
    ) : null;

  return (
    <PlanCanvas
      layout={layout}
      label={t('pos.plan.canvas')}
      canvasRef={canvas}
      minWidth={560}
      onBackground={() => dispatch({ type: 'select', key: null })}
    >
      {layout.pieces.map((piece) => {
        const name = t(`pos.plan.pieces.${piece.kind}`);
        const { key, ...props } = common(piece, name);
        return (
          <button key={key} {...props} data-kind={piece.kind}>
            <PieceShape kind={piece.kind} piece={{ ...piece, rotation: 0 }} />
            {corner(piece, name)}
          </button>
        );
      })}
      {layout.tables.map((item) => {
        const table = item.tableId ? tables.get(item.tableId) : undefined;
        const look = table ?? item.create;
        if (!look) return null;
        const { key, ...props } = common(item, look.name);
        return (
          <button
            key={key}
            {...props}
            data-overlap={overlaps.has(item.key) || undefined}
            data-crowded={crowded.has(item.key) || undefined}
          >
            <TableShapeBox
              shape={look.shape}
              color={table?.color ?? 'neutral'}
              className={cn(
                item.create && 'border-dashed',
                overlaps.has(item.key) && 'outline-2 outline-destructive outline-dashed',
              )}
              look={{
                width: item.width,
                height: item.height,
                rotation: item.rotation,
                seats: look.seats,
                chairs: true,
                seating: seatingOf(layout).get(item.key),
                chairTone: crowded.has(item.key)
                  ? 'text-destructive/60'
                  : 'text-muted-foreground/50',
                turned: true,
              }}
            >
              <span className="text-sm font-semibold">{look.name}</span>
              <span className="text-xs text-muted-foreground">{look.seats}</span>
            </TableShapeBox>
            {corner(item, look.name)}
          </button>
        );
      })}
    </PlanCanvas>
  );
}
