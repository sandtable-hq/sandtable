// Pure presentation logic for the ledger screens. It lives in shared/ so it runs and is tested
// under Node: the web app's TypeScript program has no Node types, so tests cannot sit in web/.
// Nothing here touches the DOM or React.

import type { ActiveContract, CollectorState, LedgerEvent, UpdateHeader } from "@sandtable/model";
import type { LedgerCollectorStatus, UnitUpdateResult } from "./routes.ts";

// The UI kit's tones and glyph shapes, by name. shared/ cannot import packages/ui.
export type Tone = "ok" | "busy" | "warn" | "danger" | "neutral" | "attention" | "unknown";
export type Glyph = "dot" | "ring" | "half" | "square" | "triangle" | "cross" | "diamond" | "spinner" | "question";

// How far the data next to a collector can be trusted.
// - current: the index holds everything the node had at its last read.
// - incomplete: the collector is still reading, so the newest updates are missing.
// - behind: up to date with the node, but the node is behind the network.
// - stale: not reading. What is shown is as of the last read, and anything newer is unknown.
export type DataTrust = "current" | "incomplete" | "behind" | "stale";

export interface CollectorPresentation {
  label: string;
  tone: Tone;
  glyph: Glyph;
  meaning: string;
  data: DataTrust;
}

const COLLECTOR_PRESENTATION: Record<CollectorState, CollectorPresentation> = {
  idle: { label: "idle", tone: "neutral", glyph: "ring", meaning: "Not reading yet: the unit is not running.", data: "stale" },
  connecting: { label: "connecting", tone: "busy", glyph: "spinner", meaning: "Connecting to the node.", data: "stale" },
  "catching-up": {
    label: "catching up",
    tone: "busy",
    glyph: "spinner",
    meaning: "Reading the node's history. The newest updates are not in the list yet.",
    data: "incomplete",
  },
  live: { label: "live", tone: "ok", glyph: "dot", meaning: "Up to date with the node.", data: "current" },
  lagging: {
    label: "lagging",
    tone: "warn",
    glyph: "half",
    meaning: "Up to date with the node, but the node is behind the rest of the network on a synchronizer.",
    data: "behind",
  },
  paused: { label: "paused", tone: "neutral", glyph: "square", meaning: "Not reading: the unit is stopped. The list is as of the last read.", data: "stale" },
  offline: {
    label: "offline",
    tone: "unknown",
    glyph: "question",
    meaning: "The node cannot be reached. The list is as of the last read, and anything newer is unknown.",
    data: "stale",
  },
  unauthorized: {
    label: "unauthorized",
    tone: "danger",
    glyph: "cross",
    meaning: "The node refused Sandtable's reader user. Anything newer than the last read is unknown.",
    data: "stale",
  },
  "pruned-gap": {
    label: "pruned gap",
    tone: "attention",
    glyph: "triangle",
    meaning: "The node pruned history before Sandtable read it. Reading what the node still has.",
    data: "incomplete",
  },
  error: {
    label: "error",
    tone: "danger",
    glyph: "cross",
    meaning: "Reading failed. The list is as of the last read, and anything newer is unknown.",
    data: "stale",
  },
};

export function presentCollector(state: CollectorState): CollectorPresentation {
  return COLLECTOR_PRESENTATION[state];
}

// The current collector of a unit, or the newest departed one when the unit was removed.
export function collectorFor(statuses: readonly LedgerCollectorStatus[] | undefined, unit: string): LedgerCollectorStatus | null {
  const mine = (statuses ?? []).filter((status) => status.unit === unit);
  return mine.find((status) => !status.departed) ?? mine[mine.length - 1] ?? null;
}

