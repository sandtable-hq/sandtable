// Turns what was read from the nodes into the two views: party hosting and the vetting matrix.
// Pure, so every rule about unknown versus absent is tested without nodes.

import type { VettingEntry } from "@sandtable/model";
import {
  hintOf,
  participantName,
  readSentence,
  type PartyHosting,
  type PartyRow,
  type ReadOutcome,
  type TopologySnapshot,
  type UnitRead,
  type VettingCell,
  type VettingColumn,
  type VettingDisagreement,
  type VettingMatrix,
  type VettingRow,
} from "../shared/index.ts";
import { hasParticipant, type Result, type TopologyReading } from "./read.ts";

const OK: ReadOutcome = { state: "ok", detail: null };

function outcome<T>(result: Result<T>): ReadOutcome {
  return result.ok ? OK : result.outcome;
}

// Every unit with a participant, in network order, with how reading it went.
export function deriveUnitReads(reading: TopologyReading): UnitRead[] {
  const readings = new Map(reading.units.map((unit) => [unit.unit, unit]));
  return reading.network.units.filter(hasParticipant).map((unit): UnitRead => {
    const read = readings.get(unit.id);
    const missing: ReadOutcome = { state: "failed", detail: "the unit was not part of the read" };
    const parties = read === undefined ? missing : outcome(read.parties);
    return {
      unit: unit.id,
      kind: unit.kind,
      status: unit.status,
      // The node's own answer wins over what state recorded.
      participantId: read?.participantId ?? unit.participantId,
      parties,
      packages: read === undefined ? missing : outcome(read.packages),
      hosted: read?.parties.ok ? read.parties.value.filter((party) => party.local).length : null,
    };
  });
}

function compareText(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// Party hosting

export function derivePartyHosting(reading: TopologyReading): PartyHosting {
  const units = deriveUnitReads(reading);
  const order = units.map((unit) => unit.unit);
  const ids = new Set<string>();
  const hosts = new Map<string, Set<string>>();
  for (const unit of reading.units) {
    if (!unit.parties.ok) continue;
    for (const { party, local } of unit.parties.value) {
      ids.add(party);
      if (!local) continue;
      const set = hosts.get(party) ?? new Set<string>();
      set.add(unit.unit);
      hosts.set(party, set);
    }
  }
  // Parties Sandtable knows of without asking a node: aliases in state and operator parties.
  // They are listed even when no node answered, with their hosting unknown.
  for (const alias of reading.aliases) ids.add(alias.party);
  for (const unit of reading.network.units) if (unit.operatorParty !== null) ids.add(unit.operatorParty);

  const unknownOn = units.filter((unit) => unit.parties.state !== "ok").map((unit) => unit.unit);
  const parties = [...ids].map((party): PartyRow => {
    const alias = reading.aliases.find((record) => record.party === party);
    const hostedOn = order.filter((unit) => hosts.get(party)?.has(unit) ?? false);
    return {
      party,
      hint: hintOf(party),
      alias: alias?.alias ?? null,
      aliasOn: alias?.unit ?? null,
      inSpec: alias === undefined ? false : alias.inSpec,
      operatorOf: reading.network.units.find((unit) => unit.operatorParty === party)?.id ?? null,
      hostedOn,
      unknownOn,
    };
  });
  return { readAt: reading.readAt, units, parties: parties.sort(comparePartyRows) };
}

// Aliased parties first, then operator parties, then other hosted parties, then the rest.
function partyRank(row: PartyRow): number {
  if (row.alias !== null) return 0;
  if (row.operatorOf !== null) return 1;
  return row.hostedOn.length > 0 ? 2 : 3;
}

function comparePartyRows(a: PartyRow, b: PartyRow): number {
  return partyRank(a) - partyRank(b) || compareText(a.alias ?? a.hint, b.alias ?? b.hint) || compareText(a.party, b.party);
}

// ---------------------------------------------------------------------------------------------
// The vetting matrix

// Synchronizer -> participant -> vetted package ids, from one source. Duplicate entries are merged.
type VettingIndex = Map<string, Map<string, Set<string>>>;

function indexEntries(entries: readonly VettingEntry[]): VettingIndex {
  const index: VettingIndex = new Map();
  for (const entry of entries) {
    const participants = index.get(entry.synchronizerId) ?? new Map<string, Set<string>>();
    const packages = participants.get(entry.participantId) ?? new Set<string>();
    for (const ref of entry.packages) packages.add(ref.packageId);
    participants.set(entry.participantId, packages);
    index.set(entry.synchronizerId, participants);
  }
  return index;
}

interface Source {
  unit: string;
  entries: VettingEntry[];
  index: VettingIndex;
}

// Numbers compare as numbers: 0.10.3 comes after 0.9.1.
export function compareVersions(a: string, b: string): number {
  const x = a.split(/(\d+)/);
  const y = b.split(/(\d+)/);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const p = x[i] ?? "";
    const q = y[i] ?? "";
    if (p === q) continue;
    const numeric = /^\d+$/.test(p) && /^\d+$/.test(q);
    return numeric ? Number(p) - Number(q) : compareText(p, q);
  }
  return 0;
}

