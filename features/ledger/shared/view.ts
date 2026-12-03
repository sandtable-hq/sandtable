// Pure presentation logic for the ledger screens. It lives in shared/ so it runs and is tested
// under Node: the web app's TypeScript program has no Node types, so tests cannot sit in web/.
// Nothing here touches the DOM or React.

import type { ActiveContract, AppFilter, CollectorState, LedgerEvent, LedgerUpdate, UpdateHeader, UpdateKind } from "@sandtable/model";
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
  idle: { label: "idle", tone: "neutral", glyph: "ring", meaning: "Not reading yet because the unit is not running.", data: "stale" },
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
  paused: {
    label: "paused",
    tone: "neutral",
    glyph: "square",
    meaning: "Not reading because the unit is stopped. The list is as of the last read.",
    data: "stale",
  },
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

// The screen's paths, below the module's base path (contract section 1 of phase A3):
//
//   /units/<unit>[/parties/<party>]                          updates, newest first; ?after=, ?before=
//   /units/<unit>[/parties/<party>]/updates/<updateId>       one transaction's tree
//   /units/<unit>[/parties/<party>]/updates/latest           the newest update after ?after=
//   /units/<unit>[/parties/<party>]/updates/<id>/lineage    the transactions around it
//   /units/<unit>[/parties/<party>]/contracts                active contracts; ?template=
//   /units/<unit>[/parties/<party>]/contracts/<contractId>   one contract's lifecycle
//   /live                                                    updates as they happen; ?unit=&party=&template=
//   /privacy                                                 who saw what; ?update=
//
// <party> is an alias from the spec's seed, such as "alice", or a party id.

export type LedgerTab = "updates" | "contracts";

// The update id segment that stands for the newest update after an offset.
export const LATEST = "latest";

export interface LedgerLocation {
  unit: string | null;
  party: string | null;
  tab: LedgerTab;
  // An update's id, or LATEST.
  updateId: string | null;
  // The lineage of the update, rather than its tree.
  lineage: boolean;
  contractId: string | null;
}

export const OVERVIEW: LedgerLocation = { unit: null, party: null, tab: "updates", updateId: null, lineage: false, contractId: null };

// A location in a unit, with the parts not given left empty.
export function unitLocation(unit: string, rest: Partial<Omit<LedgerLocation, "unit">> = {}): LedgerLocation {
  return { ...OVERVIEW, unit, ...rest };
}

// The screen's views, one tab each. Updates and active contracts belong to a unit.
export type LedgerView = "overview" | "updates" | "contracts" | "live" | "privacy";

export function viewOf(location: LedgerLocation, special: "privacy" | "live" | null): LedgerView {
  if (special !== null) return special;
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
  const at = (rest: Partial<LedgerLocation>): LedgerLocation => ({ ...OVERVIEW, unit, party, ...rest });
  if (tail.length === 0) return at({});
  if (tail[0] === "contracts") {
    if (tail.length === 1) return at({ tab: "contracts" });
    if (tail.length === 2 && tail[1]) return at({ tab: "contracts", contractId: tail[1] });
    return null;
  }
  if (tail[0] === "updates" && tail[1]) {
    if (tail.length === 2) return at({ updateId: tail[1] });
    if (tail.length === 3 && tail[2] === "lineage" && tail[1] !== LATEST) return at({ updateId: tail[1], lineage: true });
  }
  return null;
}

export function locationPath(location: LedgerLocation): string {
  if (location.unit === null) return "/";
  let path = `/units/${encodeURIComponent(location.unit)}`;
  if (location.party !== null) path += `/parties/${encodeURIComponent(location.party)}`;
  if (location.contractId !== null) return `${path}/contracts/${encodeURIComponent(location.contractId)}`;
  if (location.updateId !== null) return `${path}/updates/${encodeURIComponent(location.updateId)}${location.lineage ? "/lineage" : ""}`;
  return location.tab === "contracts" ? `${path}/contracts` : path;
}

function offsetParam(search: string, name: string, min: number): number | null {
  const value = new URLSearchParams(search).get(name);
  if (value === null || !/^\d+$/.test(value)) return null;
  const offset = Number(value);
  return Number.isSafeInteger(offset) && offset >= min ? offset : null;
}

