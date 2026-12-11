'use client';

import {
  type FloorPlanBox,
  type FloorPlanLayout,
  type FloorPlanPiece,
  type FloorPlanRoom,
  type FloorPlanTable,
  rotatedBounds,
  rotationOf,
  type TableColor,
  type TableShape,
} from '@durby/shared';
import {
  type CSSProperties,
  memo,
  type PointerEvent,
  type ReactNode,
  type Ref,
  useMemo,
} from 'react';
import { useT } from '../../../app/labels-provider';
import { CHAIR_DEPTH, CHAIR_WIDTH, chairsFor, type TableSeating } from '../../../lib/pos/chairs';
import { cn } from '../../../lib/utils';
import { tableColors } from '../../pos/table-icon';

/** Where a box is in its room, as CSS percentages: the plan scales with its container. */
export function boxStyle(box: FloorPlanBox, room: FloorPlanRoom): CSSProperties {
  return {
    position: 'absolute',
    left: `${(box.x / room.width) * 100}%`,
    top: `${(box.y / room.height) * 100}%`,
    width: `${(box.width / room.width) * 100}%`,
    height: `${(box.height / room.height) * 100}%`,
  };
}

const PIECE_LOOK: Record<FloorPlanPiece['kind'], string> = {
  wall: 'rounded-sm bg-foreground/60',
  door: 'rounded-sm border-2 border-dashed border-foreground/50 bg-background',
  bar: 'rounded-md border border-border bg-muted text-muted-foreground',
  decor: 'rounded-full border border-border bg-accent',
};

/** A wall, door, bar or decor piece, drawn to fill its box, at its angle; the bar's label stays upright. */
export function PieceShape({
  kind,
  className,
  piece,
}: {
  kind: FloorPlanPiece['kind'];
  className?: string;
  /** Its size and angle (Feature C); without it, upright. */
  piece?: { width: number; height: number; rotation?: number };
}) {
  const t = useT();
  const rotation = piece ? rotationOf(piece) : 0;
  return (
    <span aria-hidden data-rotation={rotation} className="relative block size-full">
      <span
        className={cn('absolute inset-0 overflow-hidden', PIECE_LOOK[kind], className)}
        style={rotation === 0 ? undefined : { transform: `rotate(${rotation}deg)` }}
      />
      {kind === 'bar' && (
        <span
          className="absolute flex items-center justify-center text-xs whitespace-nowrap text-muted-foreground"
          style={piece ? uprightLabel(piece.width, piece.height, rotation) : { inset: 0 }}
        >
          {t('pos.plan.pieces.bar')}
        </span>
      )}
    </span>
  );
}

/** What a drawn table needs to stand at an angle with its chairs (Feature C); without it, an upright table, no chairs. */
export interface TableLook {
  /** The table's own size in room units (unrotated): the chairs' scale and the upright label's room. */
  width: number;
  height: number;
  rotation?: number;
  seats: number;
  /** Hidden when the table is small on screen (compact detail). */
  chairs: boolean;
  /** Fixed seats per side and the sides that touch something (D1-0, `seatingOf`); absent: Auto, nothing blocked. */
  seating?: TableSeating;
  /** The chairs' colour (a semantic text colour class: they draw in currentColor). */
  chairTone?: string;
  /** How many chairs are taken (filled). */
  filled?: number;
  /** The box holding the table is turned already (the designer turns its whole item): only turn the label back. */
  turned?: boolean;
}

/**
 * A table seen from above, drawn to fill its box. With a `look` it stands at its angle with its chairs around it, and its
 * label stays upright, sized from the turned table's bounds so a narrow table turned 90° keeps its text inside.
 */
export function TableShapeBox({
  shape,
  color,
  className,
  labelClassName,
  look,
  fill,
  children,
}: {
  shape: TableShape;
  color: TableColor;
  /** The table itself: border and background. */
  className?: string;
  /** The upright label. */
  labelClassName?: string;
  look?: TableLook;
  /** Drawn on the table, turning with it (a pattern). */
  fill?: ReactNode;
  children: ReactNode;
}) {
  const { stroke, fill: background } = tableColors(color);
  const rotation = look ? rotationOf(look) : 0;
  const turn = rotation === 0 || look?.turned ? undefined : `rotate(${rotation}deg)`;
  const back = rotation !== 0 && look?.turned ? `rotate(${-rotation}deg)` : undefined;
  return (
    <span data-shape={shape} data-rotation={rotation} className="relative block size-full">
      {look?.chairs && (
        <ChairsLayer
          shape={shape}
          seats={look.seats}
          width={look.width}
          height={look.height}
          seating={look.seating}
          filled={look.filled ?? 0}
          className={look.chairTone}
          transform={turn}
        />
      )}
      <span
        data-testid="table-body"
        className={cn(
          'absolute inset-0 border-2',
          shape === 'round' ? 'rounded-[50%]' : 'rounded-lg',
          className,
        )}
        style={{ borderColor: stroke, backgroundColor: background, transform: turn }}
      >
        {fill}
      </span>
      <span
        data-testid="table-label"
        className={cn(
          // Long text spills over a small table rather than being cut.
          'absolute flex flex-col items-center justify-center text-center leading-tight whitespace-nowrap text-foreground',
          labelClassName,
        )}
        style={
          look
            ? { ...uprightLabel(look.width, look.height, rotation), transform: back }
            : { inset: 0 }
        }
      >
        {children}
      </span>
    </span>
  );
}

