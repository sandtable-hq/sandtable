// Presentation of a contract's lifecycle, the lineage of a transaction, and the live view.
// Pure: the server reads (server/trace.ts, server/routes.ts), the web screens draw.

import type { UpdateHeader } from "@sandtable/model";
import type { LedgerHeader, RootAction } from "./roots.ts";
import type { ContractState, LiveSnapshot, PrivacyRow, LineageStep } from "./routes.ts";
import { templateMatches } from "./templates.ts";
import { count, templateName, type Glyph, type Tone } from "./view.ts";

export interface StatePresentation {
  label: string;
  tone: Tone;
  glyph: Glyph;
  text: string;
}

export function presentContractState(state: ContractState, unit: string): StatePresentation {
  switch (state.kind) {
    case "active":
      return { label: "active", tone: "ok", glyph: "dot", text: `Active on ${unit} at offset ${state.atOffset}, read from the node's active contracts.` };
    case "archived":
      return { label: "archived", tone: "neutral", glyph: "square", text: "Archived by the transaction below, which consumed it." };
    case "not-here":
      return {
        label: "not on this unit",
        tone: "neutral",
        glyph: "ring",
        text: `None of ${unit}'s updates${state.template === null ? "" : ` that touch ${templateName(state.template)}`} up to offset ${state.upTo} has an event on this contract, so its parties neither hold it nor saw it. Look for it on the unit that hosts its stakeholders.`,
      };
    case "not-a-stakeholder":
      return {
        label: "witnessed only",
        tone: "neutral",
        glyph: "ring",
        text: `${unit} hosts no stakeholder of this contract. Its parties saw it created as witnesses, so ${unit} does not see what happens to it next.`,
      };
    case "unknown":
      return { label: "unknown", tone: "unknown", glyph: "question", text: state.reason };
  }
}

// ---------------------------------------------------------------------------------------------
// Which validators see a contract: from the privacy view's row for the transaction that created it.

export type ContractSight =
  // The node returned the contract's created event, for these hosted parties.
  | { unit: string; kind: "holds"; parties: string[]; offset: number | null }
  // The node returned the transaction, without this contract's created event.
  | { unit: string; kind: "transaction-only"; events: number; offset: number | null }
  | { unit: string; kind: "no-events" | "not-linked-then" }
  | { unit: string; kind: "unknown"; reason: string };

export function contractSights(row: PrivacyRow, contractId: string): ContractSight[] {
  return row.cells.map((cell): ContractSight => {
    switch (cell.cell.kind) {
      case "sees": {
        const created = cell.events.find((event) => event.kind === "created" && event.contractId === contractId);
        if (created) return { unit: cell.unit, kind: "holds", parties: [...created.witnesses].sort(), offset: cell.offset };
        return { unit: cell.unit, kind: "transaction-only", events: cell.events.length, offset: cell.offset };
      }
      case "no-events":
        return { unit: cell.unit, kind: "no-events" };
      case "not-linked-then":
        return { unit: cell.unit, kind: "not-linked-then" };
      case "unknown":
        return { unit: cell.unit, kind: "unknown", reason: cell.cell.reason };
    }
  });
}

export function presentSight(sight: ContractSight): StatePresentation {
  switch (sight.kind) {
    case "holds":
      return {
        label: "has it",
        tone: "ok",
        glyph: "dot",
        text: `The node returned the contract's created event, for ${sight.parties.length === 0 ? "no hosted party" : `${sight.parties.length} hosted ${sight.parties.length === 1 ? "party" : "parties"}`}.`,
      };
    case "transaction-only":
      return {
        label: "not this contract",
        tone: "neutral",
        glyph: "half",
        text: `The node returned the transaction that created it, with ${count(sight.events, "event")}, but not this contract's created event.`,
      };
    case "no-events":
      return { label: "no events", tone: "neutral", glyph: "ring", text: "No ledger events of the creating transaction for the parties hosted here." };
    case "not-linked-then":
      return {
        label: "not linked then",
        tone: "neutral",
        glyph: "square",
        text: "The participant connected to the synchronizer after the contract was created.",
      };
    case "unknown":
      return { label: "unknown", tone: "unknown", glyph: "question", text: sight.reason };
  }
}

// ---------------------------------------------------------------------------------------------
// The lineage

export function describeStepEvent(event: LineageStep["events"][number]): string {
  const template = templateName(event.templateId);
  switch (event.kind) {
    case "created":
      return `Created ${template}`;
    case "archived":
      return `Archived ${template}`;
    case "exercised":
      return `${event.consuming ? "Exercised" : "Exercised, non-consuming,"} ${event.choice ?? "a choice"} on ${template}`;
  }
}

// ---------------------------------------------------------------------------------------------
// The live view: updates across units, one row per update id.

export interface LiveRow {
  updateId: string;
  recordTime: string;
  kind: UpdateHeader["kind"];
  templates: string[];
  witnesses: string[];
  // Every unit that holds it, with its offset there, in the order they arrived.
  seenOn: { unit: string; offset: number }[];
  // What started it, as one unit sees it (roots.ts): the submitting participant's view when it is
  // here, which is the one that reports the traffic paid, else the first unit's. Null when no
  // header here says.
  roots: { unit: string; actions: RootAction[]; submitter: boolean } | null;
}

export function liveMatches(header: UpdateHeader, filter: Pick<LiveSnapshot["filter"], "unit" | "party" | "template">): boolean {
  if (filter.unit !== null && header.unit !== filter.unit) return false;
  if (filter.party !== null && !header.witnesses.includes(filter.party)) return false;
  const template = filter.template;
  if (template !== null && !header.templates.some((id) => templateMatches(template, id))) return false;
  return true;
}

function rootsOf(header: LedgerHeader): LiveRow["roots"] {
  return header.roots === undefined ? null : { unit: header.unit, actions: header.roots, submitter: header.paidTrafficCost !== null };
}

// Adds headers to the rows: one row per update id, newest first by record time, at most `limit`.
export function mergeLive(rows: readonly LiveRow[], headers: readonly LedgerHeader[], limit: number): LiveRow[] {
  const byId = new Map(rows.map((row) => [row.updateId, { ...row, seenOn: [...row.seenOn], templates: [...row.templates], witnesses: [...row.witnesses] }]));
  for (const header of headers) {
    const row = byId.get(header.updateId);
    if (!row) {
      byId.set(header.updateId, {
        updateId: header.updateId,
        recordTime: header.recordTime,
        kind: header.kind,
        templates: [...header.templates],
        witnesses: [...header.witnesses],
        seenOn: [{ unit: header.unit, offset: header.offset }],
        roots: rootsOf(header),
      });
      continue;
    }
    if (!row.seenOn.some((seen) => seen.unit === header.unit)) row.seenOn.push({ unit: header.unit, offset: header.offset });
    const roots = rootsOf(header);
    if (roots !== null && (row.roots === null || (roots.submitter && !row.roots.submitter))) row.roots = roots;
    for (const template of header.templates) if (!row.templates.includes(template)) row.templates.push(template);
    for (const party of header.witnesses) if (!row.witnesses.includes(party)) row.witnesses.push(party);
  }
  return [...byId.values()].sort((a, b) => b.recordTime.localeCompare(a.recordTime) || a.updateId.localeCompare(b.updateId)).slice(0, limit);
}
