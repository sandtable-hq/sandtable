// Pure functions over the topology responses: filters, which the server applies to CLI queries and
// the web app to its search fields, and the words and tones the screens show. They live in shared/
// so both sides filter the same way and the tests run under Node.

import type { AppFilter } from "@sandtable/model";
import type { PartyHosting, PartyRow, ReadOutcome, TopologySnapshot, UnitRead, VettingCell, VettingColumn, VettingMatrix, VettingRow } from "./types.ts";

// ---------------------------------------------------------------------------------------------
// Ids

// A party id is "<hint>::<fingerprint>". The hint is what it was allocated with.
export function hintOf(partyId: string): string {
  const at = partyId.indexOf("::");
  return at === -1 ? partyId : partyId.slice(0, at);
}

// "alice::1220abcdef…" -> "alice::1220abcd…", and a package id to its first characters. Long ids
// stay readable; the full id goes in a tooltip.
export function shortId(id: string, keep = 8): string {
  const at = id.lastIndexOf("::");
  if (at === -1) return id.length > keep + 4 ? `${id.slice(0, keep)}…` : id;
  const tail = id.slice(at + 2);
  return tail.length <= keep ? id : `${id.slice(0, at + 2)}${tail.slice(0, keep)}…`;
}

// A participant id names the participant before its namespace fingerprint, with or without a
// "PAR::" prefix. The name is enough to tell participants apart in a column header.
export function participantName(participantId: string): string {
  const parts = participantId.split("::");
  const rest = parts[0] === "PAR" ? parts.slice(1) : parts;
  return rest.length > 1 ? rest.slice(0, -1).join("::") : (rest[0] ?? participantId);
}

function contains(haystack: string | null, needle: string): boolean {
  return haystack !== null && haystack.toLowerCase().includes(needle);
}

// ---------------------------------------------------------------------------------------------
// Party hosting

export interface PartyFilter {
  // Matches the alias or the party id, ignoring case. Empty matches everything.
  text?: string | undefined;
  // Only parties this unit hosts.
  unit?: string | undefined;
}

export function filterParties(rows: readonly PartyRow[], filter: PartyFilter): PartyRow[] {
  const text = (filter.text ?? "").trim().toLowerCase();
  const unit = filter.unit ?? "";
  return rows.filter((row) => {
    if (unit !== "" && !row.hostedOn.includes(unit)) return false;
    return text === "" || contains(row.alias, text) || contains(row.party, text);
  });
}

export function filterPartyHosting(hosting: PartyHosting, filter: PartyFilter): PartyHosting {
  return { ...hosting, parties: filterParties(hosting.parties, filter) };
}

// Under the app filter (PLAN.md v6, phase A8): the parties the selected apps' specs declare or their
// validators host, and the reads of their validators.
export function partyHostingOfApps(hosting: PartyHosting, filter: Pick<AppFilter, "showsParty" | "showsUnit">): PartyHosting {
  return {
    ...hosting,
    units: hosting.units.filter((read) => filter.showsUnit(read.unit)),
    parties: hosting.parties.filter((row) => filter.showsParty(row.party, row.hostedOn)),
  };
}

export interface HostingBadge {
  label: string;
  // "hosts": the unit's participant reports the party as local. "unknown": units that were not read.
  state: "hosts" | "unknown";
  title: string;
}

// The badges next to a party: one per hosting unit, then the units whose hosting is unknown. Those
// are the same for every party, so they are named one by one only when nothing else is known and
// there are few of them. Otherwise one badge counts them and its title names them.
export function hostingBadges(row: PartyRow): HostingBadge[] {
  const hosts = row.hostedOn.map((unit): HostingBadge => ({ label: unit, state: "hosts", title: `${unit}'s participant hosts this party.` }));
  const count = row.unknownOn.length;
  if (count === 0) return hosts;
  if (hosts.length === 0 && count <= 3)
    return row.unknownOn.map((unit) => ({ label: `${unit}?`, state: "unknown", title: `Unknown, because ${unit} was not read.` }));
  return [...hosts, { label: hosts.length > 0 ? `+${count} unknown` : `unknown on ${count} units`, state: "unknown", title: unknownSentence(row.unknownOn) }];
}

export function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function unknownSentence(units: readonly string[]): string {
  return `Unknown on ${joinWords(units)}, which ${units.length === 1 ? "was" : "were"} not read.`;
}