// Sentences about what the index covers, for the note under an update list.
export function describeCoverage(status: LedgerCollectorStatus): string[] {
  const lines: string[] = [];
  if (status.lastOffset === null) {
    lines.push("Sandtable has not read this unit's updates yet.");
  } else if (status.headerCount === 0) {
    lines.push(`Read up to offset ${status.lastOffset}. No updates so far.`);
  } else {
    const start = status.coverageStartOffset ?? status.lastOffset;
    const older = status.prunedGap
      ? `Older updates, down to offset ${status.prunedGap.toOffset + 1}, are read from the node.`
      : "Older updates are read from the node.";
    lines.push(`The index holds ${count(status.headerCount, "update")} from offset ${start} to ${status.lastOffset}. ${older}`);
  }
  if (status.ledgerEndOffset !== null && status.lastOffset !== null && status.ledgerEndOffset > status.lastOffset && status.state !== "live") {
    lines.push(`The node's ledger end was ${status.ledgerEndOffset} at the last check.`);
  }
  if (status.prunedGap) {
    lines.push(`The node pruned offsets ${status.prunedGap.fromOffset} to ${status.prunedGap.toOffset} before Sandtable read them.`);
  }
  if (status.departed) lines.push("This unit instance was removed. Its updates are kept as they were last read.");
  return lines;
}

// Units whose collector stored something new, or that changed instance, between two status lists.
export function unitsWithNewUpdates(previous: readonly LedgerCollectorStatus[] | undefined, next: readonly LedgerCollectorStatus[]): string[] {
  const before = new Map((previous ?? []).filter((s) => !s.departed).map((s) => [s.unit, s]));
  const changed: string[] = [];
  for (const status of next) {
    if (status.departed) continue;
    const old = before.get(status.unit);
    if (!old || old.instanceId !== status.instanceId || old.lastOffset !== status.lastOffset || old.headerCount !== status.headerCount)
      changed.push(status.unit);
  }
  return changed;
}

// ---------------------------------------------------------------------------------------------
// Transaction trees

export interface EventNode {
  event: LedgerEvent;
  children: EventNode[];
  // Children the update names that are not in this view, such as events a party does not witness.
  hiddenChildren: number;
}

export interface EventTree {
  roots: EventNode[];
  // Child references that point at no event in the view.
  hidden: number;
}

// Builds the tree from the `children` of exercised events. Events no other event names as a child
// are roots, in the order the node returned them. A cycle or a repeated child is shown once.
export function buildEventTree(events: readonly LedgerEvent[]): EventTree {
  const byId = new Map(events.map((event) => [event.eventId, event]));
  const named = new Set<string>();
  for (const event of events)
    if (event.kind === "exercised") for (const child of event.children) if (byId.has(child) && child !== event.eventId) named.add(child);
  const placed = new Set<string>();
  let hidden = 0;
  const grow = (event: LedgerEvent): EventNode => {
    placed.add(event.eventId);
    const node: EventNode = { event, children: [], hiddenChildren: 0 };
    if (event.kind !== "exercised") return node;
    for (const id of event.children) {
      const child = byId.get(id);
      if (!child) {
        node.hiddenChildren += 1;
        hidden += 1;
      } else if (!placed.has(id)) {
        node.children.push(grow(child));
      }
    }
    return node;
  };
  const roots: EventNode[] = [];
  for (const event of events) if (!named.has(event.eventId) && !placed.has(event.eventId)) roots.push(grow(event));
  // Events only reachable through a cycle: show them at the top rather than lose them.
  for (const event of events) if (!placed.has(event.eventId)) roots.push(grow(event));
  return { roots, hidden };
}

export function countEvents(events: readonly LedgerEvent[]): Record<LedgerEvent["kind"], number> {
  const counts = { created: 0, exercised: 0, archived: 0 };
  for (const event of events) counts[event.kind] += 1;
  return counts;
}

// How an event's kind is drawn in a tree: a word, a tone, and a shape, so it never depends on color.
export function presentEventKind(kind: LedgerEvent["kind"]): { label: string; tone: Tone; glyph: Glyph } {
  if (kind === "created") return { label: "created", tone: "ok", glyph: "dot" };
  if (kind === "exercised") return { label: "exercised", tone: "neutral", glyph: "diamond" };
  return { label: "archived", tone: "neutral", glyph: "square" };
}