// Named packages first, by name, newest version first, then by id.
function compareRows(a: VettingRow, b: VettingRow): number {
  if ((a.name === null) !== (b.name === null)) return a.name === null ? 1 : -1;
  return (
    compareText(a.name ?? "", b.name ?? "") ||
    compareVersions(b.version ?? "", a.version ?? "") ||
    (a.packageId < b.packageId ? -1 : a.packageId > b.packageId ? 1 : 0)
  );
}

function describe(unit: string, has: boolean | undefined): string {
  if (has === undefined) return `${unit} has no vetting record for this participant`;
  return has ? `${unit} lists it as vetted` : `${unit} does not list it`;
}

export function deriveVettingMatrix(reading: TopologyReading): VettingMatrix {
  const units = deriveUnitReads(reading);
  const attempts = reading.vetting.map((tried) => ({ unit: tried.unit, read: outcome(tried.result) }));
  const sources: Source[] = reading.vetting.flatMap((tried) =>
    tried.result.ok ? [{ unit: tried.unit, entries: tried.result.value, index: indexEntries(tried.result.value) }] : [],
  );
  const source = sources[0];
  const check = sources[1];

  // Participant ids of our units: what the node said, what state recorded, or what the vetting
  // entries say the unit is. An entry is taken only for a current unit whose id is not known
  // otherwise: a departed unit can share its id with a current one. Departed units keep their ids
  // in the network snapshot (model, state.ts).
  const participantOf = new Map<string, string>();
  for (const unit of units) if (unit.participantId !== null) participantOf.set(unit.unit, unit.participantId);
  const current = new Set(units.map((unit) => unit.unit));
  for (const { entries } of sources) {
    for (const entry of entries) {
      if (entry.unit !== null && current.has(entry.unit) && !participantOf.has(entry.unit)) participantOf.set(entry.unit, entry.participantId);
    }
  }
  const ours = new Set(participantOf.values());
  const departed = reading.network.departed.filter((unit) => unit.participantId !== null && !ours.has(unit.participantId));
  const departedIds = new Set(departed.map((unit) => unit.participantId));

  const synchronizers: string[] = [];
  for (const { index } of sources) for (const id of index.keys()) if (!synchronizers.includes(id)) synchronizers.push(id);

  const columns: VettingColumn[] = [];
  if (synchronizers.length === 0) {
    for (const unit of units) {
      const participantId = participantOf.get(unit.unit) ?? null;
      columns.push({ key: `${participantId ?? `unit:${unit.unit}`}@`, participantId, unit: unit.unit, origin: "unit", synchronizerId: null, label: unit.unit });
    }
  }
  for (const synchronizerId of synchronizers) {
    const present = new Set<string>();
    for (const { index } of sources) for (const id of index.get(synchronizerId)?.keys() ?? []) present.add(id);
    for (const unit of units) {
      const participantId = participantOf.get(unit.unit) ?? null;
      columns.push({
        key: `${participantId ?? `unit:${unit.unit}`}@${synchronizerId}`,
        participantId,
        unit: unit.unit,
        origin: "unit",
        synchronizerId,
        label: unit.unit,
      });
    }
    for (const unit of departed) {
      if (unit.participantId === null || !present.has(unit.participantId)) continue;
      const participantId = unit.participantId;
      columns.push({
        key: `${participantId}@${synchronizerId}`,
        participantId,
        unit: unit.id,
        origin: "departed",
        synchronizerId,
        label: `${unit.id} (departed)`,
      });
    }
    const foreign = [...present].filter((id) => !ours.has(id) && !departedIds.has(id)).sort((a, b) => compareText(participantName(a), participantName(b)));
    for (const participantId of foreign) {
      columns.push({
        key: `${participantId}@${synchronizerId}`,
        participantId,
        unit: null,
        origin: "foreign",
        synchronizerId,
        label: participantName(participantId),
      });
    }
  }

  // For each synchronizer, the first source that reports it is the evidence, and the second checks it.
  const evidence = new Map(synchronizers.map((id) => [id, sources.filter((s) => s.index.has(id))]));

  const disagreements: VettingDisagreement[] = [];
  for (const [synchronizerId, [first, second]] of evidence) {
    if (first === undefined || second === undefined) continue;
    const a = first.index.get(synchronizerId) ?? new Map<string, Set<string>>();
    const b = second.index.get(synchronizerId) ?? new Map<string, Set<string>>();
    for (const participantId of [...new Set([...a.keys(), ...b.keys()])].sort()) {
      const x = a.get(participantId) ?? new Set<string>();
      const y = b.get(participantId) ?? new Set<string>();
      const onlySource = [...x].filter((id) => !y.has(id)).sort();
      const onlyCheck = [...y].filter((id) => !x.has(id)).sort();
      const missing = !a.has(participantId) || !b.has(participantId);
      if (onlySource.length > 0 || onlyCheck.length > 0 || missing) disagreements.push({ participantId, synchronizerId, onlySource, onlyCheck });
    }
  }

  const unknownEverywhere =
    attempts.length === 0
      ? "Vetting was not read: no unit answered Sandtable, so no participant could be asked."
      : `Vetting could not be read. ${attempts.map((tried) => readSentence(tried.unit, tried.read)).join(" ")}`;

  const cellFor = (packageId: string, column: VettingColumn): VettingCell => {
    if (column.synchronizerId === null) return { kind: "unknown", reason: unknownEverywhere };
    if (column.participantId === null) {
      const unit = units.find((u) => u.unit === column.unit);
      const why = unit === undefined ? "" : ` ${readSentence(unit.unit, unit.parties)}`;
      return { kind: "unknown", reason: `The participant id of ${column.label} is not known, so its vetting cannot be found.${why}` };
    }
    const [first, second] = evidence.get(column.synchronizerId) ?? [];
    if (first === undefined) return { kind: "unknown", reason: unknownEverywhere };
    const has = (s: Source): boolean | undefined => {
      const packages = s.index.get(column.synchronizerId ?? "")?.get(column.participantId ?? "");
      return packages === undefined ? undefined : packages.has(packageId);
    };
    const firstHas = has(first);
    if (second !== undefined) {
      const secondHas = has(second);
      if (firstHas !== secondHas) {
        return {
          kind: "unknown",
          reason: `${first.unit} and ${second.unit} disagree: ${describe(first.unit, firstHas)}, ${describe(second.unit, secondHas)}. A topology change may still be reaching one of them.`,
        };
      }
    }
    if (firstHas === undefined) return { kind: "unknown", reason: `${first.unit} has no vetting record for ${column.label} on this synchronizer.` };
    return firstHas ? { kind: "vetted" } : { kind: "not-vetted" };
  };

  // Rows: every package any source lists, and every package in a unit's store. Names and versions
  // come from the stores first, then from the vetting entries.
  const names = new Map<string, { name: string | null; version: string | null }>();
  const remember = (packageId: string, name: string | null, version: string | null): void => {
    const known = names.get(packageId);
    names.set(packageId, { name: known?.name ?? name, version: known?.version ?? version });
  };
  const uploaded = new Map<string, string[]>();
  for (const unit of reading.units) {
    if (!unit.packages.ok) continue;
    for (const ref of unit.packages.value) {
      remember(ref.packageId, ref.name, ref.version);
      const list = uploaded.get(ref.packageId) ?? [];
      if (!list.includes(unit.unit)) list.push(unit.unit);
      uploaded.set(ref.packageId, list);
    }
  }
  for (const { entries } of sources) for (const entry of entries) for (const ref of entry.packages) remember(ref.packageId, ref.name, ref.version);

  const order = units.map((unit) => unit.unit);
  const rows = [...names].map(([packageId, { name, version }]): VettingRow => ({
    packageId,
    name,
    version,
    uploadedTo: order.filter((unit) => uploaded.get(packageId)?.includes(unit) ?? false),
    cells: columns.map((column) => cellFor(packageId, column)),
  }));

  return {
    readAt: reading.readAt,
    source: source?.unit ?? null,
    check: check?.unit ?? null,
    attempts,
    disagreements,
    synchronizers,
    columns,
    rows: rows.sort(compareRows),
    units,
  };
}

export function deriveSnapshot(reading: TopologyReading): TopologySnapshot {
  return { parties: derivePartyHosting(reading), vetting: deriveVettingMatrix(reading) };
}
