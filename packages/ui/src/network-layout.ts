// Positions for the network view. Hubs (the SV, later synchronizers) sit in the
// middle, validators on rings around them. Pure and deterministic: the same
// input always gives the same picture, so nodes do not jump between renders.

import type { UnitKindName } from "@sandtable/model";

/** The unit kinds of the model. Every kind but `validator` is a hub. */
export type NodeKind = UnitKindName;

export interface LayoutNode {
  id: string;
  kind: NodeKind;
}

export interface Point {
  x: number;
  y: number;
}

export interface PlacedNode extends Point {
  id: string;
  radius: number;
  /** Where the label goes, away from the hub. */
  labelSide: "above" | "below";
}

export interface NetworkLayout {
  nodes: PlacedNode[];
  /** Bounding box including room for labels, usable as an SVG viewBox. */
  box: { x: number; y: number; width: number; height: number };
}

export interface LayoutOptions {
  hubRadius?: number;
  nodeRadius?: number;
  /** Radius of the first ring of validators. */
  firstRing?: number;
  /** Distance between rings. */
  ringGap?: number;
  /** Smallest distance along a ring between two validator centers. */
  minSpacing?: number;
  /** Room kept around nodes for labels. */
  labelRoom?: { x: number; y: number };
}

const DEFAULTS: Required<LayoutOptions> = {
  hubRadius: 34,
  nodeRadius: 26,
  firstRing: 160,
  ringGap: 110,
  minSpacing: 120,
  labelRoom: { x: 70, y: 46 },
};

/** How many validators fit on a ring of this radius. */
export function ringCapacity(radius: number, minSpacing: number): number {
  return Math.max(1, Math.floor((2 * Math.PI * radius) / minSpacing));
}

export function layoutNetwork(nodes: readonly LayoutNode[], options: LayoutOptions = {}): NetworkLayout {
  const o = { ...DEFAULTS, ...options };
  const hubs = nodes.filter((n) => n.kind !== "validator");
  const spokes = nodes.filter((n) => n.kind === "validator");
  const placed: PlacedNode[] = [];

  // Hubs on a horizontal line through the origin, centered.
  const hubSpacing = o.hubRadius * 2 + o.minSpacing;
  hubs.forEach((hub, i) => {
    const x = (i - (hubs.length - 1) / 2) * hubSpacing;
    placed.push({ id: hub.id, x, y: 0, radius: o.hubRadius, labelSide: "below" });
  });

  // With several hubs, the rings start outside the hub row.
  const hubHalfWidth = hubs.length > 1 ? ((hubs.length - 1) / 2) * hubSpacing : 0;
  let ring = 0;
  let index = 0;
  let inner = 0;
  while (index < spokes.length) {
    const radius = o.firstRing + hubHalfWidth + ring * o.ringGap;
    const capacity = ringCapacity(radius, o.minSpacing);
    const count = Math.min(capacity, spokes.length - index);
    const angles = ringAngles(count, inner);
    for (let k = 0; k < count; k++) {
      const spoke = spokes[index + k];
      const angle = angles[k];
      if (!spoke || angle === undefined) continue;
      const x = round(Math.cos(angle) * radius);
      const y = round(Math.sin(angle) * radius);
      placed.push({ id: spoke.id, x, y, radius: o.nodeRadius, labelSide: y < -o.nodeRadius ? "above" : "below" });
    }
    index += count;
    inner = count;
    ring += 1;
  }

  return { nodes: placed, box: boundingBox(placed, o.labelRoom) };
}

/**
 * Angles for one ring, starting at the top. An outer ring that fits in the
 * gaps of the full ring inside it uses those gaps, so the line from the hub
 * to an outer node passes between inner nodes instead of through one.
 */
function ringAngles(count: number, inner: number): number[] {
  const top = -Math.PI / 2;
  if (inner > 0 && count <= inner) {
    const gap = (2 * Math.PI) / inner;
    return Array.from({ length: count }, (_, k) => top + (Math.floor((k * inner) / count) + 0.5) * gap);
  }
  const offset = inner > 0 ? Math.PI / count : 0;
  return Array.from({ length: count }, (_, k) => top + offset + (2 * Math.PI * k) / count);
}

function boundingBox(nodes: readonly PlacedNode[], room: { x: number; y: number }): NetworkLayout["box"] {
  if (nodes.length === 0) return { x: -100, y: -60, width: 200, height: 120 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.radius - room.x);
    maxX = Math.max(maxX, n.x + n.radius + room.x);
    minY = Math.min(minY, n.y - n.radius - (n.labelSide === "above" ? room.y : 8));
    maxY = Math.max(maxY, n.y + n.radius + (n.labelSide === "below" ? room.y : 8));
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * The segment between two circles, trimmed so it starts and ends on their
 * borders instead of their centers. Null when the circles overlap.
 */
export function trimSegment(from: Point, to: Point, fromRadius: number, toRadius: number): { x1: number; y1: number; x2: number; y2: number } | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length <= fromRadius + toRadius) return null;
  const ux = dx / length;
  const uy = dy / length;
  return {
    x1: round(from.x + ux * fromRadius),
    y1: round(from.y + uy * fromRadius),
    x2: round(to.x - ux * toRadius),
    y2: round(to.y - uy * toRadius),
  };
}

/** Up to two letters for the inside of a node: "bank-a" gives "BA", "issuer" gives "IS". */
export function initials(id: string): string {
  const parts = id.split(/[-_.\s]+/).filter((p) => p.length > 0);
  if (parts.length >= 2) return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  return id.slice(0, 2).toUpperCase();
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