// One sentence on where a party is hosted. "No unit hosts it" is said only when every unit was read.
export function hostingSentence(row: PartyRow): string {
  const unknown = row.unknownOn.length > 0 ? unknownSentence(row.unknownOn) : "";
  if (row.hostedOn.length > 0) return [`Hosted on ${joinWords(row.hostedOn)}.`, unknown].filter((part) => part !== "").join(" ");
  if (row.unknownOn.length > 0) return `No unit that was read hosts it. ${unknown}`;
  return "No unit of this network hosts it. It may be on a departed or foreign participant.";
}

// ---------------------------------------------------------------------------------------------
// Read outcomes

const READ_WORDS: Record<ReadOutcome["state"], string> = {
  ok: "read",
  unreachable: "unreachable",
  unauthorized: "unauthorized",
  failed: "read failed",
  "not-running": "not running",
};

export function readLabel(outcome: ReadOutcome): string {
  return READ_WORDS[outcome.state];
}

export function readSentence(unit: string, outcome: ReadOutcome): string {
  const detail = outcome.detail === null ? "" : `: ${outcome.detail}`;
  switch (outcome.state) {
    case "ok":
      return `${unit} was read.`;
    case "not-running":
      return `${unit} was not read, because it is not running${detail}.`;
    case "unreachable":
      return `${unit} could not be reached${detail}.`;
    case "unauthorized":
      return `${unit} refused Sandtable's user${detail}.`;
    case "failed":
      return `Reading ${unit} failed${detail}.`;
  }
}

// Units whose parties, or packages, were not read, each with a sentence.
export function readProblems(units: readonly UnitRead[], what: "parties" | "packages"): { unit: string; sentence: string }[] {
  return units.filter((unit) => unit[what].state !== "ok").map((unit) => ({ unit: unit.unit, sentence: readSentence(unit.unit, unit[what]) }));
}

// Tones and glyphs of packages/ui. A failed read is drawn as unknown, a unit that is not running as
// neutral: its node is not up, which is known.
export interface Presentation<Tone extends string, Glyph extends string> {
  label: string;
  tone: Tone;
  glyph: Glyph;
  title: string;
}

export function presentRead(unit: string, outcome: ReadOutcome): CellPresentation {
  const title = readSentence(unit, outcome);
  if (outcome.state === "ok") return { label: readLabel(outcome), tone: "ok", glyph: "dot", title };
  if (outcome.state === "not-running") return { label: readLabel(outcome), tone: "neutral", glyph: "ring", title };
  return { label: readLabel(outcome), tone: "unknown", glyph: "question", title };
}

// ---------------------------------------------------------------------------------------------
// The vetting matrix

export interface VettingFilter {
  // Matches the package name or id, ignoring case. Empty matches everything.
  text?: string | undefined;
}

export function filterVettingRows(rows: readonly VettingRow[], filter: VettingFilter): VettingRow[] {
  const text = (filter.text ?? "").trim().toLowerCase();
  if (text === "") return [...rows];
  return rows.filter((row) => contains(row.name, text) || contains(row.packageId, text));
}

export function filterVettingMatrix(matrix: VettingMatrix, filter: VettingFilter): VettingMatrix {
  return { ...matrix, rows: filterVettingRows(matrix.rows, filter) };
}

// Under the app filter: the columns of the selected apps' validators, the packages uploaded to one of
// them with their cells in those columns, and those validators' reads.
export function vettingOfApps(matrix: VettingMatrix, filter: Pick<AppFilter, "showsUnit">): VettingMatrix {
  const kept: number[] = [];
  matrix.columns.forEach((column, index) => {
    if (column.origin === "unit" && column.unit !== null && filter.showsUnit(column.unit)) kept.push(index);
  });
  return {
    ...matrix,
    columns: kept.map((index) => matrix.columns[index]).filter((column): column is VettingColumn => column !== undefined),
    rows: matrix.rows
      .filter((row) => row.uploadedTo.some((unit) => filter.showsUnit(unit)))
      .map((row) => ({
        ...row,
        cells: kept.map((index): VettingCell => row.cells[index] ?? { kind: "unknown", reason: "This cell is missing from the response." }),
      })),
    units: matrix.units.filter((read) => filter.showsUnit(read.unit)),
  };
}

export interface VettingViewRow {
  row: VettingRow;
  cells: VettingCell[];
  vetted: number;
}

export interface VettingView {
  // The synchronizer shown, and the ones to choose from.
  synchronizer: string | null;
  synchronizers: string[];
  columns: VettingColumn[];
  rows: VettingViewRow[];
  // Rows before the text filter.
  total: number;
}