export function eventTitle(event: LedgerEvent): string {
  const template = templateName(event.templateId);
  switch (event.kind) {
    case "created":
      return `Created ${template}`;
    case "archived":
      return `Archived ${template}`;
    case "exercised":
      return `${event.consuming ? "Exercised" : "Exercised, non-consuming,"} ${event.choice} on ${template}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Names and values

// "<package>:<module>:<entity>" -> "<module>:<entity>". Anything else is returned whole.
export function templateName(templateId: string): string {
  const parts = templateId.split(":");
  return parts.length >= 3 ? parts.slice(-2).join(":") : templateId;
}

export function shortId(id: string, keep = 12): string {
  return id.length <= keep + 1 ? id : `${id.slice(0, keep)}…`;
}

// "alice::1220abcd..." -> "alice::1220abcd…". The hint is what people recognize.
export function shortParty(party: string, keepFingerprint = 8): string {
  const at = party.indexOf("::");
  if (at < 0) return shortId(party, 24);
  const fingerprint = party.slice(at + 2);
  return `${party.slice(0, at)}::${fingerprint.length <= keepFingerprint + 1 ? fingerprint : `${fingerprint.slice(0, keepFingerprint)}…`}`;
}

// How many characters of a party id to keep before the cut, so the hint and the start of the
// fingerprint stay readable: "alice::1220abab…abab". Ids without a hint keep ten.
export function partyIdHead(party: string, fingerprint = 8): number {
  const at = party.indexOf("::");
  return at < 0 ? 10 : at + 2 + fingerprint;
}

export function partyList(parties: readonly string[], max = 3): string {
  if (parties.length === 0) return "none";
  const shown = parties.slice(0, max).map((party) => shortParty(party));
  return parties.length > max ? `${shown.join(", ")} and ${parties.length - max} more` : shown.join(", ");
}

export function templateList(templates: readonly string[], max = 2): string {
  if (templates.length === 0) return "none";
  const shown = templates.slice(0, max).map(templateName);
  return templates.length > max ? `${shown.join(", ")} and ${templates.length - max} more` : shown.join(", ");
}

// Daml values as the JSON Ledger API encodes them, indented. Never throws.
export function formatJson(value: unknown): string {
  if (value === undefined) return "(none)";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

// Filters a page of contracts by text in the template id, contract id, or a stakeholder.
export function filterContracts(contracts: readonly ActiveContract[], text: string): ActiveContract[] {
  const needle = text.trim().toLowerCase();
  if (needle === "") return [...contracts];
  return contracts.filter((contract) =>
    [contract.templateId, contract.contractId, ...contract.signatories, ...contract.observers].some((value) => value.toLowerCase().includes(needle)),
  );
}

export function headerSummary(header: UpdateHeader): string {
  return `${header.kind} at offset ${header.offset}, templates ${templateList(header.templates)}, witnesses ${partyList(header.witnesses)}`;
}

// ---------------------------------------------------------------------------------------------
// Results of looking an update up on the nodes

export interface ResultPresentation {
  tone: Tone;
  glyph: Glyph;
  label: string;
  text: string;
}

export function presentResult(result: UnitUpdateResult, party: string | null): ResultPresentation {
  switch (result.outcome) {
    case "found": {
      const n = result.update.events.length;
      return {
        tone: "ok",
        glyph: "dot",
        label: "found",
        text: party ? `The node returned ${count(n, "event")} for ${shortParty(party)}.` : `The node returned ${count(n, "event")}.`,
      };
    }
    case "not-found":
      // The node's answer, for this view, when it was asked. Not a statement about what reached the
      // participant: a participant that has not caught up, or a fetch-only informee, also answers this.
      return {
        tone: "neutral",
        glyph: "ring",
        label: "not found",
        text: party
          ? `The node has no events of this update for ${shortParty(party)}, as of when it was asked.`
          : "The node has no events of this update for any party it hosts, as of when it was asked.",
      };
    case "unknown":
      return { tone: "unknown", glyph: "question", label: "unknown", text: result.reason };
  }
}

// ---------------------------------------------------------------------------------------------
// Where the screen is. Paths are below the module's base path.

export type LedgerTab = "updates" | "contracts";

export interface LedgerLocation {
  unit: string | null;
  party: string | null;
  tab: LedgerTab;
  updateId: string | null;
}

export const OVERVIEW: LedgerLocation = { unit: null, party: null, tab: "updates", updateId: null };

// The screen's views, one tab each. Updates and active contracts belong to a unit.
export type LedgerView = "overview" | "updates" | "contracts" | "privacy";

export function viewOf(location: LedgerLocation, privacy: boolean): LedgerView {
  if (privacy) return "privacy";
  if (location.unit === null) return "overview";
  return location.tab;
}

// The unit a tab opens when none is chosen yet: the first current one, in the collectors' order.
export function defaultUnit(statuses: readonly LedgerCollectorStatus[] | undefined): string | null {
  return (statuses ?? []).find((status) => !status.departed)?.unit ?? statuses?.[0]?.unit ?? null;
}

// Null when the path is not one of the screen's.
export function parseLocation(rest: string): LedgerLocation | null {
  let parts: string[];
  try {
    parts = rest
      .split("/")
      .filter((part) => part !== "")
      .map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  if (parts.length === 0) return OVERVIEW;
  if (parts[0] !== "units" || !parts[1]) return null;
  const unit = parts[1];
  let party: string | null = null;
  let tail = parts.slice(2);
  if (tail[0] === "parties") {
    if (!tail[1]) return null;
    party = tail[1];
    tail = tail.slice(2);
  }
  if (tail.length === 0) return { unit, party, tab: "updates", updateId: null };
  if (tail.length === 1 && tail[0] === "contracts") return { unit, party, tab: "contracts", updateId: null };
  if (tail.length === 2 && tail[0] === "updates" && tail[1]) return { unit, party, tab: "updates", updateId: tail[1] };
  return null;
}

export function locationPath(location: LedgerLocation): string {
  if (location.unit === null) return "/";
  let path = `/units/${encodeURIComponent(location.unit)}`;
  if (location.party !== null) path += `/parties/${encodeURIComponent(location.party)}`;
  if (location.updateId !== null) return `${path}/updates/${encodeURIComponent(location.updateId)}`;
  return location.tab === "contracts" ? `${path}/contracts` : path;
}

// `before` in the search string of an update list. Null for the newest page.
export function parseBefore(search: string): number | null {
  const value = new URLSearchParams(search).get("before");
  if (value === null || !/^\d+$/.test(value)) return null;
  const before = Number(value);
  return before > 0 ? before : null;
}

export function beforeSearch(before: number | null): string {
  return before === null ? "" : `?before=${before}`;
}

// Cache keys. The newest page of each list has its own prefix, so new updates invalidate only it.
export const ledgerKeys = {
  collectors: "ledger/collectors",
  latestPrefix: (unit: string): string => `ledger/updates-latest/${unit}/`,
  updates: (unit: string, party: string | null, before: number | null): string =>
    before === null ? `ledger/updates-latest/${unit}/${party ?? "*"}` : `ledger/updates/${unit}/${party ?? "*"}/${before}`,
  lookup: (updateId: string, unit: string | null, party: string | null): string => `ledger/lookup/${unit ?? "*"}/${party ?? "*"}/${updateId}`,
  contracts: (unit: string, party: string | null, offset: number | null, pageToken: string | null): string =>
    `ledger/acs/${unit}/${party ?? "*"}/${offset ?? "end"}/${pageToken ?? "first"}`,
  parties: (unit: string): string => `ledger/parties/${unit}`,
  // One entry for the whole matrix: every row is asked again when the selection changes, because a
  // cell is the node's answer at the time of asking.
  privacy: (updateIds: readonly string[]): string => `ledger/privacy/${updateIds.join(" ")}`,
} as const;
