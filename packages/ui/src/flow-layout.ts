// Lays out a flow of steps from left to right: a column per rank, steps ordered in each column to
// keep links from crossing, and each step level with the steps that lead to it where there is room,
// so a chain reads as a straight line. A link back to an earlier step is routed underneath. Pure,
// so it is tested without a browser: WorkflowBoard draws what it returns.

import type { Point } from "./network-layout.ts";
import type { ViewBox } from "./view-box.ts";

export interface FlowNodeInput {
  id: string;
  width: number;
  height: number;
}

export interface FlowLinkInput {
  from: string;
  to: string;
}

export interface PlacedFlowNode {
  id: string;
  /** The top left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The column, from 0 at the left. */
  rank: number;
}

/** Where a link ends and which way its arrow points. */
export interface FlowArrow extends Point {
  direction: "right" | "up";
}

export interface FlowEdge {
  from: string;
  to: string;
  /** SVG path data, ending where the arrow starts. */
  path: string;
  arrow: FlowArrow;
  /** Leads back to an earlier column, such as a counter-offer: drawn underneath the flow. */
  back: boolean;
}

export interface FlowLayout {
  nodes: ReadonlyMap<string, PlacedFlowNode>;
  edges: FlowEdge[];
  /** The start mark, left of the first column, with a link to each step nothing leads to. */
  start: { at: Point; edges: FlowEdge[] } | null;
  box: ViewBox;
}

export interface FlowLayoutOptions {
  /** Space between columns. */
  gapX?: number;
  /** Space between steps in a column. */
  gapY?: number;
  /** Draw a start mark that leads to the steps nothing else leads to. */
  start?: boolean;
}

const START_GAP = 64;
const BACK_DROP = 36;
/** Room the arrowhead takes at the end of a link. */
const ARROW = 6;

export function layoutFlow(nodes: readonly FlowNodeInput[], links: readonly FlowLinkInput[], options: FlowLayoutOptions = {}): FlowLayout {
  const gapX = options.gapX ?? 72;
  const gapY = options.gapY ?? 36;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const valid = links.filter((link) => byId.has(link.from) && byId.has(link.to) && link.from !== link.to);
  const back = backLinks(nodes, valid);
  const forward = valid.filter((link) => !back.has(link));

  const rank = ranks(nodes, forward);
  const columns: string[][] = [];
  for (const node of nodes) (columns[rank.get(node.id) ?? 0] ??= []).push(node.id);
  for (let i = 0; i < columns.length; i++) columns[i] ??= [];
  orderColumns(columns, forward);

  // Columns are as wide as their widest step; a narrower step sits at its column's left edge.
  const xs: number[] = [];
  let x = 0;
  for (const column of columns) {
    xs.push(x);
    x += Math.max(0, ...column.map((id) => byId.get(id)?.width ?? 0)) + gapX;
  }

  const centers = placeVertically(columns, forward, byId, gapY);
  const placed = new Map<string, PlacedFlowNode>();
  columns.forEach((column, r) => {
    for (const id of column) {
      const node = byId.get(id);
      if (!node) continue;
      const cy = centers.get(id) ?? 0;
      placed.set(id, { id, x: xs[r] ?? 0, y: cy - node.height / 2, width: node.width, height: node.height, rank: r });
    }
  });

  const bottom = Math.max(0, ...[...placed.values()].map((node) => node.y + node.height));
  const edges = valid.map((link) => {
    const a = placed.get(link.from);
    const b = placed.get(link.to);
    if (!a || !b) throw new Error("unreachable: links were filtered to known steps");
    return back.has(link) ? backEdge(link, a, b, bottom + BACK_DROP) : forwardEdge(link.from, link.to, rightMiddle(a), b);
  });

  let start: FlowLayout["start"] = null;
  if (options.start === true) {
    const incoming = new Set(forward.map((link) => link.to));
    const roots = (columns[0] ?? [])
      .filter((id) => !incoming.has(id))
      .map((id) => placed.get(id))
      .filter((node): node is PlacedFlowNode => node !== undefined);
    if (roots.length > 0) {
      const at = { x: -START_GAP, y: roots.reduce((sum, node) => sum + node.y + node.height / 2, 0) / roots.length };
      start = { at, edges: roots.map((node) => forwardEdge("", node.id, at, node)) };
    }
  }

  const all = [...placed.values()];
  const minX = Math.min(start ? start.at.x - 12 : 0, ...all.map((node) => node.x));
  const minY = Math.min(start ? start.at.y - 12 : 0, ...all.map((node) => node.y));
  const maxX = Math.max(0, ...all.map((node) => node.x + node.width));
  const maxY = Math.max(bottom, start ? start.at.y + 24 : 0) + (edges.some((edge) => edge.back) ? BACK_DROP + 4 : 0);
  return { nodes: placed, edges, start, box: { x: minX, y: minY, width: maxX - minX, height: maxY - minY } };
}