// The columns of one synchronizer, and the rows that match the filter with their cells for those
// columns. Without a synchronizer, or with one the matrix does not have, the first is shown.
// `shows`, the app filter (PLAN.md v6, phase A8), keeps the columns of the units it keeps and the
// packages uploaded to one of them. Without it, every column and every package.
export function vettingView(
  matrix: VettingMatrix,
  filter: VettingFilter & { synchronizer?: string | null | undefined; shows?: ((unit: string) => boolean) | undefined },
): VettingView {
  const wanted = filter.synchronizer ?? null;
  const synchronizer = wanted !== null && matrix.synchronizers.includes(wanted) ? wanted : (matrix.synchronizers[0] ?? null);
  const shows = filter.shows;
  const indexes: number[] = [];
  matrix.columns.forEach((column, index) => {
    if (column.synchronizerId !== synchronizer) return;
    if (shows !== undefined && (column.unit === null || column.origin !== "unit" || !shows(column.unit))) return;
    indexes.push(index);
  });
  const kept = shows === undefined ? matrix.rows : matrix.rows.filter((row) => row.uploadedTo.some(shows));
  const rows = filterVettingRows(kept, filter).map((row) => {
    const cells = indexes.map((index): VettingCell => row.cells[index] ?? { kind: "unknown", reason: "This cell is missing from the response." });
    return { row, cells, vetted: cells.filter((cell) => cell.kind === "vetted").length };
  });
  return {
    synchronizer,
    synchronizers: matrix.synchronizers,
    columns: indexes.map((index) => matrix.columns[index]).filter((column): column is VettingColumn => column !== undefined),
    rows,
    total: kept.length,
  };
}

// The title is the tooltip: what the cell means, and why for unknown.
export type CellPresentation = Presentation<"ok" | "neutral" | "unknown", "dot" | "ring" | "question">;

export function presentCell(cell: VettingCell, column: VettingColumn): CellPresentation {
  switch (cell.kind) {
    case "vetted":
      return { label: "vetted", tone: "ok", glyph: "dot", title: `${column.label} has vetted this package.` };
    case "not-vetted":
      return { label: "not vetted", tone: "neutral", glyph: "ring", title: `${column.label}'s vetting was read and does not list this package.` };
    case "unknown":
      return { label: "unknown", tone: "unknown", glyph: "question", title: cell.reason };
  }
}

export function columnTitle(column: VettingColumn): string {
  const where =
    column.origin === "departed"
      ? "A removed unit, still on the synchronizer."
      : column.origin === "foreign"
        ? "A participant this network does not know."
        : "";
  return [column.participantId ?? "Participant id unknown.", where].filter((part) => part !== "").join(" ");
}

export function packageLabel(row: VettingRow): string {
  if (row.name === null) return shortId(row.packageId, 12);
  return row.version === null ? row.name : `${row.name} ${row.version}`;
}

// One sentence on where the matrix came from.
export function sourceSentence(matrix: VettingMatrix): string {
  const failed = matrix.attempts.filter((attempt) => attempt.read.state !== "ok").map((attempt) => readSentence(attempt.unit, attempt.read));
  const tail = failed.length > 0 ? ` ${failed.join(" ")}` : "";
  if (matrix.source === null) {
    if (matrix.attempts.length === 0) return "No unit could be read, so no vetting is known and every cell is unknown.";
    return `No participant answered, so no vetting is known and every cell is unknown.${tail}`;
  }
  if (matrix.check === null) return `Read from ${matrix.source}. No second participant answered, so it is not cross-checked.${tail}`;
  return `Read from ${matrix.source} and checked against ${matrix.check}.${tail}`;
}

// ---------------------------------------------------------------------------------------------
// The event topic

// Checks the shape of a topology/snapshot message before the web app caches it.
export function isTopologySnapshot(data: unknown): data is TopologySnapshot {
  if (typeof data !== "object" || data === null) return false;
  const { parties, vetting } = data as { parties?: unknown; vetting?: unknown };
  if (typeof parties !== "object" || parties === null || typeof vetting !== "object" || vetting === null) return false;
  const p = parties as Partial<PartyHosting>;
  const v = vetting as Partial<VettingMatrix>;
  return Array.isArray(p.parties) && Array.isArray(p.units) && Array.isArray(v.rows) && Array.isArray(v.columns);
}
