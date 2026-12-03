// What started an update, as one participant sees it: its root actions, the events no other exercise
// in that view caused. An exercise names its choice and the parties that acted; a create has no
// choice, and the parties that authorized it are its signatories. The collector keeps them in each
// header, so the Updates and Live lists say who started each transaction and through which choice.

import type { LedgerEvent, UpdateHeader } from "@sandtable/model";

export interface RootAction {
  // The choice exercised, or null for a create.
  choice: string | null;
  templateId: string;
  // The interface the choice is defined in, when it is an interface's.
  interfaceId: string | null;
  // An exercise's acting parties, or a create's signatories.
  parties: string[];
}

// An update header as the ledger feature keeps it: the model's, with its root actions. `roots` is
// absent when they are not known, such as for a header read before the collector kept them.
export interface LedgerHeader extends UpdateHeader {
  roots?: RootAction[];
}

const keyOf = (root: RootAction) => JSON.stringify([root.choice, root.templateId, root.interfaceId, root.parties]);

/** The root actions of a view, in order, each distinct one once. A topology update has none. */
export function rootActions(events: readonly LedgerEvent[]): RootAction[] {
  const caused = new Set(events.flatMap((event) => (event.kind === "exercised" ? event.children : [])));
  const roots: RootAction[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (caused.has(event.eventId) || event.kind === "archived") continue;
    const root: RootAction =
      event.kind === "exercised"
        ? { choice: event.choice, templateId: event.templateId, interfaceId: event.interfaceId, parties: [...new Set(event.actingParties)] }
        : { choice: null, templateId: event.templateId, interfaceId: null, parties: [...new Set(event.signatories)] };
    const key = keyOf(root);
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(root);
  }
  return roots;
}

/** The parties that started the root actions, each once. */
export function startedBy(roots: readonly RootAction[]): string[] {
  return [...new Set(roots.flatMap((root) => root.parties))];
}
