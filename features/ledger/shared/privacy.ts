// The privacy view's cell for one transaction and one participant (PLAN.md section 8.3), decided
// from evidence the node gave, and how the view presents it. Pure: the server gathers the evidence
// (server/privacy.ts), and the web screen shows the cells (web/PrivacyView.tsx).
//
// The update id is the key across participants, and the record time is the same on every
// participant that sees the transaction (spike, F19). "No events" is stated only on positive
// evidence, and "unknown" is everything else, with the reason.

import type { LedgerEvent, LedgerUpdate, RecordTimeLookup, VisibilityCell } from "@sandtable/model";
import type { PrivacyCellReport, PrivacyEvent, PrivacyRow, PrivacyTransaction } from "./routes.ts";
import { count, shortId, shortParty, templateName, type Glyph, type Tone } from "./view.ts";

export interface CellTransaction {
  updateId: string;
  synchronizerId: string;
  recordTime: string;
}

export interface CellEvidence {
  // The node's answer to looking the update id up with the participant-wide filter. "failed" is a
  // read that did not complete. Null when the node was not asked, such as a stopped unit.
  lookup: { kind: "found"; update: LedgerUpdate } | { kind: "not-found" } | { kind: "failed"; reason: string } | null;
  // The node's answer to converting the transaction's record time on its synchronizer.
  conversion: RecordTimeLookup | { kind: "failed"; reason: string } | null;
  // The record time of the participant's first update on the transaction's synchronizer. "none":
  // it has no update there at all. Only "known" when history from the participant's very first
  // update is available, from the index or the node, so neither pruning nor eviction hides it.
  firstUpdate: { kind: "known"; recordTime: string } | { kind: "none" } | { kind: "unknown"; reason: string };
  // Parties hosted on the participant, to say for whom it sees events. Null when not known: then
  // every witness the node returned counts, which for a participant-wide read are the parties that
  // participant hosts.
  hostedParties: readonly string[] | null;
  // Why the node could not be asked, when it was not.
  unavailable: string | null;
}

export function decideCell(transaction: CellTransaction, evidence: CellEvidence): VisibilityCell {
  const lookup = evidence.lookup;
  if (lookup === null) return unknown(evidence.unavailable ?? "The node was not asked.");
  if (lookup.kind === "failed") return unknown(lookup.reason);
  if (lookup.kind === "found") {
    const events = lookup.update.events;
    // An update without events, such as a topology transaction, names its witnesses in its header.
    const witnesses = new Set(events.length > 0 ? events.flatMap((event) => event.witnesses) : lookup.update.header.witnesses);
    const hosted = evidence.hostedParties;
    const parties = [...witnesses].filter((party) => hosted === null || hosted.includes(party)).sort();
    return { kind: "sees", parties, events: events.length };
  }

  // The node holds no update with that id. Whether that means "no events" needs two more facts:
  // the participant was linked to the synchronizer by then, and it has reached that record time.
  const first = evidence.firstUpdate;
  if (first.kind === "unknown") return unknown(`When the participant connected to the synchronizer is not known: ${first.reason}`);
  if (first.kind === "none") return unknown("The participant has no updates on that synchronizer, so when it connected is not known.");
  // Converting a time from before the participant joined returns offset 1 instead of failing
  // (spike, F19), so the participant's first update decides it.
  if (compareRecordTimes(transaction.recordTime, first.recordTime) < 0) return { kind: "not-linked-then" };

  const conversion = evidence.conversion;
  if (conversion === null) return unknown("The record time was not converted on this participant.");
  switch (conversion.kind) {
    case "offset":
      return { kind: "no-events" };
    case "not-observed-yet":
      return unknown("The participant has not reached that record time on the synchronizer yet.");
    case "not-found":
      return unknown("The participant could not convert that record time to an offset.");
    case "failed":
      return unknown(conversion.reason);
  }
}

function unknown(reason: string): VisibilityCell {
  return { kind: "unknown", reason };
}

