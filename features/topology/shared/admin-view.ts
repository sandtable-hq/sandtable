// Pure functions over the M3 topology responses: ids, filters the server applies to CLI queries and
// the web app to its fields, and the words the screens show. No Node or browser imports.

import { TOPOLOGY_MAPPING_KINDS, type TopologyMappingContent, type TopologyMappingKind } from "@sandtable/model";
import type { AdminTopology, MemberRow, Propagation, TimelineEntry, TopologyMembers, TopologyStore, TopologyTimeline } from "./admin-types.ts";
import { joinWords, shortId, type Presentation } from "./view.ts";

// ---------------------------------------------------------------------------------------------
// Ids

// Topology names a participant by its uid, "<name>::<namespace>". A member id adds a three-letter
// prefix, such as "PAR::"; some participant ids carry it too. This drops it, so ids from the Ledger
// API, the network snapshot, and the Admin API compare equal.
export function uidOf(id: string): string {
  return /^(PAR|MED|SEQ)::/.test(id) ? id.slice(5) : id;
}

// A physical synchronizer id is the logical id followed by "::<protocol version>-<serial>". This
// returns the logical id, so a store named either way is one store. The suffix's form is read from
// the protos' comments and not confirmed on a node; an id without it is returned unchanged.
export function logicalSynchronizerId(id: string): string {
  return id.replace(/::\d+-\d+$/, "");
}

// The namespace of a uid: the part after its last "::".
export function namespaceOf(uid: string): string {
  const at = uid.lastIndexOf("::");
  return at === -1 ? uid : uid.slice(at + 2);
}

// ---------------------------------------------------------------------------------------------
// Words

export const MAPPING_LABELS: Record<TopologyMappingKind, string> = {
  "namespace-delegation": "Namespace delegation",
  "owner-to-key": "Owner to key",
  "synchronizer-trust-certificate": "Trust certificate",
  "vetted-packages": "Vetted packages",
  "party-to-participant": "Party to participant",
  "mediator-state": "Mediators",
  "sequencer-state": "Sequencers",
  "synchronizer-parameters": "Synchronizer parameters",
};

export function isMappingKind(value: string): value is TopologyMappingKind {
  return (TOPOLOGY_MAPPING_KINDS as readonly string[]).includes(value);
}

// What a mapping says, in one line.
export function describeMapping(content: TopologyMappingContent): string {
  switch (content.kind) {
    case "namespace-delegation": {
      const scope =
        content.restriction.kind === "all"
          ? "every mapping"
          : content.restriction.kind === "all-but-namespace-delegations"
            ? "every mapping but namespace delegations"
            : content.restriction.mappings.map((code) => code.toLowerCase().replaceAll("_", " ")).join(", ");
      return `Key ${content.target.digest.slice(0, 8)}… may sign ${scope} in namespace ${shortId(content.namespace, 12)}`;
    }
    case "owner-to-key":
      return `${shortId(content.member)} has ${content.keys.length === 1 ? "1 key" : `${content.keys.length} keys`}: ${content.keys.map((key) => key.purpose).join(", ")}`;
    case "synchronizer-trust-certificate":
      return `${shortId(content.participant)} trusts ${shortId(content.synchronizerId)}${content.featureFlags.length > 0 ? ` (${content.featureFlags.join(", ")})` : ""}`;
    case "vetted-packages":
      return `${shortId(content.participant)} vets ${content.packages.length === 1 ? "1 package" : `${content.packages.length} packages`}`;
    case "party-to-participant":
      return `${shortId(content.party)} on ${content.participants.map((p) => `${shortId(p.participant)} (${p.permission}${p.state === "active" ? "" : `, ${p.state}`})`).join(", ") || "no participant"}, threshold ${content.threshold}`;
    case "mediator-state":
      return `Mediator group ${content.group}: ${content.active.length} active, ${content.observers.length} observing, threshold ${content.threshold}`;
    case "sequencer-state":
      return `${content.active.length} active sequencers, ${content.observers.length} observing, threshold ${content.threshold}`;
    case "synchronizer-parameters": {
      const traffic = content.traffic;
      if (traffic === null) return "No traffic control";
      const free = `${traffic.maxBaseTrafficAmount.toLocaleString("en-US")} bytes free per ${traffic.baseAccumulationSeconds} s`;
      const extras = [
        `factor ${traffic.readVsWriteScalingFactor}`,
        `base event cost ${traffic.baseEventCost}`,
        ...(traffic.freeConfirmationResponses ? ["confirmation responses free"] : []),
        ...(traffic.enforceRateLimiting ? [] : ["not enforced"]),
      ];
      return `Traffic: ${free}, ${extras.join(", ")}`;
    }
  }
}

