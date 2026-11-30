// Turns the core resources into what the network screen draws. Pure.

import type { NetworkViewEdge, NetworkViewNode } from "@canton-workbench/ui";
import type { Approval, LayoutName, NetworkSnapshot, Plan, UnitSnapshot } from "../../provisional-contracts.ts";

/** The oldest plan that waits for approval. One plan at a time in the first release. */
export function pendingPlan(plans: readonly Plan[]): Plan | null {
  const waiting = plans.filter((p) => p.state === "awaiting-approval");
  waiting.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return waiting[0] ?? null;
}

/** The plan that is running, if any. Each network has one operation queue. */
export function activePlan(plans: readonly Plan[]): Plan | null {
  return plans.find((p) => p.state === "running") ?? null;
}

/** The hosts a running plan is restarting right now. */
export function restartingHosts(plan: Plan | null): string[] {
  if (!plan || plan.state !== "running" || !plan.restart) return [];
  const step = plan.steps.find((s) => s.id === plan.restart?.stepId);
  return step?.state === "running" ? [...plan.restart.hosts] : [];
}

/** A short word after a unit's status. In the shared layout a stopped validator is parked (PLAN.md section 7.2). */
export function unitDetail(unit: UnitSnapshot, layout: LayoutName): string | null {
  if (!unit.inSpec) return "not in spec";
  if (layout === "shared" && unit.kind === "validator" && unit.intent === "stopped" && unit.status === "stopped") {
    return "parked";
  }
  return null;
}

export function intentLabel(unit: UnitSnapshot, layout: LayoutName): string {
  if (unit.intent === "running") return "running";
  return layout === "shared" && unit.kind === "validator" ? "stopped (parked)" : "stopped";
}

export interface NetworkGraph {
  nodes: NetworkViewNode[];
  edges: NetworkViewEdge[];
}

const IN_PROGRESS = new Set(["creating", "joining"]);

/**
 * Nodes and edges for the network view: hubs first, then validators in spec
 * order. Units a plan adds are drawn as pending until they exist, and units
 * in a host that is restarting say so.
 */
export function buildGraph(network: NetworkSnapshot, plans: readonly Plan[]): NetworkGraph {
  const plan = activePlan(plans) ?? pendingPlan(plans);
  const restarting = new Set(restartingHosts(activePlan(plans)));
  const hub = network.units.find((u) => u.kind === "sv");
  const units = [...network.units].sort((a, b) => rank(a) - rank(b));

  const nodes: NetworkViewNode[] = units.map((unit) => {
    const isRestarting = unit.hosts.some((h) => restarting.has(h)) && !IN_PROGRESS.has(unit.status);
    const removed = plan?.removes.includes(unit.id) ?? false;
    return {
      id: unit.id,
      kind: unit.kind,
      status: unit.status,
      detail: removed ? "removed by plan" : unitDetail(unit, network.layout),
      activity: isRestarting ? "restarting" : null,
    };
  });

  const edges: NetworkViewEdge[] = network.links.map((link) => {
    const from = network.units.find((u) => u.id === link.from);
    if (from && IN_PROGRESS.has(from.status)) return { from: link.from, to: link.to, state: "pending" };
    return {
      from: link.from,
      to: link.to,
      state: link.state === "connected" ? "up" : link.state === "disconnected" ? "down" : "unknown",
    };
  });

  for (const id of plan?.adds ?? []) {
    if (network.units.some((u) => u.id === id)) continue;
    nodes.push({ id, kind: "validator", status: "absent", pending: true, detail: "added by plan" });
    if (hub) edges.push({ from: id, to: hub.id, state: "pending" });
  }

  return { nodes, edges };
}

function rank(unit: UnitSnapshot): number {
  return unit.kind === "sv" ? 0 : unit.kind === "synchronizer" ? 1 : 2;
}

/** The approval for every step of the plan that waits for one, for the plan's spec revision. */
export function approvalFor(plan: Plan): Approval {
  return {
    specRevision: plan.specRevision,
    steps: plan.steps.filter((s) => s.state === "awaiting-approval").map((s) => s.id),
  };
}

/** "20100–20199" */
export function portRange(unit: UnitSnapshot): string {
  return unit.portBase === null ? "none yet" : `${unit.portBase}–${unit.portBase + 99}`;
}

/** Plans that changed state between two lists, for notifications. */
export function planTransitions(before: readonly Plan[], after: readonly Plan[]): Array<{ plan: Plan; from: Plan["state"] | null }> {
  const previous = new Map(before.map((p) => [p.id, p.state]));
  return after.filter((p) => previous.get(p.id) !== p.state).map((plan) => ({ plan, from: previous.get(plan.id) ?? null }));
}
