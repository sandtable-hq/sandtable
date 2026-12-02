// Groups in the network view: an app (PLAN.md v6) drawn as an outline around its validators, with
// its name outside it. Pure and deterministic, so it is tested without a browser.
//
// The outline is the convex hull of each member's circle and the room its name and status words
// take, padded: it never cuts through a member's words. The group's name sits outside the outline,
// on the side away from the middle of the picture, where the hub is.

import type { LayoutNode, Point } from "./network-layout.ts";
import type { ViewBox } from "./view-box.ts";

export interface GroupMember extends Point {
  radius: number;
  labelSide: "above" | "below";
}

export interface GroupShape {
  // The outline, as an SVG path.
  path: string;
  // Where the group's name is drawn, and how its text is anchored there.
  label: Point & { anchor: "start" | "middle" | "end"; baseline: "auto" | "hanging" | "middle" };
  // The outline with room for the name: what the picture's fit must include.
  box: ViewBox;
}

// Room around a member's circle, and the box its name and status words take under or over it, as
// the view draws them (NetworkView's labels are 13 and 12 px, at r + 22 and r + 38).
const PADDING = 12;
const WORDS_HALF_WIDTH = 52;
const WORDS_NEAR = 4;
const WORDS_FAR = 46;
const SAMPLES = 24;
// How far the group's name is from the outline, and how much room a character takes.
const LABEL_GAP = 10;
const CHAR_WIDTH = 7.5;
const LABEL_HEIGHT = 16;

/** The points the outline must enclose for one member: its padded circle and its words. */
function pointsOf(member: GroupMember): Point[] {
  const points: Point[] = [];
  const r = member.radius + PADDING;
  for (let k = 0; k < SAMPLES; k++) {
    const angle = (2 * Math.PI * k) / SAMPLES;
    points.push({ x: member.x + r * Math.cos(angle), y: member.y + r * Math.sin(angle) });
  }
  const sign = member.labelSide === "below" ? 1 : -1;
  for (const offset of [member.radius + WORDS_NEAR, member.radius + WORDS_FAR]) {
    const y = member.y + sign * offset;
    points.push({ x: member.x - WORDS_HALF_WIDTH, y }, { x: member.x + WORDS_HALF_WIDTH, y });
  }
  return points;
}

/** The convex hull, counter-clockwise from the lowest-x point (Andrew's monotone chain). */
export function convexHull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length <= 2) return sorted;
  const cross = (o: Point, a: Point, b: Point): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2] as Point, lower[lower.length - 1] as Point, point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper: Point[] = [];
  for (const point of [...sorted].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2] as Point, upper[upper.length - 1] as Point, point) <= 0) upper.pop();
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

const round = (value: number): number => Math.round(value * 10) / 10;

/** The outline and name of a group of placed members, or null for a group with none placed. */
export function groupShape(members: readonly GroupMember[], label: string, middle: Point = { x: 0, y: 0 }): GroupShape | null {
  if (members.length === 0) return null;
  const hull = convexHull(members.flatMap(pointsOf));
  const path = `M ${hull.map((point) => `${round(point.x)} ${round(point.y)}`).join(" L ")} Z`;

  // Away from the middle: along the line from it through the members' center.
  const center = { x: members.reduce((sum, m) => sum + m.x, 0) / members.length, y: members.reduce((sum, m) => sum + m.y, 0) / members.length };
  let dx = center.x - middle.x;
  let dy = center.y - middle.y;
  const length = Math.hypot(dx, dy);
  if (length < 1) {
    dx = 0;
    dy = -1;
  } else {
    dx /= length;
    dy /= length;
  }
  const reach = Math.max(...hull.map((point) => (point.x - center.x) * dx + (point.y - center.y) * dy));
  const at = { x: center.x + dx * (reach + LABEL_GAP), y: center.y + dy * (reach + LABEL_GAP) };
  const anchor = Math.abs(dx) < 0.35 ? "middle" : dx > 0 ? "start" : "end";
  const baseline = Math.abs(dy) < 0.35 ? "middle" : dy > 0 ? "hanging" : "auto";

  const width = label.length * CHAR_WIDTH;
  const labelLeft = anchor === "start" ? at.x : anchor === "end" ? at.x - width : at.x - width / 2;
  const labelTop = baseline === "hanging" ? at.y : baseline === "auto" ? at.y - LABEL_HEIGHT : at.y - LABEL_HEIGHT / 2;
  const xs = [...hull.map((point) => point.x), labelLeft, labelLeft + width];
  const ys = [...hull.map((point) => point.y), labelTop, labelTop + LABEL_HEIGHT];
  const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  return { path, label: { x: round(at.x), y: round(at.y), anchor, baseline }, box };
}

/** Two boxes' union. */
export function unionBox(a: ViewBox, b: ViewBox): ViewBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/**
 * The nodes in the order the layout places them, so each group's members sit next to each other on
 * the rings: hubs, then each group's members in the groups' order, then the other validators as
 * given. A node in two groups goes with the first.
 */
export function orderForGroups<N extends LayoutNode>(nodes: readonly N[], groups: readonly { members: readonly string[] }[]): N[] {
  const hubs = nodes.filter((node) => node.kind !== "validator");
  const validators = nodes.filter((node) => node.kind === "validator");
  const taken = new Set<string>();
  const grouped: N[] = [];
  for (const group of groups) {
    for (const id of group.members) {
      const node = validators.find((item) => item.id === id);
      if (node === undefined || taken.has(id)) continue;
      taken.add(id);
      grouped.push(node);
    }
  }
  return [...hubs, ...grouped, ...validators.filter((node) => !taken.has(node.id))];
}