// A full path for a link: the module's base, the location, and a search string.
export function ledgerHref(base: string, location: LedgerLocation, search = ""): string {
  const path = locationPath(location);
  return `${base}${path === "/" ? "" : path}${search}`;
}

// `before` in the search string of an update list. Null for the newest page.
export function parseBefore(search: string): number | null {
  return offsetParam(search, "before", 1);
}

// `after` in the search string of an update list or of `updates/latest`. Null for no lower bound.
export function parseAfter(search: string): number | null {
  return offsetParam(search, "after", 0);
}

// The search string of an update list: `after` first, as a guide writes it, and `automation=show`
// when the list shows network automation.
export function listSearch(page: { before?: number | null; after?: number | null; showAutomation?: boolean }): string {
  const params = new URLSearchParams();
  if (page.after !== null && page.after !== undefined) params.set("after", String(page.after));
  if (page.before !== null && page.before !== undefined) params.set("before", String(page.before));
  if (page.showAutomation === true) params.set("automation", "show");
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

// Network automation (automation.ts) is hidden from a whole validator's list and from the live view
// unless the search string says `automation=show`.
export function parseShowAutomation(search: string): boolean {
  return new URLSearchParams(search).get("automation") === "show";
}

// Whether a list hides network automation: only for the whole validator, since a party's list shows
// what that party chose to see.
export function hidesAutomation(party: string | null, showAutomation: boolean): boolean {
  return party === null && !showAutomation;
}

// The words for what a list hid: "12 network automation updates hidden".
export function describeHidden(hidden: number): string {
  return hidden === 0 ? "No network automation hidden" : `${count(hidden, "network automation update")} hidden`;
}

export function beforeSearch(before: number | null): string {
  return listSearch({ before });
}

// `template` in the search string of the active contracts. Null when absent or empty.
export function parseTemplateParam(search: string): string | null {
  const value = new URLSearchParams(search).get("template")?.trim();
  return value === undefined || value === "" ? null : value;
}

export function templateSearch(template: string | null): string {
  return template === null ? "" : `?${new URLSearchParams({ template }).toString()}`;
}

// The live view's filters, from its search string.
export interface LiveFilter {
  unit: string | null;
  party: string | null;
  template: string | null;
  // `automation=show`: network automation is listed too.
  showAutomation: boolean;
  // `workflow=<app>/<id>` and `step=<id>`: only the updates of a workflow, or of one of its steps.
  workflow: string | null;
  step: string | null;
}

export const LIVE_PATH = "/live";

export function isLivePath(rest: string): boolean {
  return rest.replace(/\/+$/, "") === LIVE_PATH;
}

export function parseLiveFilter(search: string): LiveFilter {
  const params = new URLSearchParams(search);
  const read = (name: string): string | null => {
    const value = params.get(name)?.trim();
    return value === undefined || value === "" ? null : value;
  };
  const workflow = read("workflow");
  return {
    unit: read("unit"),
    party: read("party"),
    template: read("template"),
    showAutomation: params.get("automation") === "show",
    workflow,
    step: workflow === null ? null : read("step"),
  };
}

export function liveSearch(filter: LiveFilter): string {
  const params = new URLSearchParams();
  if (filter.unit !== null) params.set("unit", filter.unit);
  if (filter.party !== null) params.set("party", filter.party);
  if (filter.template !== null) params.set("template", filter.template);
  if (filter.showAutomation) params.set("automation", "show");
  if (filter.workflow !== null) params.set("workflow", filter.workflow);
  if (filter.workflow !== null && filter.step !== null) params.set("step", filter.step);
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

// Cache keys. Everything that changes when a unit stores new updates is under the unit's
// `latestPrefix`, so the collectors' events mark it stale and an open view reads it again: the
// newest page of each list, `updates/latest`, a contract's lifecycle, and a lineage.
export const ledgerKeys = {
  collectors: "ledger/collectors",
  latestPrefix: (unit: string): string => `ledger/updates-latest/${unit}/`,
  updates: (unit: string, party: string | null, before: number | null, after: number | null = null, hideAutomation = false): string =>
    before === null
      ? `ledger/updates-latest/${unit}/${party ?? "*"}${after === null ? "" : `/after/${after}`}${hideAutomation ? "/no-automation" : ""}`
      : `ledger/updates/${unit}/${party ?? "*"}/${before}${after === null ? "" : `/after/${after}`}${hideAutomation ? "/no-automation" : ""}`,
  latest: (unit: string, party: string | null, after: number | null): string => `ledger/updates-latest/${unit}/latest/${party ?? "*"}/${after ?? "start"}`,
  lookup: (updateId: string, unit: string | null, party: string | null): string => `ledger/lookup/${unit ?? "*"}/${party ?? "*"}/${updateId}`,
  contracts: (unit: string, party: string | null, offset: number | null, pageToken: string | null, template: string | null = null): string =>
    `ledger/acs/${unit}/${party ?? "*"}/${template ?? "*"}/${offset ?? "end"}/${pageToken ?? "first"}`,
  contract: (unit: string, party: string | null, contractId: string, template: string | null): string =>
    `ledger/updates-latest/${unit}/contract/${party ?? "*"}/${template ?? "*"}/${contractId}`,
  lineage: (unit: string, party: string | null, updateId: string): string => `ledger/updates-latest/${unit}/lineage/${party ?? "*"}/${updateId}`,
  templateTypes: (templateId: string): string => `ledger/types/${templateId}`,
  live: (filter: LiveFilter): string =>
    `ledger/live/${filter.unit ?? "*"}/${filter.party ?? "*"}/${filter.template ?? "*"}${filter.showAutomation ? "/with-automation" : ""}/${filter.workflow ?? "*"}/${filter.step ?? "*"}`,
  env: "ledger/env",
  parties: (unit: string): string => `ledger/parties/${unit}`,
  // One entry for the whole matrix: every row is asked again when the selection changes, because a
  // cell is the node's answer at the time of asking.
  privacy: (updateIds: readonly string[]): string => `ledger/privacy/${updateIds.join(" ")}`,
} as const;

// ---------------------------------------------------------------------------------------------
// Apps (PLAN.md v6, phase A8)

// Every party an update names: its witnesses and, per event, the signatories, observers, acting
// parties, and witnesses. A participant's view lists as witnesses only the parties it hosts, so the
// stakeholders are what show that a settlement on the DEX's validator also involves the registry.
export function partiesOfUpdate(update: Pick<LedgerUpdate, "header" | "events">): string[] {
  const parties = new Set(update.header.witnesses);
  for (const event of update.events) {
    for (const party of event.witnesses) parties.add(party);
    if (event.kind === "created") for (const party of [...event.signatories, ...event.observers]) parties.add(party);
    if (event.kind === "exercised") for (const party of event.actingParties) parties.add(party);
  }
  return [...parties];
}

// The apps an update belongs to (model apps.ts): those whose validators it was seen on, and those
// whose parties it names. Two or more: it is between them. A topology update, such as a party's
// hosting, reaches every participant, so only the parties it names say whose it is.
export function appsOfUpdate(
  filter: Pick<AppFilter, "appsOf">,
  seen: {
    units: readonly string[];
    parties?: readonly string[];
    updates?: readonly Pick<LedgerUpdate, "header" | "events">[];
    kind?: UpdateKind;
  },
): string[] {
  const topology = seen.kind === "topology" || (seen.updates ?? []).some((update) => update.header.kind === "topology");
  return filter.appsOf({ units: topology ? [] : seen.units, parties: [...(seen.parties ?? []), ...(seen.updates ?? []).flatMap(partiesOfUpdate)] });
}

// The words for an update's apps: "DEX", or "between Token registry and DEX". Null for none.
export function describeApps(apps: readonly string[], titleOf: (id: string) => string): string | null {
  const titles = apps.map(titleOf);
  if (titles.length === 0) return null;
  if (titles.length === 1) return titles[0] ?? null;
  return `between ${titles.slice(0, -1).join(", ")} and ${titles.at(-1) ?? ""}`;
}
