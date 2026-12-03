// Pan and zoom for a picture drawn in SVG: the view in state, and the handlers that turn the wheel,
// a pinch, a drag, the keys, and the buttons into calls to view-box.ts. NetworkView and
// WorkflowBoard share it, so every picture in Sandtable moves the same way.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import type { Point } from "./network-layout.ts";
import {
  easeOut,
  elementToView,
  fitView,
  interpolateView,
  isDrag,
  panBy,
  reveal,
  sameView,
  viewKeyAction,
  viewScale,
  wheelZoomFactor,
  wheelZooms,
  zoomAt,
  zoomAtCenter,
  type ViewBox,
} from "./view-box.ts";

/** How long the buttons and keys take to move the view: the kit's `--st-duration-slow`. */
const GLIDE_MS = 180;

interface Drag {
  pointer: number;
  /** Where the press started, in client pixels. */
  x: number;
  y: number;
  /** The view when the drag started, and its pixels per unit. */
  view: ViewBox;
  scale: number;
  /** Whether the press has moved far enough to be a drag. */
  moved: boolean;
}

/**
 * What the picture shows, and the handlers that move it. The view is null until someone zooms or
 * pans, and the picture then follows the fitted view, so a picture that grows or shrinks is fitted
 * again. Once someone has moved it, the view stays where they put it until they fit it.
 */