/** The links that close a loop: found by a depth-first walk from the steps nothing leads to, in the order given. */
function backLinks(nodes: readonly FlowNodeInput[], links: readonly FlowLinkInput[]): Set<FlowLinkInput> {
  const out = new Map<string, FlowLinkInput[]>();
  const incoming = new Set(links.map((link) => link.to));
  for (const link of links) (out.get(link.from) ?? out.set(link.from, []).get(link.from))?.push(link);
  const state = new Map<string, "open" | "done">();
  const back = new Set<FlowLinkInput>();
  const visit = (id: string) => {
    state.set(id, "open");
    for (const link of out.get(id) ?? []) {
      const seen = state.get(link.to);
      if (seen === "open") back.add(link);
      else if (seen === undefined) visit(link.to);
    }
    state.set(id, "done");
  };
  for (const node of nodes) if (!incoming.has(node.id) && !state.has(node.id)) visit(node.id);
  for (const node of nodes) if (!state.has(node.id)) visit(node.id);
  return back;
}

/** Each step's column: one past the furthest step that leads to it. */
function ranks(nodes: readonly FlowNodeInput[], forward: readonly FlowLinkInput[]): Map<string, number> {
  const rank = new Map(nodes.map((node) => [node.id, 0]));
  const indegree = new Map(nodes.map((node) => [node.id, 0]));
  for (const link of forward) indegree.set(link.to, (indegree.get(link.to) ?? 0) + 1);
  const queue = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  while (queue.length > 0) {
    const id = queue.shift() as string;
    for (const link of forward) {
      if (link.from !== id) continue;
      rank.set(link.to, Math.max(rank.get(link.to) ?? 0, (rank.get(id) ?? 0) + 1));
      const left = (indegree.get(link.to) ?? 0) - 1;
      indegree.set(link.to, left);
      if (left === 0) queue.push(link.to);
    }
  }
  return rank;
}

/** Orders each column by where its neighbors sit, a few sweeps each way, which keeps links from crossing. */
function orderColumns(columns: string[][], forward: readonly FlowLinkInput[]): void {
  const index = () => new Map(columns.flatMap((column) => column.map((id, i) => [id, i] as const)));
  const sweep = (from: number, to: number, step: number, neighbors: (id: string) => string[]) => {
    for (let r = from; r !== to; r += step) {
      const at = index();
      const column = columns[r] ?? [];
      const weight = new Map(
        column.map((id, i) => {
          const near = neighbors(id)
            .map((n) => at.get(n))
            .filter((n): n is number => n !== undefined);
          return [id, near.length === 0 ? i : near.reduce((a, b) => a + b, 0) / near.length] as const;
        }),
      );
      column.sort((a, b) => (weight.get(a) ?? 0) - (weight.get(b) ?? 0));
    }
  };
  const before = (id: string) => forward.filter((link) => link.to === id).map((link) => link.from);
  const after = (id: string) => forward.filter((link) => link.from === id).map((link) => link.to);
  for (let pass = 0; pass < 3; pass++) {
    sweep(1, columns.length, 1, before);
    sweep(columns.length - 2, -1, -1, after);
  }
}

