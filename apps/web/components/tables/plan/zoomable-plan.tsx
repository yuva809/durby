'use client';

import {
  type FloorPlanBox,
  type FloorPlanLayout,
  type FloorPlanTable,
  rotatedBounds,
} from '@durby/shared';
import { Maximize, Minus, Plus } from 'lucide-react';
import { type CSSProperties, type ReactNode, useMemo } from 'react';
import { useT } from '../../../app/labels-provider';
import {
  cropToTables,
  isFit,
  PLAN_TAP_MIN,
  pixelsPerUnit,
  type TableDetail,
  rotatedTapTargets,
  tableDetail,
} from '../../../lib/pos/pan-zoom';
import { PLAN_TARGET_ATTRIBUTE, usePanZoom } from '../../../lib/pos/use-pan-zoom';
import { cn } from '../../../lib/utils';
import { Button } from '../../ui/button';
import { boxStyle, PlanPieces, PlanSurface } from './plan-canvas';

/** What a table on the zoomable plan gets to draw itself with. */
export interface PlanTableView {
  /** Compact under 56 px on screen: name, state and ready badge only. */
  detail: TableDetail;
  /** Where the drawn table sits inside its (larger) tap target. */
  shape: CSSProperties;
}

/**
 * A published plan that pinches, drags and zooms (ADR 0073, amended 2026-12-08), on phones, tablets and desktops alike:
 * Service draws every plan through it. The room starts whole (fit). Each table is a tap target of at least 44 px, cut
 * back where it would reach a neighbour; what is drawn keeps its size. The plan is laid out at the zoomed size rather
 * than scaled with a transform, so text stays at its size and the level of detail follows what is on screen.
 *
 * `close` (Service on phones, amended 2026-12-16): only the part of the room with tables, zoomed in from the start, with
 * one button that switches between all tables and the close-up.
 */
export function ZoomablePlan({
  layout: published,
  label,
  testId,
  drawn,
  renderTable,
  close = false,
  fill = false,
}: {
  layout: FloorPlanLayout;
  label: string;
  testId?: string;
  /** Whether a table is drawn at all (one that left the area isn't): only drawn tables take room for tap targets. */
  drawn: (table: FloorPlanTable) => boolean;
  /** What each drawn table shows. */
  renderTable: (table: FloorPlanTable, view: PlanTableView) => ReactNode;
  close?: boolean;
  /** A close-up as high as what is left of the screen: nothing follows below it. */
  fill?: boolean;
}) {
  const t = useT();
  const layout = useMemo(
    () => (close ? cropToTables(published, published.tables.filter(drawn)) : published),
    [close, published, drawn],
  );
  const {
    setViewport,
    frame,
    view,
    max,
    animate,
    touchAction,
    handlers,
    zoomIn,
    zoomOut,
    fit,
    closeUp,
    show,
  } = usePanZoom(layout.room, layout.tables, { close, fill });
  const pixels = frame ? pixelsPerUnit(frame, view) : null;
  // Before the viewport is measured (and in tests without layout) the targets are the drawn tables.
  const minimum = pixels ? PLAN_TAP_MIN / pixels : 0;
  // Drawn tables only. `drawn` should be stable between renders (useCallback), or this runs on every render.
  const shown = useMemo(() => layout.tables.filter(drawn), [layout.tables, drawn]);
  // At an angle, a table is hit and revealed by the box around it as drawn (Feature C).
  const targets = useMemo(() => rotatedTapTargets(shown, minimum), [shown, minimum]);
  const room = layout.room;

  const layer: CSSProperties = frame
    ? {
        position: 'absolute',
        left: 0,
        top: 0,
        width: room.width * frame.unit * view.scale,
        height: room.height * frame.unit * view.scale,
        transform: `translate3d(${view.x}px, ${view.y}px, 0)`,
      }
    : { aspectRatio: `${room.width} / ${room.height}`, width: '100%' };

  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={setViewport}
        data-testid={testId ? `${testId}-viewport` : undefined}
        data-scale={view.scale.toFixed(2)}
        className="relative overflow-hidden rounded-2xl border border-border bg-card select-none"
        style={{ height: frame?.height, touchAction }}
        {...handlers}
        onFocusCapture={(event) => {
          const key = (event.target as Element)
            .closest(`[${PLAN_TARGET_ATTRIBUTE}]`)
            ?.getAttribute(PLAN_TARGET_ATTRIBUTE);
          const table = shown.find((x) => x.key === key);
          if (table) show(rotatedBounds(table));
        }}
      >
        <PlanSurface
          layout={layout}
          label={label}
          testId={testId}
          className={cn(animate && 'motion-safe:transition-all motion-safe:duration-150')}
          style={layer}
        >
          <PlanPieces layout={layout} />
          {shown.map((table) => {
            const target = targets.get(table.key) ?? table;
            return (
              <div
                key={table.key}
                style={boxStyle(target, room)}
                data-testid="plan-table"
                data-key={table.key}
                {...{ [PLAN_TARGET_ATTRIBUTE]: table.key }}
              >
                {renderTable(table, {
                  detail: pixels ? tableDetail(table, pixels) : 'full',
                  shape: within(table, target),
                })}
              </div>
            );
          })}
        </PlanSurface>
        {frame && close && (
          <div
            data-plan-control
            className="absolute right-2 bottom-2 rounded-lg border border-border bg-card/90 shadow-sm"
          >
            <Button
              variant="ghost"
              size="icon"
              aria-label={t(isFit(view) ? 'pos.plan.zoom.in' : 'pos.plan.zoom.all')}
              title={t(isFit(view) ? 'pos.plan.zoom.in' : 'pos.plan.zoom.all')}
              onClick={isFit(view) ? closeUp : fit}
            >
              {isFit(view) ? <Plus aria-hidden /> : <Maximize aria-hidden />}
            </Button>
          </div>
        )}
        {frame && !close && (
          <div
            data-plan-control
            className="absolute right-2 bottom-2 flex flex-col gap-1 rounded-lg border border-border bg-card/90 p-1 shadow-sm"
          >
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('pos.plan.zoom.in')}
              title={t('pos.plan.zoom.in')}
              disabled={view.scale >= max - 1e-6}
              onClick={zoomIn}
            >
              <Plus aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('pos.plan.zoom.out')}
              title={t('pos.plan.zoom.out')}
              disabled={isFit(view)}
              onClick={zoomOut}
            >
              <Minus aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('pos.plan.zoom.fit')}
              title={t('pos.plan.zoom.fit')}
              disabled={isFit(view)}
              onClick={fit}
            >
              <Maximize aria-hidden />
            </Button>
          </div>
        )}
      </div>
      {!close && (
        <p className="hidden text-xs text-muted-foreground pointer-coarse:block">
          {t('pos.plan.zoom.hint')}
        </p>
      )}
    </div>
  );
}

/** A drawn box inside its target, as CSS percentages of the target. */
function within(box: FloorPlanBox, target: FloorPlanBox): CSSProperties {
  return {
    position: 'absolute',
    left: `${((box.x - target.x) / target.width) * 100}%`,
    top: `${((box.y - target.y) / target.height) * 100}%`,
    width: `${(box.width / target.width) * 100}%`,
    height: `${(box.height / target.height) * 100}%`,
  };
}