// "attention": some readers of the store do not hold it yet, which is what propagation looks like.
export type PropagationPresentation = Presentation<"ok" | "attention" | "unknown", "dot" | "half" | "question">;

// Where a row stands on the readers of its store. Positive evidence only: "on every node" needs
// every reader of the store to have been read.
export function presentPropagation(row: Propagation, label: (reader: string) => string = (reader) => reader): PropagationPresentation {
  const names = (readers: readonly string[]): string => joinWords(readers.map(label));
  const seen = row.seenBy.length > 0 ? `On ${names(row.seenBy)}.` : "";
  const missing = row.missingAt.length > 0 ? ` Not on ${names(row.missingAt)}, whose store was read.` : "";
  const unknown = row.unknownAt.length > 0 ? ` Unknown on ${names(row.unknownAt)}, which could not be read.` : "";
  const title = `${seen}${missing}${unknown}`.trim();
  if (row.unknownAt.length > 0)
    return {
      label: row.missingAt.length > 0 ? `${row.missingAt.length} missing, ${row.unknownAt.length} unknown` : `${row.unknownAt.length} unknown`,
      tone: "unknown",
      glyph: "question",
      title,
    };
  if (row.missingAt.length > 0) return { label: `missing on ${row.missingAt.length}`, tone: "attention", glyph: "half", title };
  return { label: row.seenBy.length === 1 ? "on its node" : `on all ${row.seenBy.length}`, tone: "ok", glyph: "dot", title };
}

export function storeLabel(store: TopologyStore | undefined, key: string): string {
  return store?.label ?? key;
}

// ---------------------------------------------------------------------------------------------
// Filters

export interface TimelineFilter {
  // A store key. Empty: every store.
  store?: string | undefined;
  mapping?: string | undefined;
  // Entries that name this unit.
  unit?: string | undefined;
  // Matches the mapping key or the description, ignoring case.
  text?: string | undefined;
  // The newest this many, after the other filters.
  limit?: number | undefined;
}

export function filterTimelineEntries(entries: readonly TimelineEntry[], filter: TimelineFilter): TimelineEntry[] {
  const text = (filter.text ?? "").trim().toLowerCase();
  const matched = entries.filter((entry) => {
    if (filter.store !== undefined && filter.store !== "" && entry.store !== filter.store) return false;
    if (filter.mapping !== undefined && filter.mapping !== "" && entry.mapping !== filter.mapping) return false;
    if (filter.unit !== undefined && filter.unit !== "" && !entry.units.includes(filter.unit)) return false;
    return text === "" || entry.key.toLowerCase().includes(text) || describeMapping(entry.content).toLowerCase().includes(text);
  });
  return filter.limit !== undefined && filter.limit >= 0 ? matched.slice(0, filter.limit) : matched;
}

export function filterTimeline(timeline: TopologyTimeline, filter: TimelineFilter): TopologyTimeline {
  return { ...timeline, entries: filterTimelineEntries(timeline.entries, filter) };
}

export function filterMembers(members: TopologyMembers, filter: { synchronizer?: string | undefined }): TopologyMembers {
  const wanted = filter.synchronizer ?? "";
  if (wanted === "") return members;
  return { ...members, synchronizers: members.synchronizers.filter((entry) => entry.synchronizerId === wanted || entry.synchronizerId.startsWith(wanted)) };
}

// A limit from a query string: a whole number, or undefined.
export function parseLimit(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : undefined;
}

export function memberLabel(row: MemberRow): string {
  if (row.unit !== null) return row.origin === "departed" ? `${row.unit} (departed)` : row.unit;
  return shortId(row.member);
}

// ---------------------------------------------------------------------------------------------
// The event topic

export function isAdminTopology(data: unknown): data is AdminTopology {
  if (typeof data !== "object" || data === null) return false;
  const { members, timeline } = data as { members?: unknown; timeline?: unknown };
  if (typeof members !== "object" || members === null || typeof timeline !== "object" || timeline === null) return false;
  const m = members as Partial<TopologyMembers>;
  const t = timeline as Partial<TopologyTimeline>;
  return Array.isArray(m.synchronizers) && Array.isArray(m.readers) && Array.isArray(t.entries) && Array.isArray(t.stores);
}
