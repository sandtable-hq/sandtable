// Panning and zooming a picture by moving its SVG viewBox. Pure, so it is tested without a browser:
// NetworkView keeps the view in state and turns wheel, pointer, and key events into calls here.
//
// A view is a rectangle in the picture's own units. Zoom is measured against the fitted view, the
// one that shows the whole layout: 1 at fit, 2 when everything looks twice as big. Every function
// keeps the view's proportions, so the element that shows it never changes shape.

import type { Point } from "./network-layout.ts";

/** A rectangle in the picture's units, usable as an SVG viewBox. */
export interface ViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The size of the element that shows the picture, in CSS pixels. */
export interface Size {
  width: number;
  height: number;
}

export interface ZoomLimits {
  min: number;
  max: number;
}

/** Room kept around the layout in the fitted view, so focus rings and shadows at the edge are not cut. */
export const FIT_PADDING = 16;
/** How much a button or a key zooms in or out. */
export const ZOOM_STEP = 1.25;
/** How far an arrow key pans, as a share of what is in view. */
export const PAN_STEP = 0.1;
/** How far, in pixels, the pointer moves before a press becomes a drag instead of a click. */
export const DRAG_THRESHOLD = 4;
/** Zooming out stops at half the fitted size. */
export const MIN_ZOOM = 0.5;
/** Zooming in stops at eight times the fitted size... */
export const MAX_ZOOM = 8;
/** ...or earlier, once this many units span the view: about a node with its label. */
export const MIN_VIEW_WIDTH = 160;

/** The view that shows the whole layout box, with `padding` on every side. */
export function fitView(box: ViewBox, padding: number = FIT_PADDING): ViewBox {
  return { x: box.x - padding, y: box.y - padding, width: box.width + 2 * padding, height: box.height + 2 * padding };
}

/** How far `view` is zoomed against the fitted view. */
export function zoomOf(view: ViewBox, fit: ViewBox): number {
  return fit.width / view.width;
}

/** The zoom range for a network that fits in `fit`. A small network stops zooming in sooner. */
export function zoomLimits(fit: ViewBox): ZoomLimits {
  return { min: MIN_ZOOM, max: clamp(fit.width / MIN_VIEW_WIDTH, 1, MAX_ZOOM) };
}

/**
 * Keeps the middle of the view inside the fitted box, so some of the network always stays in
 * sight. The size is left as it is.
 */
export function clampCenter(view: ViewBox, fit: ViewBox): ViewBox {
  const cx = clamp(view.x + view.width / 2, fit.x, fit.x + fit.width);
  const cy = clamp(view.y + view.height / 2, fit.y, fit.y + fit.height);
  return { x: cx - view.width / 2, y: cy - view.height / 2, width: view.width, height: view.height };
}

/**
 * Zooms by `factor` (above 1 zooms in) around `at`, a point in the picture's units that stays
 * where it is on screen. The zoom stays within the limits, and the view's middle inside the fit.
 */
export function zoomAt(view: ViewBox, fit: ViewBox, factor: number, at: Point): ViewBox {
  if (!(factor > 0) || !Number.isFinite(factor)) return view;
  const { min, max } = zoomLimits(fit);
  const zoom = clamp(zoomOf(view, fit) * factor, min, max);
  // How much the view's size changes: below 1 when zooming in.
  const scale = fit.width / zoom / view.width;
  return clampCenter(
    {
      x: at.x - (at.x - view.x) * scale,
      y: at.y - (at.y - view.y) * scale,
      width: view.width * scale,
      height: view.height * scale,
    },
    fit,
  );
}

/** Zooms by `factor` around the middle of the view, as the buttons and keys do. */
export function zoomAtCenter(view: ViewBox, fit: ViewBox, factor: number): ViewBox {
  return zoomAt(view, fit, factor, centerOf(view));
}

/** Moves the view by `dx`, `dy` in the picture's units. Positive moves it right and down, so the picture slides left and up. */
export function panBy(view: ViewBox, fit: ViewBox, dx: number, dy: number): ViewBox {
  return clampCenter({ ...view, x: view.x + dx, y: view.y + dy }, fit);
}

/**
 * The view moved as little as needed to show the circle at `point` with `radius`. The same object
 * when the circle is already in view, so a caller can tell that nothing changed.
 */
export function reveal(view: ViewBox, fit: ViewBox, point: Point, radius: number): ViewBox {
  const dx = overshoot(point.x - radius, point.x + radius, view.x, view.x + view.width);
  const dy = overshoot(point.y - radius, point.y + radius, view.y, view.y + view.height);
  if (dx === 0 && dy === 0) return view;
  return panBy(view, fit, dx, dy);
}

