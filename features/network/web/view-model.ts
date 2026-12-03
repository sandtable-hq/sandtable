// Turns the core resources into what the network screen draws, and says which actions a unit offers.
// Pure, so it is tested under Node without a browser.

import {
  ENDPOINT_NAMES,
  PORT_BLOCK_SIZE,
  UNIT_STATUSES,
  type AppFilter,
  type DepartedSnapshot,
  type Endpoint,
  type LayoutName,
  type NetworkChange,
  type NetworkSnapshot,
  type ObservedStatus,
  type Plan,
  type UnitSnapshot,
} from "@sandtable/model";
import type { NetworkViewEdge, NetworkViewGroup, NetworkViewNode } from "@sandtable/ui";
import { joinNames } from "@sandtable/ui/plan";
import { activePlan, pendingPlan } from "./plans.ts";

// ---------------------------------------------------------------------------------------------
// Where the screen is. The module owns /network. Below it:
//   /                     the overview
//   /units/<id>           a unit, with its logs
//   /departed/<instance>  a departed instance
//   /apps/<id>            an app: its validators, parties, users, and DARs
//   /add                  the form that adds validators
// and `?plan=<id>` keeps one plan in view, so a person sees the plan they asked for until they close it.

export type Selection =
  { kind: "overview" } | { kind: "unit"; id: string } | { kind: "departed"; instanceId: string } | { kind: "app"; id: string } | { kind: "add" };

export interface ScreenLocation {
  selection: Selection;
  planId: string | null;
}