// Record times with up to nanosecond fractions, compared exactly. Returns a negative number when a
// is earlier, 0 when equal, positive when later. A time that cannot be read sorts as NaN: callers
// get NaN, and NaN < 0 is false, so an unreadable time never decides "not linked then".
export function compareRecordTimes(a: string, b: string): number {
  const x = parseRecordTime(a);
  const y = parseRecordTime(b);
  if (x === null || y === null) return Number.NaN;
  return x.seconds !== y.seconds ? x.seconds - y.seconds : x.nanos - y.nanos;
}

function parseRecordTime(iso: string): { seconds: number; nanos: number } | null {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/.exec(iso);
  if (!match) return null;
  const ms = Date.parse(`${match[1]}${match[3]}`);
  if (Number.isNaN(ms)) return null;
  return { seconds: ms / 1000, nanos: Number((match[2] ?? "").padEnd(9, "0")) };
}

// The events of an update as the privacy view lists them.
export function privacyEvents(events: readonly LedgerEvent[]): PrivacyEvent[] {
  return events.map((event) => ({
    eventId: event.eventId,
    kind: event.kind,
    templateId: event.templateId,
    contractId: event.contractId,
    choice: event.kind === "exercised" ? event.choice : null,
    witnesses: [...event.witnesses],
  }));
}

// ---------------------------------------------------------------------------------------------
// Presentation

// What "no events" means, shown on the screen next to the matrix. A participant whose party only
// fetched a contract receives part of the transaction, confirms it, and pays for that, yet has no
// event to return (PLAN.md section 8.3).
export const NO_EVENTS_EXPLANATION =
  '"No events" means the participant holds no ledger events of this transaction for the parties it hosts. It does not mean that nothing of the transaction reached it. A participant whose party only fetched a contract in the transaction receives that part, confirms it, and pays traffic for it, yet has no event to show.';

export interface CellPresentation {
  label: string;
  tone: Extract<Tone, "ok" | "neutral" | "unknown">;
  glyph: Glyph;
  text: string;
}

export function presentCell(cell: VisibilityCell): CellPresentation {
  switch (cell.kind) {
    case "sees":
      return {
        label: "sees",
        tone: "ok",
        glyph: "dot",
        text: `${count(cell.events, "event")}, for ${cell.parties.length === 0 ? "no hosted party" : cell.parties.map((party) => shortParty(party)).join(", ")}.`,
      };
    case "no-events":
      // Worded with care: a participant whose party only fetched a contract receives part of the
      // transaction, confirms it, and pays for that, yet has no event to return.
      return {
        label: "no events",
        tone: "neutral",
        glyph: "ring",
        text: "No ledger events for the parties hosted here. This does not mean nothing of the transaction reached this participant.",
      };
    case "not-linked-then":
      return {
        label: "not linked then",
        tone: "neutral",
        glyph: "square",
        text: "The participant connected to the synchronizer after this transaction.",
      };
    case "unknown":
      return { label: "unknown", tone: "unknown", glyph: "question", text: cell.reason };
  }
}

// The four cells, in the order the legend explains them.
export const CELL_LEGEND: readonly { kind: VisibilityCell["kind"]; label: string; meaning: string }[] = [
  { kind: "sees", label: "sees", meaning: "The node returned the transaction. The cell lists its events and the parties hosted there that witnessed them." },
  {
    kind: "no-events",
    label: "no events",
    meaning: "The node has reached the transaction's record time on its synchronizer and holds no update with this id.",
  },
  {
    kind: "not-linked-then",
    label: "not linked then",
    meaning: "The transaction is older than the participant's first update on the synchronizer: it connected later.",
  },
  {
    kind: "unknown",
    label: "unknown",
    meaning: "Anything else: stopped, offline, refused Sandtable's reader user, not caught up, pruned, or an error. The reason is shown.",
  },
];

// "Created Main:Asset", "Exercised Give on Main:Asset", "Archived Main:Asset".
export function describePrivacyEvent(event: PrivacyEvent): string {
  const template = templateName(event.templateId);
  switch (event.kind) {
    case "created":
      return `Created ${template}`;
    case "archived":
      return `Archived ${template}`;
    case "exercised":
      return `Exercised ${event.choice ?? "a choice"} on ${template}`;
  }
}

