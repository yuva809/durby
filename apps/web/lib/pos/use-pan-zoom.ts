'use client';

import type { FloorPlanBox, FloorPlanRoom } from '@durby/shared';
import {
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  closeFrame,
  closeView,
  fitView,
  isFit,
  maxScale,
  overflowsDown,
  panBy,
  pinch,
  PLAN_TAP_SLOP,
  PLAN_ZOOM_STEP,
  type PlanFrame,
  type PlanView,
  planFrame,
  type Point,
  refit,
  reveal,
  zoomAt,
} from './pan-zoom';

/** Two taps on the floor within this time and distance zoom in. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_DISTANCE = 24;
/** Ctrl + wheel (and a trackpad pinch, which browsers send as one): how fast it zooms. */
const WHEEL_SPEED = 0.01;

/** What a tap on a table hits: the plan marks it so a double tap there never zooms. */
export const PLAN_TARGET_ATTRIBUTE = 'data-plan-target';

interface State {
  frame: PlanFrame | null;
  view: PlanView;
  /** A button or double tap: eased, unless the person asked for less motion. Fingers move it directly. */
  animate: boolean;
  /** Nobody moved the plan yet: a viewport that changes size starts over. */
  untouched: boolean;
}

interface Gesture {
  /** The view when the current one- or two-finger gesture began, and where the fingers were. */
  view: PlanView;
  anchor: Point;
  pair: readonly [Point, Point] | null;
}

/**
 * Pinch, drag, double tap, Ctrl + wheel and buttons for a published plan (ADR 0073, amended 2026-12-08).
 *
 * Page scroll comes first: at fit the viewport allows the browser's vertical pan (`touch-action: pan-y`), so one finger
 * scrolls the page; two fingers are taken (`preventDefault` on `touchstart`/`touchmove` with two touches, Safari's
 * `gesturestart`) and pinch the plan. Zoomed in, the viewport takes one finger too (`touch-action: none`) and it pans the
 * plan; the viewport is at most 70 % of the window, so the page above and below still scrolls. A pointer that moved more
 * than 8 px is a drag: the click after it doesn't open a table. Pointers are captured only once a drag starts, so a tap
 * stays a plain click on the table's link, without waiting for a second tap.
 *
 * `close` (phones, amended 2026-12-16): starts zoomed in so the smallest table shows its details, in what is left of the
 * screen. While the plan's height is all in view one finger still scrolls the page up and down, and moves the plan
 * sideways.
 */
