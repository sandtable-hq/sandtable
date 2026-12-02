import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutNetwork, type LayoutNode } from "./network-layout.ts";
import {
  clampCenter,
  easeOut,
  elementToView,
  FIT_PADDING,
  fitView,
  interpolateView,
  isDrag,
  MAX_ZOOM,
  MIN_ZOOM,
  panBy,
  reveal,
  sameView,
  viewKeyAction,
  viewScale,
  wheelZoomFactor,
  wheelZooms,
  ZOOM_STEP,
  zoomAt,
  zoomAtCenter,
  zoomLimits,
  zoomOf,
  type ViewBox,
} from "./view-box.ts";

const FIT: ViewBox = { x: -300, y: -200, width: 600, height: 400 };

function close(actual: number, expected: number, message?: string) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ""} expected ${expected}, got ${actual}`);
}

function closeView(actual: ViewBox, expected: ViewBox) {
  assert.ok(sameView(actual, expected, 1e-9), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** Where a point of the picture sits on screen, as a share of the view's width and height. */
function share(view: ViewBox, p: { x: number; y: number }) {
  return { x: (p.x - view.x) / view.width, y: (p.y - view.y) / view.height };
}

test("the fitted view is the layout box with padding on every side", () => {
  const box = { x: -100, y: -50, width: 200, height: 100 };
  assert.deepEqual(fitView(box), { x: -100 - FIT_PADDING, y: -50 - FIT_PADDING, width: 200 + 2 * FIT_PADDING, height: 100 + 2 * FIT_PADDING });
  assert.deepEqual(fitView(box, 0), box);
  // Every node of a real layout, with its focus ring, is inside the fitted view.
  const nodes: LayoutNode[] = [{ id: "global", kind: "sv" }, ...Array.from({ length: 12 }, (_, i): LayoutNode => ({ id: `v-${i}`, kind: "validator" }))];
  const layout = layoutNetwork(nodes);
  const fit = fitView(layout.box);
  for (const n of layout.nodes) {
    const ring = n.radius + 10;
    assert.ok(n.x - ring >= fit.x && n.x + ring <= fit.x + fit.width, n.id);
    assert.ok(n.y - ring >= fit.y && n.y + ring <= fit.y + fit.height, n.id);
  }
});

test("zooming at a point keeps that point where it is on screen", () => {
  const at = { x: 120, y: -80 };
  const before = share(FIT, at);
  const zoomed = zoomAt(FIT, FIT, 2, at);
  close(zoomOf(zoomed, FIT), 2);
  close(zoomed.width / zoomed.height, FIT.width / FIT.height, "keeps the proportions:");
  const after = share(zoomed, at);
  close(after.x, before.x);
  close(after.y, before.y);
  // And back out by the same factor returns to the fit.
  closeView(zoomAt(zoomed, FIT, 0.5, at), FIT);
});

test("zooming at the center keeps the center", () => {
  const zoomed = zoomAtCenter(FIT, FIT, ZOOM_STEP);
  close(zoomed.x + zoomed.width / 2, 0);
  close(zoomed.y + zoomed.height / 2, 0);
  close(zoomOf(zoomed, FIT), ZOOM_STEP);
});

test("the zoom stays within its limits", () => {
  const limits = zoomLimits(FIT);
  assert.equal(limits.min, MIN_ZOOM);
  assert.ok(limits.max > 1 && limits.max <= MAX_ZOOM);
  let view = FIT;
  for (let i = 0; i < 40; i++) view = zoomAtCenter(view, FIT, 2);
  close(zoomOf(view, FIT), limits.max);
  for (let i = 0; i < 40; i++) view = zoomAtCenter(view, FIT, 0.5);
  close(zoomOf(view, FIT), MIN_ZOOM);
  // A large network may zoom in up to the cap, a tiny one at least to its fit.
  assert.equal(zoomLimits({ x: 0, y: 0, width: 10_000, height: 5000 }).max, MAX_ZOOM);
  assert.equal(zoomLimits({ x: 0, y: 0, width: 50, height: 50 }).max, 1);
});

test("a zoom factor that is not a positive number changes nothing", () => {
  for (const factor of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(zoomAt(FIT, FIT, factor, { x: 0, y: 0 }), FIT);
});

test("panning moves the view, and its middle never leaves the fitted box", () => {
  closeView(panBy(FIT, FIT, 50, -20), { ...FIT, x: FIT.x + 50, y: FIT.y - 20 });
  const far = panBy(FIT, FIT, 10_000, -10_000);
  close(far.x + far.width / 2, FIT.x + FIT.width);
  close(far.y + far.height / 2, FIT.y);
  assert.equal(far.width, FIT.width);
  closeView(clampCenter(FIT, FIT), FIT);
});

test("zooming in near the edge after panning far keeps the middle in the fit", () => {
  const panned = panBy(FIT, FIT, 10_000, 0);
  const zoomed = zoomAt(panned, FIT, 0.5, { x: panned.x + panned.width, y: 0 });
  assert.ok(zoomed.x + zoomed.width / 2 <= FIT.x + FIT.width + 1e-9);
});

test("revealing a point moves the view as little as needed, and not at all when it is in view", () => {
  const view = zoomAtCenter(FIT, FIT, 2); // 300 by 200 around the origin
  assert.equal(reveal(view, FIT, { x: 0, y: 0 }, 30), view);
  const moved = reveal(view, FIT, { x: 200, y: 0 }, 30);
  close(moved.x + moved.width, 230);
  close(moved.y, view.y);
  const up = reveal(view, FIT, { x: 0, y: -150 }, 30);
  close(up.y, -180);
});

test("pixels map to the picture with the view centered in the element", () => {
  const view: ViewBox = { x: 0, y: 0, width: 200, height: 100 };
  // Same proportions: 2 pixels per unit, no bars.
  assert.equal(viewScale(view, { width: 400, height: 200 }), 2);
  assert.deepEqual(elementToView(view, { width: 400, height: 200 }, { x: 100, y: 50 }), { x: 50, y: 25 });
  // A taller element: the view is centered with bars above and below.
  assert.equal(viewScale(view, { width: 400, height: 400 }), 2);
  assert.deepEqual(elementToView(view, { width: 400, height: 400 }, { x: 0, y: 100 }), { x: 0, y: 0 });
  assert.deepEqual(elementToView(view, { width: 400, height: 400 }, { x: 400, y: 300 }), { x: 200, y: 100 });
  // A wider element: bars at the sides.
  assert.deepEqual(elementToView(view, { width: 800, height: 200 }, { x: 200, y: 0 }), { x: 0, y: 0 });
  // An element with no size yet gives the middle of the view.
  assert.deepEqual(elementToView(view, { width: 0, height: 0 }, { x: 5, y: 5 }), { x: 100, y: 50 });
});

test("the wheel zooms out going down and in going up, a pinch more strongly, and never wildly", () => {
  assert.ok(wheelZoomFactor(100, 0, false) < 1);
  assert.ok(wheelZoomFactor(-100, 0, false) > 1);
  close(wheelZoomFactor(100, 0, false) * wheelZoomFactor(-100, 0, false), 1);
  assert.ok(wheelZoomFactor(-5, 0, true) > wheelZoomFactor(-5, 0, false));
  // Lines and pages count as pixels: three lines are about one notch.
  close(wheelZoomFactor(3, 1, false), wheelZoomFactor(100, 0, false));
  assert.ok(wheelZoomFactor(1, 2, false) < wheelZoomFactor(3, 1, false));
  assert.equal(wheelZoomFactor(-100_000, 0, false), 2);
  assert.equal(wheelZoomFactor(100_000, 0, true), 0.5);
  assert.equal(wheelZoomFactor(Number.NaN, 0, false), 1);
  assert.equal(wheelZoomFactor(0, 0, false), 1);
});

test("the view's keys", () => {
  assert.deepEqual(viewKeyAction("+"), { kind: "zoom", factor: ZOOM_STEP });
  assert.deepEqual(viewKeyAction("="), { kind: "zoom", factor: ZOOM_STEP });
  assert.deepEqual(viewKeyAction("-"), { kind: "zoom", factor: 1 / ZOOM_STEP });
  assert.deepEqual(viewKeyAction("_"), { kind: "zoom", factor: 1 / ZOOM_STEP });
  assert.deepEqual(viewKeyAction("0"), { kind: "fit" });
  const right = viewKeyAction("ArrowRight");
  const up = viewKeyAction("ArrowUp");
  assert.ok(right?.kind === "pan" && right.x > 0 && right.y === 0);
  assert.ok(up?.kind === "pan" && up.x === 0 && up.y < 0);
  for (const key of ["Enter", " ", "a", "1", "Tab", "Escape"]) assert.equal(viewKeyAction(key), null, key);
});

test("a press becomes a drag once it moves a few pixels", () => {
  assert.equal(isDrag(0, 0), false);
  assert.equal(isDrag(2, 2), false);
  assert.equal(isDrag(4, 0), true);
  assert.equal(isDrag(-3, -3), true);
});

test("a glide goes from one view to the other, easing out", () => {
  const to: ViewBox = { x: -100, y: -50, width: 300, height: 200 };
  assert.deepEqual(interpolateView(FIT, to, 0), FIT);
  assert.deepEqual(interpolateView(FIT, to, 1), to);
  closeView(interpolateView(FIT, to, 0.5), { x: -200, y: -125, width: 450, height: 300 });
  assert.deepEqual(interpolateView(FIT, to, 2), to);
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  assert.ok(easeOut(0.5) > 0.5);
});

test("only a pinch, or the wheel with Control, zooms: a plain wheel scrolls the page", () => {
  assert.equal(wheelZooms({ ctrlKey: false }), false);
  assert.equal(wheelZooms({ ctrlKey: true }), true);
});