export function useViewport(box: ViewBox) {
  const fit = useMemo(() => fitView(box), [box.x, box.y, box.width, box.height]);
  const [view, setView] = useState<ViewBox | null>(null);
  // A frame of a glide towards `view`, while one runs.
  const [frame, setFrame] = useState<ViewBox | null>(null);
  const [dragging, setDragging] = useState(false);
  const shown = frame ?? view ?? fit;

  const svgRef = useRef<SVGSVGElement>(null);
  // Event handlers read these, not the state: several wheel events can arrive between renders.
  const shownRef = useRef(shown);
  const targetRef = useRef(view);
  const fitRef = useRef(fit);
  const glideRef = useRef<number | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const draggedRef = useRef(false);

  useLayoutEffect(() => {
    shownRef.current = shown;
    fitRef.current = fit;
  });

  const stopGlide = useCallback(() => {
    if (glideRef.current !== null) cancelAnimationFrame(glideRef.current);
    glideRef.current = null;
  }, []);
  useEffect(() => stopGlide, [stopGlide]);

  /** Shows `next` at once (null is the fit): for the wheel, a pinch, and a drag, which follow the hand. */
  const moveTo = useCallback(
    (next: ViewBox | null) => {
      stopGlide();
      targetRef.current = next;
      shownRef.current = next ?? fitRef.current;
      setFrame(null);
      setView(next);
    },
    [stopGlide],
  );

  /** Glides to `next` (null is the fit): for the buttons and keys. Jumps under reduced motion. */
  const glideTo = useCallback(
    (next: ViewBox | null) => {
      const from = shownRef.current;
      const to = next ?? fitRef.current;
      moveTo(next);
      if (prefersReducedMotion() || sameView(from, to)) return;
      const start = performance.now();
      const step = (now: number) => {
        const t = (now - start) / GLIDE_MS;
        const current = t >= 1 ? null : interpolateView(from, to, easeOut(t));
        shownRef.current = current ?? to;
        setFrame(current);
        glideRef.current = current ? requestAnimationFrame(step) : null;
      };
      shownRef.current = from;
      setFrame(from);
      glideRef.current = requestAnimationFrame(step);
    },
    [moveTo],
  );

  /** Where the buttons and keys start from: where the view is going, not a frame on the way. */
  const target = () => targetRef.current ?? fitRef.current;

  const zoomBy = (factor: number) => glideTo(zoomAtCenter(target(), fitRef.current, factor));
  const fitAll = () => glideTo(null);

  // The wheel needs a listener that is not passive, to keep the page from scrolling, or the browser
  // from zooming, while a pinch zooms the picture. Any other wheel event is left to the page.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    let gesture: { view: ViewBox; at: Point } | null = null;
    const pointAt = (clientX: number, clientY: number): Point => {
      const rect = svg.getBoundingClientRect();
      return elementToView(shownRef.current, rect, { x: clientX - rect.left, y: clientY - rect.top });
    };
    const onWheel = (event: WheelEvent) => {
      if (!wheelZooms(event)) return;
      event.preventDefault();
      if (gesture) return;
      const factor = wheelZoomFactor(event.deltaY, event.deltaMode, event.ctrlKey);
      moveTo(zoomAt(shownRef.current, fitRef.current, factor, pointAt(event.clientX, event.clientY)));
    };
    // Safari reports a trackpad pinch as gesture events, with the scale since the pinch began.
    const onGestureStart = (event: Event) => {
      const pinch = gestureOf(event);
      if (!pinch) return;
      event.preventDefault();
      gesture = { view: shownRef.current, at: pointAt(pinch.clientX, pinch.clientY) };
    };
    const onGestureChange = (event: Event) => {
      const pinch = gestureOf(event);
      if (!pinch || !gesture) return;
      event.preventDefault();
      moveTo(zoomAt(gesture.view, fitRef.current, pinch.scale, gesture.at));
    };
    const onGestureEnd = () => {
      gesture = null;
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    svg.addEventListener("gesturestart", onGestureStart);
    svg.addEventListener("gesturechange", onGestureChange);
    svg.addEventListener("gestureend", onGestureEnd);
    return () => {
      svg.removeEventListener("wheel", onWheel);
      svg.removeEventListener("gesturestart", onGestureStart);
      svg.removeEventListener("gesturechange", onGestureChange);
      svg.removeEventListener("gestureend", onGestureEnd);
    };
  }, [moveTo]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const action = viewKeyAction(event.key);
    if (!action) return;
    event.preventDefault();
    const from = target();
    if (action.kind === "fit") glideTo(null);
    else if (action.kind === "zoom") glideTo(zoomAtCenter(from, fitRef.current, action.factor));
    else glideTo(panBy(from, fitRef.current, action.x * from.width, action.y * from.height));
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    draggedRef.current = false;
    if (event.button !== 0 || !event.isPrimary) return;
    dragRef.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, view: shownRef.current, scale: 0, moved: false };
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved) {
      if (!isDrag(dx, dy)) return;
      drag.moved = true;
      drag.view = shownRef.current;
      drag.scale = viewScale(drag.view, event.currentTarget.getBoundingClientRect());
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }
    if (drag.scale > 0) moveTo(panBy(drag.view, fitRef.current, -dx / drag.scale, -dy / drag.scale));
  };

  const onPointerEnd = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    dragRef.current = null;
    if (!drag.moved) return;
    draggedRef.current = true;
    setDragging(false);
  };

  // A press that became a drag is not a click: the thing under the pointer is not selected.
  const onClickCapture = (event: MouseEvent<SVGSVGElement>) => {
    if (!draggedRef.current) return;
    draggedRef.current = false;
    event.stopPropagation();
    event.preventDefault();
  };

  /**
   * Brings a point and the room around it into view when the keyboard moves focus to something
   * there. A click focuses it too, but it is already in sight; so is everything while the view is
   * fitted.
   */
  const revealPoint = (point: Point, room: number, element: Element) => {
    if (targetRef.current === null || !element.matches(":focus-visible")) return;
    const from = targetRef.current;
    const next = reveal(from, fitRef.current, point, room);
    if (next !== from) glideTo(next);
  };

  /** The same for an area, around its middle. */
  const revealBox = (area: ViewBox, element: Element) => {
    revealPoint({ x: area.x + area.width / 2, y: area.y + area.height / 2 }, Math.max(area.width, area.height) / 2, element);
  };

  return { fit, shown, dragging, svgRef, zoomBy, fitAll, onKeyDown, onPointerDown, onPointerMove, onPointerEnd, onClickCapture, revealPoint, revealBox };
}

/** The scale and position of a WebKit gesture event, which the DOM types do not describe. */
function gestureOf(event: Event): { scale: number; clientX: number; clientY: number } | null {
  const e = event as Event & { scale?: unknown; clientX?: unknown; clientY?: unknown };
  if (typeof e.scale !== "number" || typeof e.clientX !== "number" || typeof e.clientY !== "number") return null;
  return { scale: e.scale, clientX: e.clientX, clientY: e.clientY };
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