export function usePanZoom(
  room: FloorPlanRoom,
  tables: readonly FloorPlanBox[],
  { close = false, fill = false }: { close?: boolean; fill?: boolean } = {},
) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [state, setState] = useState<State>({
    frame: null,
    view: fitView0,
    animate: false,
    untouched: true,
  });
  const { frame, view } = state;
  const max = useMemo(() => (frame ? maxScale(frame, tables) : 1), [frame, tables]);
  const pageScrolls = isFit(view) || (close && frame !== null && !overflowsDown(frame, view));

  // The listeners below outlive renders: they read the newest values here.
  const latest = useRef({ frame, view, max, pageScrolls });
  useLayoutEffect(() => {
    latest.current = { frame, view, max, pageScrolls };
  }, [frame, view, max, pageScrolls]);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const moved = useRef(false);
  const lastTap = useRef<{ time: number; point: Point } | null>(null);
  /** Whether the last input was a pointer: a table focused by a tap must not move under the finger. */
  const byPointer = useRef(false);

  const set = useCallback((next: (s: State) => PlanView, animate: boolean) => {
    setState((s) => (s.frame ? { ...s, view: next(s), animate, untouched: false } : s));
  }, []);

  // Measure the viewport and follow its size: a phone that turns or a window that is resized. At fit it stays at fit,
  // zoomed in it keeps the middle point (refit).
  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      const next = close
        ? closeFrame(room, tables, box.width, window.innerHeight, box.top + window.scrollY, fill)
        : planFrame(room, box.width, window.innerHeight);
      setState((s) => {
        if (!next) return s.frame ? { ...s, frame: null } : s;
        if (s.frame && sameFrame(s.frame, next)) return s;
        const nextMax = maxScale(next, tables);
        const start = close ? closeView(next, tables, nextMax) : fitView(next);
        return {
          ...s,
          frame: next,
          view: s.frame && !s.untouched ? refit(s.view, s.frame, next, nextMax) : start,
          animate: false,
        };
      });
    };
    measure();
    window.addEventListener('resize', measure);
    const Observer = globalThis.ResizeObserver;
    const observer = Observer ? new Observer(measure) : null;
    observer?.observe(element);
    // What stands above a close-up (a print warning) moves it down or up: the elements around it change size then.
    if (close)
      for (let around = element.parentElement; around; around = around.parentElement)
        observer?.observe(around);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [element, room, tables, close, fill]);

  // Listeners that must be able to cancel the browser's own handling, which React's props can't.
  useEffect(() => {
    if (!element) return;
    const touchStart = (event: TouchEvent) => {
      if (event.touches.length >= 2 && event.cancelable) event.preventDefault();
    };
    const touchMove = (event: TouchEvent) => {
      const taken = !latest.current.pageScrolls;
      if ((event.touches.length >= 2 || taken) && event.cancelable) event.preventDefault();
    };
    // Safari's own pinch would zoom the whole page.
    const gestureStart = (event: Event) => event.preventDefault();
    const wheel = (event: WheelEvent) => {
      // A plain wheel scrolls the page; Ctrl + wheel (and a trackpad pinch) zooms the plan.
      if (!event.ctrlKey) return;
      event.preventDefault();
      const { frame: f, view: v, max: m } = latest.current;
      if (!f) return;
      const point = relative(element, event.clientX, event.clientY);
      set(() => zoomAt(v, f, point, v.scale * Math.exp(-event.deltaY * WHEEL_SPEED), m), false);
    };
    // A finger lifted outside the viewport (before a drag captured it) never reaches the viewport's own handlers: forget
    // it here, or the next single touch would count as the second finger of a pinch.
    const released = (event: globalThis.PointerEvent) => {
      if (!pointers.current.delete(event.pointerId)) return;
      const points = [...pointers.current.values()];
      gesture.current =
        points.length === 0 ? null : { view: latest.current.view, anchor: points[0]!, pair: null };
    };
    window.addEventListener('pointerup', released);
    window.addEventListener('pointercancel', released);
    element.addEventListener('touchstart', touchStart, { passive: false });
    element.addEventListener('touchmove', touchMove, { passive: false });
    element.addEventListener('gesturestart', gestureStart);
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      window.removeEventListener('pointerup', released);
      window.removeEventListener('pointercancel', released);
      element.removeEventListener('touchstart', touchStart);
      element.removeEventListener('touchmove', touchMove);
      element.removeEventListener('gesturestart', gestureStart);
      element.removeEventListener('wheel', wheel);
    };
  }, [element, set]);

  /** Start over from the fingers that are still down, so lifting one finger of a pinch doesn't jump. */
  const restart = () => {
    const points = [...pointers.current.values()];
    gesture.current =
      points.length === 0
        ? null
        : {
            view: latest.current.view,
            anchor: points[0]!,
            pair: points.length >= 2 ? [points[0]!, points[1]!] : null,
          };
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    byPointer.current = true;
    // A new touch with no finger down starts fresh: the drag or pinch before it is over.
    if (pointers.current.size === 0) moved.current = false;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (isControl(event.target)) return;
    const point = relative(event.currentTarget, event.clientX, event.clientY);
    pointers.current.set(event.pointerId, point);
    if (pointers.current.size >= 2) {
      // A pinch is never a tap, and it follows the fingers even past the viewport's edge.
      moved.current = true;
      for (const id of pointers.current.keys()) capture(event.currentTarget, id);
    }
    restart();
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const pointer = pointers.current.get(event.pointerId);
    const g = gesture.current;
    const { frame: f, max: m } = latest.current;
    if (!pointer || !g || !f) return;
    const point = relative(event.currentTarget, event.clientX, event.clientY);
    pointers.current.set(event.pointerId, point);
    const points = [...pointers.current.values()];
    if (g.pair && points.length >= 2) {
      set(() => pinch(g.view, f, g.pair!, [points[0]!, points[1]!], m), false);
      return;
    }
    if (!moved.current && distance(point, g.anchor) > PLAN_TAP_SLOP) {
      moved.current = true;
      capture(event.currentTarget, event.pointerId);
    }
    if (moved.current) {
      set(() => panBy(g.view, f, point.x - g.anchor.x, point.y - g.anchor.y, m), false);
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    const tap = !moved.current && pointers.current.size === 1;
    pointers.current.delete(event.pointerId);
    restart();
    if (!tap || isTableTarget(event.target)) {
      lastTap.current = null;
      return;
    }
    // A tap on the floor: the second one in a row zooms in there, or back to fit at the strongest zoom.
    const point = relative(event.currentTarget, event.clientX, event.clientY);
    const before = lastTap.current;
    if (
      before &&
      event.timeStamp - before.time <= DOUBLE_TAP_MS &&
      distance(point, before.point) <= DOUBLE_TAP_DISTANCE
    ) {
      lastTap.current = null;
      set(({ frame: f, view: v }) => {
        const { max: m } = latest.current;
        if (v.scale >= m - 1e-6) return fitView(f!);
        return zoomAt(v, f!, point, v.scale * 2, m);
      }, true);
    } else {
      lastTap.current = { time: event.timeStamp, point };
    }
  };

  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    // The browser took the finger to scroll the page, or the system took it.
    pointers.current.delete(event.pointerId);
    restart();
  };

  /** A drag or pinch ends without opening the table under it. Keyboard clicks (detail 0) always go through. */
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    // The zoom buttons are never part of a drag: their clicks always go through.
    if (moved.current && event.detail > 0 && !isControl(event.target)) {
      event.preventDefault();
      event.stopPropagation();
    }
    moved.current = false;
  };

  const onKeyDownCapture = () => {
    byPointer.current = false;
  };

  const zoomBy = (factor: number) =>
    set(({ frame: f, view: v }) => {
      const centre = { x: f!.width / 2, y: f!.height / 2 };
      return zoomAt(v, f!, centre, v.scale * factor, latest.current.max);
    }, true);

  return {
    /** A callback ref for the viewport element. */
    setViewport: setElement,
    frame,
    view,
    max,
    animate: state.animate,
    /** At fit one finger scrolls the page; zoomed in it moves the plan. */
    touchAction: pageScrolls ? 'pan-y' : 'none',
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onClickCapture,
      onKeyDownCapture,
    },
    zoomIn: () => zoomBy(PLAN_ZOOM_STEP),
    zoomOut: () => zoomBy(1 / PLAN_ZOOM_STEP),
    fit: () => set(({ frame: f }) => fitView(f!), true),
    /** Back to how a close-up started. */
    closeUp: () => {
      const start = frame && closeView(frame, tables, max);
      // Few tables start at fit: one step in, as a zoom button.
      if (!start || isFit(start)) zoomBy(PLAN_ZOOM_STEP);
      else set(() => start, true);
    },
    /** A table reached with the keyboard comes into view; one tapped stays where the finger is. */
    show: (box: FloorPlanBox) => {
      if (byPointer.current) return;
      set(({ frame: f, view: v }) => reveal(v, f!, box, latest.current.max), true);
    },
  };
}

/** Before anything is measured: no transform at all. */
const fitView0: PlanView = { scale: 1, x: 0, y: 0 };

function sameFrame(a: PlanFrame, b: PlanFrame): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.unit === b.unit &&
    a.room.width === b.room.width &&
    a.room.height === b.room.height
  );
}

function relative(element: Element, clientX: number, clientY: number): Point {
  const bounds = element.getBoundingClientRect();
  return { x: clientX - bounds.left, y: clientY - bounds.top };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function capture(element: Element, pointerId: number) {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // The pointer is already gone (lifted or cancelled): nothing to follow.
  }
}

function isTableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${PLAN_TARGET_ATTRIBUTE}]`) !== null;
}

/** The zoom buttons are inside the viewport but are not part of a gesture. */
function isControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-plan-control]') !== null;
}
