// Turns what was read through the Admin API into the two M3 views: synchronizer members and the
// transaction timeline. Pure, so every rule about unknown versus missing is tested without nodes.
//
// A synchronizer's store is one store however many nodes hold it. For each row the derivation says
// which of those nodes hold it, which read that store and kind and do not, and which could not be
// read. A node whose stores could not be listed counts as unknown for every synchronizer store,
// because whether it holds them is not known.

import { topologyStoreKey, type TopologyMappingContent, type TopologyMappingKind, type TopologyStoreRef, type TopologyTransaction } from "@sandtable/model";
import {
  logicalSynchronizerId,
  namespaceOf,
  uidOf,
  type AdminReader,
  type AdminTopology,
  type ListFailure,
  type MemberRole,
  type MemberRow,
  type Propagation,
  type ReadOutcome,
  type SynchronizerMembers,
  type TimelineEntry,
  type TopologyMembers,
  type TopologyStore,
  type TopologyTimeline,
} from "../shared/index.ts";
import type { AdminReading, ListReading, ReaderReading } from "./admin-read.ts";

const OK: ReadOutcome = { state: "ok", detail: null };

// The view's key for a store a reader listed: synchronizer stores by logical id, authorized stores
// by their reader.
export function storeKeyOf(store: TopologyStoreRef, reader: string): string {
  if (store.kind === "synchronizer") return `synchronizer:${logicalSynchronizerId(store.synchronizerId)}`;
  if (store.kind === "authorized") return `authorized:${reader}`;
  return `${topologyStoreKey(store)}:${reader}`;
}

function readerLabel(reader: ReaderReading): string {
  return reader.node === "participant" ? reader.unit : `${reader.unit} ${reader.node}`;
}

// Participant uids, without any "PAR::" prefix, to this network's units and departed units.
interface UnitIndex {
  unitOf(uid: string): { unit: string; origin: "unit" | "departed" } | null;
  byNamespace(namespace: string): string[];
}

function unitIndex(reading: AdminReading): UnitIndex {
  const units = new Map<string, { unit: string; origin: "unit" | "departed" }>();
  const namespaces = new Map<string, string[]>();
  for (const unit of reading.network.units) {
    if (unit.participantId === null) continue;
    const uid = uidOf(unit.participantId);
    units.set(uid, { unit: unit.id, origin: "unit" });
    namespaces.set(namespaceOf(uid), [...(namespaces.get(namespaceOf(uid)) ?? []), unit.id]);
  }
  for (const departed of reading.network.departed) {
    if (departed.participantId === null) continue;
    const uid = uidOf(departed.participantId);
    if (!units.has(uid)) units.set(uid, { unit: departed.id, origin: "departed" });
  }
  return { unitOf: (uid) => units.get(uidOf(uid)) ?? null, byNamespace: (namespace) => namespaces.get(namespace) ?? [] };
}

// This network's units a mapping names, in network order.
function unitsNamed(content: TopologyMappingContent, index: UnitIndex, order: readonly string[]): string[] {
  const named = new Set<string>();
  const add = (uid: string): void => {
    const found = index.unitOf(uid);
    if (found?.origin === "unit") named.add(found.unit);
  };
  switch (content.kind) {
    case "synchronizer-trust-certificate":
    case "vetted-packages":
      add(content.participant);
      break;
    case "owner-to-key":
      add(content.member);
      break;
    case "party-to-participant":
      for (const entry of content.participants) add(entry.participant);
      break;
    case "namespace-delegation":
      for (const unit of index.byNamespace(content.namespace)) named.add(unit);
      break;
    case "mediator-state":
    case "sequencer-state":
      break;
  }
  return order.filter((unit) => named.has(unit));
}

interface Context {
  readers: AdminReader[];
  stores: TopologyStore[];
  // `${reader} ${store} ${mapping}` -> the list.
  lists: Map<string, ListReading & { storeKey: string }>;
  // Readers whose stores are unknown.
  unknownReaders: string[];
}

function listKey(reader: string, store: string, mapping: TopologyMappingKind): string {
  return `${reader} ${store} ${mapping}`;
}