function decode(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

export function parseLocation(rest: string, search: string): ScreenLocation {
  const parts = rest.split("/").filter((part) => part !== "");
  const planId = new URLSearchParams(search).get("plan");
  const value = parts[1] === undefined ? null : decode(parts[1]);
  let selection: Selection = { kind: "overview" };
  if (parts.length === 1 && parts[0] === "add") selection = { kind: "add" };
  else if (parts.length === 2 && parts[0] === "units" && value) selection = { kind: "unit", id: value };
  else if (parts.length === 2 && parts[0] === "departed" && value) selection = { kind: "departed", instanceId: value };
  else if (parts.length === 2 && parts[0] === "apps" && value) selection = { kind: "app", id: value };
  return { selection, planId: planId === "" ? null : planId };
}

// The path below the module's base, with its search part: what `navigate` takes after the base.
export function locationPath(location: ScreenLocation): string {
  const { selection } = location;
  const path =
    selection.kind === "unit"
      ? `/units/${encodeURIComponent(selection.id)}`
      : selection.kind === "departed"
        ? `/departed/${encodeURIComponent(selection.instanceId)}`
        : selection.kind === "app"
          ? `/apps/${encodeURIComponent(selection.id)}`
          : selection.kind === "add"
            ? "/add"
            : "";
  return location.planId === null ? path : `${path}?plan=${encodeURIComponent(location.planId)}`;
}

// ---------------------------------------------------------------------------------------------
// Statuses and words

/** The hosts a running plan is restarting right now. */
export function restartingHosts(plan: Plan | null): string[] {
  if (!plan || plan.state !== "running" || !plan.restart) return [];
  const step = plan.steps.find((s) => s.id === plan.restart?.stepId);
  return step?.state === "running" ? [...plan.restart.hosts] : [];
}

/** Units the daemon reports as restarting: their shared processes restart for a plan. */
export function restartingUnits(network: NetworkSnapshot): string[] {
  return network.units.filter((u) => u.activity === "restarting").map((u) => u.id);
}

/**
 * A short word after a unit's status. In the shared layout a stopped validator is parked (PLAN.md
 * section 7.2). A validator taken offline reads as stopped once its node says it is disconnected
 * (model status.ts): "offline". One whose node says it is connected again: "should be offline".
 */
export function unitDetail(unit: UnitSnapshot, layout: LayoutName): string | null {
  if (!unit.inSpec) return "not in spec";
  if (unit.intent === "offline") {
    if (unit.status === "stopped") return "offline";
    return unit.status === "running" || unit.status === "degraded" ? "should be offline" : null;
  }
  if (layout === "shared" && unit.kind === "validator" && unit.intent === "stopped" && unit.status === "stopped") return "parked";
  return null;
}

export function intentLabel(unit: UnitSnapshot, layout: LayoutName): string {
  if (unit.intent === "running") return "running";
  if (unit.intent === "offline") return "offline (disconnected)";
  return layout === "shared" && unit.kind === "validator" ? "stopped (parked)" : "stopped";
}

/** The intent in one word, for a table column, and what it means, for its tooltip. */
export function intentWord(unit: UnitSnapshot, layout: LayoutName): { word: string; meaning: string } {
  if (unit.intent === "running") return { word: "running", meaning: "The spec wants it running." };
  if (unit.intent === "offline") return { word: "offline", meaning: "The spec wants it running, disconnected from its synchronizers." };
  if (layout === "shared" && unit.kind === "validator")
    return { word: "parked", meaning: "The spec wants it stopped. It is left out of the shared processes, and its databases are kept." };
  return { word: "stopped", meaning: "The spec wants it stopped." };
}

export function kindLabel(unit: Pick<UnitSnapshot, "kind">): string {
  return unit.kind === "sv" ? "SV" : unit.kind;
}

/** "20100–20199" */
export function portRange(unit: Pick<UnitSnapshot, "portBase">): string {
  return unit.portBase === null ? "none yet" : `${unit.portBase}–${unit.portBase + PORT_BLOCK_SIZE - 1}`;
}

/** How many units have each status, in the order of `UNIT_STATUSES`. A status outside that list comes last. */
export function statusCounts(units: readonly UnitSnapshot[]): Array<{ status: ObservedStatus; count: number }> {
  const counts = new Map<ObservedStatus, number>();
  for (const unit of units) counts.set(unit.status, (counts.get(unit.status) ?? 0) + 1);
  const order = (status: ObservedStatus) => {
    const index = UNIT_STATUSES.indexOf(status);
    return index === -1 ? UNIT_STATUSES.length : index;
  };
  return [...counts].map(([status, count]) => ({ status, count })).sort((a, b) => order(a.status) - order(b.status) || a.status.localeCompare(b.status));
}

/** True when the status is one the model lists for units. Anything else is a daemon that disagrees with the model. */
export function isUnitStatus(status: ObservedStatus): boolean {
  return UNIT_STATUSES.includes(status);
}

// ---------------------------------------------------------------------------------------------
// The picture

export interface NetworkGraph {
  nodes: NetworkViewNode[];
  edges: NetworkViewEdge[];
  // Each app, drawn around the validators that run it (PLAN.md v6).
  groups: NetworkViewGroup[];
}

const IN_PROGRESS: ReadonlySet<ObservedStatus> = new Set(["creating", "joining"]);

/** The id a departed instance has in the picture and in the address bar. */
export function departedNodeId(departed: Pick<DepartedSnapshot, "instanceId">): string {
  return `departed/${departed.instanceId}`;
}

/**
 * Departed instances that are not also listed as units. A removed unit is listed in `departed`;
 * if the daemon also keeps it in `units` with the status `departed`, it is drawn once, from there.
 */
export function departedOnly(network: NetworkSnapshot): DepartedSnapshot[] {
  const listed = new Set(network.units.map((u) => u.instanceId).filter((id): id is string => id !== null));
  return network.departed.filter((d) => !listed.has(d.instanceId));
}

/** True when a unit with the departed instance's id exists again, as a new instance with a new identity. */
export function isReplaced(network: NetworkSnapshot, departed: DepartedSnapshot): boolean {
  return network.units.some((u) => u.id === departed.id && u.instanceId !== departed.instanceId && u.status !== "departed");
}

/**
 * Nodes and edges for the network view: hubs first, then validators in spec order, then departed
 * instances. Units a plan adds are drawn as pending until the daemon lists them. A unit's activity,
 * such as "restarting", comes from the daemon and is drawn next to its status.
 */
export function buildGraph(network: NetworkSnapshot, plans: readonly Plan[]): NetworkGraph {
  const plan = activePlan(plans) ?? pendingPlan(plans);
  const hub = network.units.find((u) => u.kind === "sv");
  const units = [...network.units].sort((a, b) => rank(a) - rank(b));

  const nodes: NetworkViewNode[] = units.map((unit) => ({
    id: unit.id,
    kind: unit.kind,
    status: unit.status,
    detail: plan?.removes.includes(unit.id) ? "removed by plan" : unitDetail(unit, network.layout),
    activity: unit.activity,
  }));

  const edges: NetworkViewEdge[] = network.links.map((link) => {
    const from = network.units.find((u) => u.id === link.from);
    if (from && IN_PROGRESS.has(from.status)) return { from: link.from, to: link.to, state: "pending" };
    return { from: link.from, to: link.to, state: link.state === "connected" ? "up" : link.state === "disconnected" ? "down" : "unknown" };
  });

  for (const id of plan?.adds ?? []) {
    if (network.units.some((u) => u.id === id)) continue;
    nodes.push({ id, kind: "validator", status: "absent", pending: true, detail: "added by plan" });
    if (hub) edges.push({ from: id, to: hub.id, state: "pending" });
  }

  // Departed instances keep their license on the synchronizer, but no link: they are gone.
  for (const departed of departedOnly(network)) {
    nodes.push({
      id: departedNodeId(departed),
      label: departed.id,
      kind: "validator",
      status: "departed",
      detail: isReplaced(network, departed) ? "old instance" : null,
    });
  }

  const groups: NetworkViewGroup[] = network.apps.map((app) => ({ id: app.id, label: app.title, members: app.validators }));
  return { nodes, edges, groups };
}

// The picture under the app filter (PLAN.md v6, phase A8): the whole network stays, so how the apps
// connect is still seen, and what the filter leaves out is faded: the validators of other apps and
// of no app, and other apps' outlines. The SV and synchronizers are never faded. With no app
// selected, the graph as it is.
export function graphUnderFilter(graph: NetworkGraph, filter: Pick<AppFilter, "selected" | "showsUnit">): NetworkGraph {
  if (filter.selected.length === 0) return graph;
  return {
    nodes: graph.nodes.map((node) => (node.kind !== "validator" || filter.showsUnit(node.label ?? node.id) ? node : { ...node, muted: true })),
    edges: graph.edges,
    groups: graph.groups.map((group) => (filter.selected.includes(group.id) ? group : { ...group, muted: true })),
  };
}

function rank(unit: UnitSnapshot): number {
  return unit.kind === "sv" ? 0 : unit.kind === "synchronizer" ? 1 : 2;
}

// ---------------------------------------------------------------------------------------------
// Endpoints

const ENDPOINT_LABELS: Readonly<Record<string, string>> = {
  [ENDPOINT_NAMES.jsonApi]: "JSON Ledger API",
  [ENDPOINT_NAMES.ledgerApi]: "Ledger API (gRPC)",
  [ENDPOINT_NAMES.adminApi]: "Admin API (gRPC)",
  [ENDPOINT_NAMES.validatorApi]: "Validator app API",
  [ENDPOINT_NAMES.svApi]: "SV app API",
  [ENDPOINT_NAMES.scanApi]: "Scan API",
  // Names the model adds for the SV's synchronizer nodes and web UIs. Written out, so this file does
  // not depend on a model revision that has them.
  "sequencer-public-api": "Sequencer public API",
  "sequencer-admin-api": "Sequencer Admin API (gRPC)",
  "mediator-admin-api": "Mediator Admin API (gRPC)",
  "web-ui": "Web UI",
};

/** A name for people. Endpoint names the model does not list are shown as they are. */
export function endpointLabel(endpoint: Pick<Endpoint, "name">): string {
  return ENDPOINT_LABELS[endpoint.name] ?? endpoint.name;
}

/** Endpoints anyone on this machine can call without a token. */
export function openEndpoints(units: readonly UnitSnapshot[]): Array<{ unit: string; endpoint: Endpoint }> {
  return units.flatMap((unit) => unit.endpoints.filter((e) => e.auth === "none").map((endpoint) => ({ unit: unit.id, endpoint })));
}

/**
 * One sentence about the endpoints that answer without a token, grouped by endpoint:
 * "4 endpoints answer without a token: Admin API (gRPC) on every unit." Empty when there are none.
 */
export function describeOpenEndpoints(units: readonly UnitSnapshot[]): string {
  const open = openEndpoints(units);
  if (open.length === 0) return "";
  const byLabel = new Map<string, string[]>();
  for (const { unit, endpoint } of open) byLabel.set(endpointLabel(endpoint), [...(byLabel.get(endpointLabel(endpoint)) ?? []), unit]);
  const parts = [...byLabel].map(([label, on]) => `${label} on ${on.length === units.length ? "every unit" : joinNames(on)}`);
  const noun = open.length === 1 ? "endpoint answers" : "endpoints answer";
  return `${open.length} ${noun} without a token: ${joinNames(parts)}.`;
}

// ---------------------------------------------------------------------------------------------
// Actions on a unit

export type UnitActionName = "park" | "resume" | "offline" | "online" | "remove";

export interface UnitAction {
  name: UnitActionName;
  label: string;
  // Null when the action can be asked for now. Otherwise why not.
  blocked: string | null;
}

/**
 * The actions a unit offers, and why one cannot be asked for right now. Validators in the spec are
 * parked or brought back, taken offline or brought online, and removed. The SV is none of these. A
 * unit out of the spec is removed by a plan from the spec, not by a change. A validator that should
 * be offline but whose node says it is connected again, or cannot say, is offered to be taken
 * offline again.
 */
export function unitActions(unit: UnitSnapshot, plans: readonly Plan[]): UnitAction[] {
  if (unit.kind !== "validator" || !unit.inSpec || unit.status === "departed") return [];
  const running = activePlan(plans);
  const busy = running ? `Plan “${running.title}” is running. Try again when it is done.` : null;
  const removing = plans.find((p) => (p.state === "awaiting-approval" || p.state === "running") && p.removes.includes(unit.id));
  const inRemoval = removing ? `Plan “${removing.title}” removes ${unit.id}.` : null;
  const created = unit.instanceId !== null;
  const notCreated = created ? null : `${unit.id} has not been created yet.`;
  const actions: UnitAction[] = [];
  if (unit.intent === "running") {
    actions.push({ name: "park", label: "Park", blocked: busy ?? inRemoval ?? notCreated });
    actions.push({ name: "offline", label: "Take offline", blocked: busy ?? inRemoval ?? notCreated });
  } else if (unit.intent === "offline") {
    actions.push({ name: "park", label: "Park", blocked: busy ?? inRemoval });
    actions.push({ name: "online", label: "Bring online", blocked: busy ?? inRemoval });
    if (unit.status !== "stopped") actions.push({ name: "offline", label: "Take offline again", blocked: busy ?? inRemoval });
  } else {
    actions.push({ name: "resume", label: "Bring back", blocked: busy ?? inRemoval });
  }
  actions.push({ name: "remove", label: "Remove", blocked: busy ?? inRemoval });
  return actions;
}

/** What the dialog for a unit's action asks for, and says around it. */
export interface UnitActionRequest {
  change: NetworkChange;
  title: string;
  // Finishes "The daemon refused ...", as in "taking bank-a offline".
  what: string;
  // The heading over what the action interrupts.
  interruptsTitle: string;
  confirmLabel: string;
  // What happens once it is asked for.
  next: string;
}

export function unitActionRequest(action: UnitActionName, unit: Pick<UnitSnapshot, "id">): UnitActionRequest {
  const id = unit.id;
  const waits = "Nothing runs until you approve the plan, which lists every step and what it";
  switch (action) {
    case "park":
      return {
        change: { op: "set-intent", id, intent: "stopped" },
        title: `Park ${id}?`,
        what: `parking ${id}`,
        interruptsTitle: "Interrupts every node in the shared processes",
        confirmLabel: "Make the plan",
        next: `This makes a plan. ${waits} interrupts.`,
      };
    case "resume":
      return {
        change: { op: "set-intent", id, intent: "running" },
        title: `Bring back ${id}?`,
        what: `bringing back ${id}`,
        interruptsTitle: "Interrupts every node in the shared processes",
        confirmLabel: "Make the plan",
        next: `This makes a plan. ${waits} interrupts.`,
      };
    case "offline":
      return {
        change: { op: "set-intent", id, intent: "offline" },
        title: `Take ${id} offline?`,
        what: `taking ${id} offline`,
        interruptsTitle: `Interrupts ${id}, and only ${id}`,
        confirmLabel: "Take it offline",
        next: "Nothing restarts and every step is safe, so the plan runs as soon as it is made. Sandtable keeps it offline across restarts of the daemon and of the shared processes.",
      };
    case "online":
      return {
        change: { op: "set-intent", id, intent: "running" },
        title: `Bring ${id} online?`,
        what: `bringing ${id} online`,
        interruptsTitle: "Interrupts nothing",
        confirmLabel: "Bring it online",
        next: "Nothing restarts and every step is safe, so the plan runs as soon as it is made.",
      };
    case "remove":
      return {
        change: { op: "remove-unit", id },
        title: `Remove ${id}?`,
        what: `removing ${id}`,
        interruptsTitle: "Interrupts every node in the shared processes",
        confirmLabel: "Make the plan",
        next: `This removes ${id} from sandtable.json and makes a plan. ${waits} deletes.`,
      };
  }
}

/** The plans waiting or running that add or remove the unit. */
export function plansTouching(unitId: string, plans: readonly Plan[]): Array<{ plan: Plan; what: "adds" | "removes" }> {
  return plans
    .filter((p) => p.state === "awaiting-approval" || p.state === "running")
    .flatMap((plan) => [
      ...(plan.adds.includes(unitId) ? [{ plan, what: "adds" as const }] : []),
      ...(plan.removes.includes(unitId) ? [{ plan, what: "removes" as const }] : []),
    ]);
}

/** The spec on disk is not what the network was last brought to, and no plan is waiting or running for it. */
export function specAhead(network: NetworkSnapshot, plans: readonly Plan[]): boolean {
  if (network.appliedSpecRevision === network.specRevision) return false;
  return !plans.some((p) => p.specRevision === network.specRevision && (p.state === "awaiting-approval" || p.state === "running"));
}