/** The label's box inside the table's own box, in percent: the box around the turned table, centred on it. */
export function uprightLabel(width: number, height: number, rotation: number): CSSProperties {
  const b = rotatedBounds({ x: 0, y: 0, width, height, rotation });
  return {
    left: `${(b.x / width) * 100}%`,
    top: `${(b.y / height) * 100}%`,
    width: `${(b.width / width) * 100}%`,
    height: `${(b.height / height) * 100}%`,
  };
}

/** The chairs of one table: one small SVG in the table's own units, drawn behind it, memoised on what places them. */
const ChairsLayer = memo(function ChairsLayer({
  shape,
  seats,
  width,
  height,
  seating,
  filled,
  className,
  transform,
}: {
  shape: TableShape;
  seats: number;
  width: number;
  height: number;
  seating?: TableSeating;
  filled: number;
  className?: string;
  transform?: string;
}) {
  const chairs = useMemo(
    () => chairsFor(shape, seats, width, height, seating),
    [shape, seats, width, height, seating],
  );
  return (
    <svg
      aria-hidden
      data-testid="table-chairs"
      data-count={chairs.length}
      viewBox={`0 0 ${width} ${height}`}
      className={cn(
        'pointer-events-none absolute inset-0 size-full overflow-visible text-border',
        className,
      )}
      style={{ transform }}
    >
      {chairs.map((chair, i) => (
        <rect
          key={i}
          data-filled={i < filled || undefined}
          x={-CHAIR_WIDTH / 2}
          y={-CHAIR_DEPTH / 2}
          width={CHAIR_WIDTH}
          height={CHAIR_DEPTH}
          rx={4}
          transform={`translate(${chair.x} ${chair.y}) rotate(${chair.facing})`}
          // Lighter than the table (D1-0): a thin outline, a muted seat; taken seats fill softly.
          fill={i < filled ? 'currentColor' : 'var(--muted)'}
          fillOpacity={i < filled ? 0.6 : 1}
          stroke="currentColor"
          strokeWidth={1}
        />
      ))}
    </svg>
  );
});

/**
 * A floor plan drawn to scale (ADR 0073), shared by the designer, Tables and Service. At least as wide as a finger needs
 * for the smallest table; a narrower screen scrolls it sideways.
 */
export function PlanCanvas({
  layout,
  label,
  canvasRef,
  onBackground,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  minWidth = 720,
  children,
  testId = 'plan-canvas',
}: {
  layout: FloorPlanLayout;
  label: string;
  canvasRef?: Ref<HTMLDivElement>;
  /** A press on the floor itself (not on an item). */
  onBackground?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerCancel?: (event: PointerEvent<HTMLDivElement>) => void;
  /** Pixels for a room's longer side; a narrower screen scrolls sideways. */
  minWidth?: number;
  children: ReactNode;
  testId?: string;
}) {
  const { width, height } = layout.room;
  return (
    <div className="overflow-x-auto rounded-2xl border border-border bg-card">
      <PlanSurface
        layout={layout}
        label={label}
        canvasRef={canvasRef}
        testId={testId}
        className="mx-auto w-full touch-pan-x touch-pan-y"
        style={{
          aspectRatio: `${width} / ${height}`,
          minWidth: minWidth * (width / Math.max(width, height)),
          // A deep room would be higher than any screen at full width.
          maxWidth: width >= height ? undefined : 1100 * (width / height),
        }}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) onBackground?.(event);
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        {children}
      </PlanSurface>
    </div>
  );
}

/** The room itself: its floor grid, sized by whoever holds it (the canvas above, or the zoomable plan on Service). */
export function PlanSurface({
  layout,
  label,
  canvasRef,
  testId,
  className,
  style,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  children,
}: {
  layout: FloorPlanLayout;
  label: string;
  canvasRef?: Ref<HTMLDivElement>;
  testId?: string;
  className?: string;
  style?: CSSProperties;
  onPointerDown?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerCancel?: (event: PointerEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  const { width, height } = layout.room;
  return (
    <div
      ref={canvasRef}
      role="group"
      aria-label={label}
      data-testid={testId}
      className={cn('relative', className)}
      style={{
        backgroundImage: 'radial-gradient(var(--border) 1px, transparent 1px)',
        backgroundSize: `${(50 / width) * 100}% ${(50 / height) * 100}%`,
        ...style,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      {children}
    </div>
  );
}

/** The walls, doors, bars and decor of a plan, to look at. */
export function PlanPieces({ layout }: { layout: FloorPlanLayout }) {
  return layout.pieces.map((piece) => (
    <span
      key={piece.key}
      style={boxStyle(piece, layout.room)}
      data-testid="plan-piece"
      data-kind={piece.kind}
    >
      <PieceShape kind={piece.kind} piece={piece} />
    </span>
  ));
}

/** A plan to look at: pieces, and whatever each table shows (nothing: not drawn). */
export function PlanView({
  layout,
  label,
  renderTable,
  testId,
}: {
  layout: FloorPlanLayout;
  label: string;
  renderTable: (table: FloorPlanTable) => ReactNode;
  testId?: string;
}) {
  return (
    <PlanCanvas layout={layout} label={label} testId={testId}>
      <PlanPieces layout={layout} />
      {layout.tables.map((table) => {
        const content = renderTable(table);
        return content === null ? null : (
          <div
            key={table.key}
            style={boxStyle(table, layout.room)}
            data-testid="plan-table"
            data-key={table.key}
          >
            {content}
          </div>
        );
      })}
    </PlanCanvas>
  );
}