function context(reading: AdminReading): Context {
  const lists = new Map<string, ListReading & { storeKey: string }>();
  for (const list of reading.lists) {
    const storeKey = storeKeyOf(list.store, list.reader);
    lists.set(listKey(list.reader, storeKey, list.mapping), { ...list, storeKey });
  }
  const stores = new Map<string, TopologyStore>();
  const readers = reading.readers.map((reader): AdminReader => {
    const keys = reader.stores.ok ? reader.stores.value.map((store) => storeKeyOf(store, reader.id)) : [];
    if (reader.stores.ok) {
      for (const store of reader.stores.value) {
        const key = storeKeyOf(store, reader.id);
        const found = stores.get(key);
        if (found !== undefined) {
          if (!found.readers.includes(reader.id)) found.readers.push(reader.id);
          continue;
        }
        const synchronizerId = store.kind === "synchronizer" ? logicalSynchronizerId(store.synchronizerId) : null;
        stores.set(key, {
          key,
          kind: store.kind === "synchronizer" ? "synchronizer" : "authorized",
          synchronizerId,
          owner: store.kind === "synchronizer" ? null : reader.id,
          label: synchronizerId !== null ? `Synchronizer ${synchronizerId}` : `${readerLabel(reader)}, authorized`,
          readers: [reader.id],
        });
      }
    }
    return {
      id: reader.id,
      unit: reader.unit,
      node: reader.node,
      label: readerLabel(reader),
      status: reader.status,
      read: reader.stores.ok ? OK : reader.stores.outcome,
      stores: [...new Set(keys)],
    };
  });
  // Synchronizer stores first, then authorized stores, each in reader order.
  const ordered = [...stores.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "synchronizer" ? -1 : 1));
  return { readers, stores: ordered, lists, unknownReaders: readers.filter((reader) => reader.read.state !== "ok").map((reader) => reader.id) };
}

// Where a row stands on every reader that holds, or may hold, its store.
function propagation(ctx: Context, store: TopologyStore, mapping: TopologyMappingKind, holds: (reader: string) => boolean): Propagation {
  const result: Propagation = { seenBy: [], missingAt: [], unknownAt: [] };
  for (const reader of store.readers) {
    if (holds(reader)) result.seenBy.push(reader);
    else if (ctx.lists.get(listKey(reader, store.key, mapping))?.result.ok === true) result.missingAt.push(reader);
    else result.unknownAt.push(reader);
  }
  // A reader whose stores are unknown may hold a synchronizer's store too.
  if (store.kind === "synchronizer") for (const reader of ctx.unknownReaders) result.unknownAt.push(reader);
  return result;
}

function failures(ctx: Context): ListFailure[] {
  return [...ctx.lists.values()].flatMap((list) =>
    list.result.ok ? [] : [{ reader: list.reader, store: list.storeKey, mapping: list.mapping, read: list.result.outcome }],
  );
}

// ---------------------------------------------------------------------------------------------
// The timeline

export function deriveTimeline(reading: AdminReading, ctx: Context = context(reading)): TopologyTimeline {
  const index = unitIndex(reading);
  const order = reading.network.units.map((unit) => unit.id);
  const drafts = new Map<string, { transaction: TopologyTransaction; store: string; holders: Map<string, string> }>();
  for (const list of ctx.lists.values()) {
    if (!list.result.ok) continue;
    for (const transaction of list.result.value) {
      const id = `${list.storeKey} ${transaction.mapping} ${transaction.key} ${transaction.serial}`;
      let draft = drafts.get(id);
      if (draft === undefined) {
        draft = { transaction, store: list.storeKey, holders: new Map() };
        drafts.set(id, draft);
      }
      if (!draft.holders.has(list.reader)) draft.holders.set(list.reader, transaction.hash);
    }
  }
  const stores = new Map(ctx.stores.map((store) => [store.key, store]));
  const entries = [...drafts].map(([id, draft]): TimelineEntry => {
    const { transaction } = draft;
    const store = stores.get(draft.store);
    const spread =
      store === undefined
        ? { seenBy: [...draft.holders.keys()], missingAt: [], unknownAt: [] }
        : propagation(ctx, store, transaction.mapping, (reader) => draft.holders.has(reader));
    return {
      id,
      store: draft.store,
      mapping: transaction.mapping,
      key: transaction.key,
      serial: transaction.serial,
      operation: transaction.operation,
      sequenced: transaction.sequenced,
      validFrom: transaction.validFrom,
      validUntil: transaction.validUntil,
      signedBy: transaction.signedBy,
      hash: transaction.hash,
      content: transaction.content,
      units: unitsNamed(transaction.content, index, order),
      ...spread,
      conflicting: [...draft.holders].filter(([, hash]) => hash !== transaction.hash).map(([reader]) => reader),
    };
  });
  // Newest first. Times have one width, so they compare as strings.
  entries.sort((a, b) => (a.validFrom > b.validFrom ? -1 : a.validFrom < b.validFrom ? 1 : b.serial - a.serial || (a.id < b.id ? -1 : 1)));
  return { readAt: reading.readAt, readers: ctx.readers, stores: ctx.stores, entries, failures: failures(ctx) };
}

// ---------------------------------------------------------------------------------------------
// Members