/**
 * The vertical middle of every step. Each column is stacked in its order, then moved as a whole
 * towards the steps that lead to it (left to right), then towards the steps it leads to (right to
 * left), and once more left to right. Moving a column keeps its spacing, so steps never overlap.
 */
function placeVertically(columns: string[][], forward: readonly FlowLinkInput[], byId: Map<string, FlowNodeInput>, gapY: number): Map<string, number> {
  const center = new Map<string, number>();
  const height = (id: string) => byId.get(id)?.height ?? 0;
  for (const column of columns) {
    const total = column.reduce((sum, id) => sum + height(id), 0) + gapY * Math.max(0, column.length - 1);
    let y = -total / 2;
    for (const id of column) {
      center.set(id, y + height(id) / 2);
      y += height(id) + gapY;
    }
  }
  const align = (r: number, neighbors: (id: string) => string[]) => {
    const column = columns[r] ?? [];
    const desired = column.map((id) => {
      const near = neighbors(id)
        .map((n) => center.get(n))
        .filter((n): n is number => n !== undefined);
      return near.length === 0 ? (center.get(id) ?? 0) : near.reduce((a, b) => a + b, 0) / near.length;
    });
    // Each step as close to its wish as the one above it allows, then the column shifted as a
    // whole so it sits as close to every wish as it can.
    const ys: number[] = [];
    column.forEach((id, i) => {
      const previous = i === 0 ? -Infinity : (ys[i - 1] ?? 0) + height(column[i - 1] ?? "") / 2 + gapY + height(id) / 2;
      ys.push(Math.max(desired[i] ?? 0, previous));
    });
    const shift = column.length === 0 ? 0 : column.reduce((sum, _id, i) => sum + ((desired[i] ?? 0) - (ys[i] ?? 0)), 0) / column.length;
    column.forEach((id, i) => center.set(id, (ys[i] ?? 0) + shift));
  };
  const before = (id: string) => forward.filter((link) => link.to === id).map((link) => link.from);
  const after = (id: string) => forward.filter((link) => link.from === id).map((link) => link.to);
  for (let r = 1; r < columns.length; r++) align(r, before);
  for (let r = columns.length - 2; r >= 0; r--) align(r, after);
  for (let r = 1; r < columns.length; r++) align(r, before);
  return center;
}

function rightMiddle(node: PlacedFlowNode): Point {
  return { x: node.x + node.width, y: node.y + node.height / 2 };
}

const round = (n: number) => Math.round(n * 10) / 10;

/** A smooth S from the right side of one step into the left side of another. */
function forwardEdge(from: string, to: string, a: Point, b: PlacedFlowNode): FlowEdge {
  const end = { x: b.x - ARROW, y: b.y + b.height / 2 };
  const dx = Math.max(24, (end.x - a.x) / 2);
  const path = `M${round(a.x)} ${round(a.y)}C${round(a.x + dx)} ${round(a.y)} ${round(end.x - dx)} ${round(end.y)} ${round(end.x)} ${round(end.y)}`;
  return { from, to, path, arrow: { x: b.x, y: end.y, direction: "right" }, back: false };
}

/** From the bottom of a step down under the flow and up into the bottom of an earlier one. */
function backEdge(link: FlowLinkInput, a: PlacedFlowNode, b: PlacedFlowNode, floor: number): FlowEdge {
  const start = { x: a.x + a.width / 2, y: a.y + a.height };
  const end = { x: b.x + b.width / 2, y: b.y + b.height + ARROW };
  const path = `M${round(start.x)} ${round(start.y)}C${round(start.x)} ${round(floor)} ${round(end.x)} ${round(floor)} ${round(end.x)} ${round(end.y)}`;
  return { from: link.from, to: link.to, path, arrow: { x: end.x, y: b.y + b.height, direction: "up" }, back: true };
}
