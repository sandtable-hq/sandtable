// Network automation: the transactions Splice's own apps make by themselves, such as a validator's
// liveness records and rewards, its wallet's housekeeping, and the DSO's rounds. They are most of what
// a local network's ledger holds, so the Ledger screen hides them by default in a whole validator's
// list and in the live view, and says how many it hid.
//
// A transaction is network automation when every template it touches is in a Splice module, and
// every party that witnessed it is a network party: a unit's operator party (a validator's or the
// SV's) or the DSO party. Anything else is kept, so nothing the developer's parties did is hidden:
//   - a witness Sandtable does not know as a network party, such as any party of the spec's seed
//   - a template outside Splice's modules, such as any of the developer's DARs
//   - a transaction with no template or no witness, a reassignment, or a topology update
//
// Each participant lists as witnesses only the parties it hosts, so the same transaction can look
// like automation on one unit and not on another. Across units, a transaction is automation only
// when it looks like automation on every unit that holds it.

import type { UpdateHeader } from "@sandtable/model";

// The DSO party's hint. Every validator hosts the DSO party, so it witnesses the reads of the
// DSO's contracts, such as AmuletRules.
export const DSO_HINT = "DSO";

// A template of a Splice module, such as "<package id>:Splice.Amulet:Amulet". The module is the
// second to last part of a template id.
export function isSpliceTemplate(templateId: string): boolean {
  const parts = templateId.split(":");
  const module = parts.length >= 3 ? parts[parts.length - 2] : undefined;
  return module !== undefined && (module === "Splice" || module.startsWith("Splice."));
}

export function isNetworkParty(party: string, networkParties: ReadonlySet<string>): boolean {
  return networkParties.has(party) || party.startsWith(`${DSO_HINT}::`);
}

// One unit's header of an update.
export function isNetworkAutomation(header: Pick<UpdateHeader, "kind" | "templates" | "witnesses">, networkParties: ReadonlySet<string>): boolean {
  return (
    header.kind === "transaction" &&
    header.templates.length > 0 &&
    header.witnesses.length > 0 &&
    header.templates.every(isSpliceTemplate) &&
    header.witnesses.every((party) => isNetworkParty(party, networkParties))
  );
}

// The operator parties of the units, which are the network's own parties besides the DSO.
export function networkPartiesOf(units: readonly { operatorParty: string | null }[]): string[] {
  return [...new Set(units.flatMap((unit) => (unit.operatorParty === null ? [] : [unit.operatorParty])))];
}

// Headers from several units, without the updates that are network automation on every unit whose
// header is given, in the order given. `hidden` holds the update ids left out.
export function withoutAutomation<H extends UpdateHeader>(headers: readonly H[], networkParties: ReadonlySet<string>): { headers: H[]; hidden: string[] } {
  const kept = new Set<string>();
  for (const header of headers) if (!isNetworkAutomation(header, networkParties)) kept.add(header.updateId);
  const hidden = new Set<string>();
  const shown = headers.filter((header) => {
    if (kept.has(header.updateId)) return true;
    hidden.add(header.updateId);
    return false;
  });
  return { headers: shown, hidden: [...hidden] };
}