// The mappings in effect in one list: the latest serial of each key, if it adds or replaces and
// has not ended.
function inEffect(rows: readonly TopologyTransaction[]): TopologyTransaction[] {
  const latest = new Map<string, TopologyTransaction>();
  for (const row of rows) {
    const found = latest.get(row.key);
    if (found === undefined || row.serial > found.serial) latest.set(row.key, row);
  }
  return [...latest.values()].filter((row) => row.operation === "add-replace" && row.validUntil === null);
}

interface Candidate {
  id: string;
  role: MemberRole;
  member: string;
  standing: MemberRow["standing"];
  group: number | null;
  featureFlags: string[];
  serial: number;
  since: string;
}

const KIND_OF_ROLE: Record<MemberRole, TopologyMappingKind> = {
  sequencer: "sequencer-state",
  mediator: "mediator-state",
  participant: "synchronizer-trust-certificate",
};

function memberId(role: MemberRole, member: string, group: number | null): string {
  return group === null ? `${role} ${uidOf(member)}` : `${role} ${uidOf(member)} ${group}`;
}

function candidates(rows: readonly TopologyTransaction[]): Candidate[] {
  const found: Candidate[] = [];
  for (const row of inEffect(rows)) {
    const content = row.content;
    const at = { serial: row.serial, since: row.validFrom };
    if (content.kind === "sequencer-state" || content.kind === "mediator-state") {
      const role: MemberRole = content.kind === "sequencer-state" ? "sequencer" : "mediator";
      const group = content.kind === "mediator-state" ? content.group : null;
      for (const [members, standing] of [
        [content.active, "active"],
        [content.observers, "observer"],
      ] as const) {
        for (const member of members) found.push({ id: memberId(role, member, group), role, member, standing, group, featureFlags: [], ...at });
      }
    } else if (content.kind === "synchronizer-trust-certificate") {
      found.push({
        id: memberId("participant", content.participant, null),
        role: "participant",
        member: content.participant,
        standing: null,
        group: null,
        featureFlags: content.featureFlags,
        ...at,
      });
    }
  }
  return found;
}

export function deriveMembers(reading: AdminReading, ctx: Context = context(reading)): TopologyMembers {
  const index = unitIndex(reading);
  const order = reading.network.units.map((unit) => unit.id);
  const synchronizers = ctx.stores
    .filter((store) => store.kind === "synchronizer")
    .map((store): SynchronizerMembers => {
      // Per reader of the store: the members its state lists, by id.
      const seen = new Map<string, Map<string, Candidate>>();
      const all = new Map<string, Candidate>();
      for (const reader of store.readers) {
        const mine = new Map<string, Candidate>();
        for (const role of ["sequencer", "mediator", "participant"] as const) {
          const list = ctx.lists.get(listKey(reader, store.key, KIND_OF_ROLE[role]));
          if (!list?.result.ok) continue;
          for (const candidate of candidates(list.result.value)) {
            mine.set(candidate.id, candidate);
            if (!all.has(candidate.id)) all.set(candidate.id, candidate);
          }
        }
        seen.set(reader, mine);
      }
      const rows = [...all.values()].map((candidate): MemberRow => {
        const unit = candidate.role === "participant" ? index.unitOf(candidate.member) : null;
        return {
          id: candidate.id,
          role: candidate.role,
          member: candidate.member,
          unit: unit?.unit ?? null,
          origin: candidate.role === "participant" ? (unit?.origin ?? "foreign") : "synchronizer",
          standing: candidate.standing,
          group: candidate.group,
          featureFlags: candidate.featureFlags,
          serial: candidate.serial,
          since: candidate.since,
          ...propagation(ctx, store, KIND_OF_ROLE[candidate.role], (reader) => seen.get(reader)?.has(candidate.id) ?? false),
        };
      });
      const rank = (row: MemberRow): number => {
        if (row.origin === "unit" && row.unit !== null) return order.indexOf(row.unit);
        return order.length + (row.origin === "departed" ? 0 : 1);
      };
      const byMember = (a: MemberRow, b: MemberRow): number => (a.member < b.member ? -1 : a.member > b.member ? 1 : 0);
      return {
        synchronizerId: store.synchronizerId ?? store.key,
        readers: store.readers,
        sequencers: rows.filter((row) => row.role === "sequencer").sort(byMember),
        mediators: rows.filter((row) => row.role === "mediator").sort((a, b) => (a.group ?? 0) - (b.group ?? 0) || byMember(a, b)),
        participants: rows.filter((row) => row.role === "participant").sort((a, b) => rank(a) - rank(b) || byMember(a, b)),
      };
    });
  return { readAt: reading.readAt, readers: ctx.readers, synchronizers, failures: failures(ctx) };
}

export function deriveAdminTopology(reading: AdminReading): AdminTopology {
  const ctx = context(reading);
  return { members: deriveMembers(reading, ctx), timeline: deriveTimeline(reading, ctx) };
}