/** How far [low, high] sticks out of [from, to]: negative past the start, positive past the end. */
function overshoot(low: number, high: number, from: number, to: number): number {
  if (low < from) return low - from;
  if (high > to) return high - to;
  return 0;
}

/**
 * Pixels per unit when `view` is drawn in an element of `size` with the SVG default
 * `preserveAspectRatio="xMidYMid meet"`: the view fits inside and is centered.
 */
export function viewScale(view: ViewBox, size: Size): number {
  return Math.min(size.width / view.width, size.height / view.height);
}

/** The point of the picture under `point`, given in pixels from the element's top left corner. */
export function elementToView(view: ViewBox, size: Size, point: Point): Point {
  const scale = viewScale(view, size);
  if (!(scale > 0) || !Number.isFinite(scale)) return centerOf(view);
  const offsetX = (size.width - view.width * scale) / 2;
  const offsetY = (size.height - view.height * scale) / 2;
  return { x: view.x + (point.x - offsetX) / scale, y: view.y + (point.y - offsetY) / scale };
}

/** Pixels in a wheel event's line and page units: a line is a third of a usual 100-pixel notch. */
const LINE_PIXELS = 100 / 3;
const PAGE_PIXELS = 800;

/**
 * Whether a wheel event zooms the picture. Only a trackpad pinch does, which arrives as a wheel event
 * with `ctrlKey`, and so does the wheel with Control held. A plain wheel or a two-finger scroll
 * scrolls the page, so scrolling past the picture is never caught by it.
 */
export function wheelZooms(event: { ctrlKey: boolean }): boolean {
  return event.ctrlKey;
}

/**
 * The zoom factor for one wheel event that zooms (wheelZooms). Scrolling down zooms out. A trackpad pinch arrives as a
 * wheel event with `ctrlKey` and small deltas, so it counts ten times as much. One event zooms by
 * at most two, whatever the device sends.
 */
export function wheelZoomFactor(deltaY: number, deltaMode: number, pinch: boolean): number {
  const pixels = deltaMode === 1 ? deltaY * LINE_PIXELS : deltaMode === 2 ? deltaY * PAGE_PIXELS : deltaY;
  if (!Number.isFinite(pixels)) return 1;
  return 2 ** clamp(-pixels * (pinch ? 0.02 : 0.002), -1, 1);
}

export type ViewKeyAction = { kind: "zoom"; factor: number } | { kind: "pan"; x: number; y: number } | { kind: "fit" };

/**
 * What a key does to the view, or null when it is not one of the view's keys. `+` and `-` zoom
 * (`=` and `_` too, the same keys without or with Shift), the arrows pan by a share of the view,
 * and `0` fits the network. The caller leaves keys with Control, Command, or Alt to the browser.
 */
export function viewKeyAction(key: string): ViewKeyAction | null {
  switch (key) {
    case "+":
    case "=":
      return { kind: "zoom", factor: ZOOM_STEP };
    case "-":
    case "_":
      return { kind: "zoom", factor: 1 / ZOOM_STEP };
    case "0":
      return { kind: "fit" };
    case "ArrowLeft":
      return { kind: "pan", x: -PAN_STEP, y: 0 };
    case "ArrowRight":
      return { kind: "pan", x: PAN_STEP, y: 0 };
    case "ArrowUp":
      return { kind: "pan", x: 0, y: -PAN_STEP };
    case "ArrowDown":
      return { kind: "pan", x: 0, y: PAN_STEP };
    default:
      return null;
  }
}

/** Whether a press that moved by `dx`, `dy` pixels is a drag rather than a click. */
export function isDrag(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_THRESHOLD;
}

/** The view a share `t` of the way from `from` to `to`, for a short glide. */
export function interpolateView(from: ViewBox, to: ViewBox, t: number): ViewBox {
  const k = clamp(t, 0, 1);
  return {
    x: from.x + (to.x - from.x) * k,
    y: from.y + (to.y - from.y) * k,
    width: from.width + (to.width - from.width) * k,
    height: from.height + (to.height - from.height) * k,
  };
}

/** Ease-out: fast at first, slowing to a stop, as the kit's `--st-ease`. */
export function easeOut(t: number): number {
  return 1 - (1 - clamp(t, 0, 1)) ** 3;
}

/** Whether two views are the same, give or take rounding. */
export function sameView(a: ViewBox, b: ViewBox, epsilon = 1e-6): boolean {
  return Math.abs(a.x - b.x) <= epsilon && Math.abs(a.y - b.y) <= epsilon && Math.abs(a.width - b.width) <= epsilon && Math.abs(a.height - b.height) <= epsilon;
}

export function centerOf(view: ViewBox): Point {
  return { x: view.x + view.width / 2, y: view.y + view.height / 2 };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