export function describeTransaction(transaction: PrivacyTransaction | null): string {
  if (transaction === null) return "No node returned this update, and Sandtable's index does not hold it.";
  const where = transaction.source.from === "node" ? `as ${transaction.source.unit}'s node returned it` : `from the index of ${transaction.source.unit}`;
  return `${transaction.kind} on ${shortId(transaction.synchronizerId, 24)} at ${transaction.recordTime}, ${where}.`;
}

// ---------------------------------------------------------------------------------------------
// The matrix: one row per transaction, one column per participant unit.

// The outcome of asking for one row. A failed request is unknown, never an empty row.
export type PrivacyRowResult = { updateId: string; row: PrivacyRow; error: null } | { updateId: string; row: null; error: string };

// Columns: every unit any row has a cell for, in the order the rows list them.
export function privacyUnits(results: readonly PrivacyRowResult[]): string[] {
  const units: string[] = [];
  for (const result of results) for (const cell of result.row?.cells ?? []) if (!units.includes(cell.unit)) units.push(cell.unit);
  return units;
}

export function cellOf(row: PrivacyRow, unit: string): PrivacyCellReport | null {
  return row.cells.find((cell) => cell.unit === unit) ?? null;
}

// One result per update id from the settled requests, in the same order.
export function rowResults(
  updateIds: readonly string[],
  settled: readonly PromiseSettledResult<PrivacyRow>[],
  describeError: (error: unknown) => string,
): PrivacyRowResult[] {
  return updateIds.map((updateId, i) => {
    const outcome = settled[i];
    if (outcome?.status === "fulfilled") return { updateId, row: outcome.value, error: null };
    return { updateId, row: null, error: outcome ? describeError(outcome.reason) : "The row was not asked for." };
  });
}

// How many cells of each kind the rows hold, for a summary line.
export function countCells(results: readonly PrivacyRowResult[]): Record<VisibilityCell["kind"], number> {
  const counts = { sees: 0, "no-events": 0, "not-linked-then": 0, unknown: 0 };
  for (const result of results) for (const cell of result.row?.cells ?? []) counts[cell.cell.kind] += 1;
  return counts;
}

// ---------------------------------------------------------------------------------------------
// Where the privacy screen is: /privacy below the ledger's base path, with the update ids it shows
// in the search string, `?update=<id>&update=<id>`, so a selection can be linked to.

export const PRIVACY_PATH = "/privacy";
// More rows ask every node that many times at once. The screen refuses more.
export const MAX_PRIVACY_ROWS = 12;

export function isPrivacyPath(rest: string): boolean {
  return rest.replace(/\/+$/, "") === PRIVACY_PATH;
}

// The update ids in a search string: trimmed, without empties or repeats, at most MAX_PRIVACY_ROWS.
export function parsePrivacyIds(search: string): string[] {
  return withUpdates([], new URLSearchParams(search).getAll("update"));
}

export function privacySearch(updateIds: readonly string[]): string {
  if (updateIds.length === 0) return "";
  const params = new URLSearchParams();
  for (const id of updateIds) params.append("update", id);
  return `?${params.toString()}`;
}

// Adds ids at the end, keeping the order and dropping repeats, up to MAX_PRIVACY_ROWS.
export function withUpdates(current: readonly string[], add: readonly string[]): string[] {
  const ids = [...current];
  for (const raw of add) {
    const id = raw.trim();
    if (id !== "" && !ids.includes(id) && ids.length < MAX_PRIVACY_ROWS) ids.push(id);
  }
  return ids;
}

export function withoutUpdate(current: readonly string[], id: string): string[] {
  return current.filter((item) => item !== id);
}

// Picking an update in a list for the privacy view: adds it, or removes it when it was picked.
export function togglePick(picked: readonly string[], id: string): string[] {
  return picked.includes(id) ? withoutUpdate(picked, id) : withUpdates(picked, [id]);
}
