// The views of the topology screen: their addresses, cache keys, and loaders, and two small text
// helpers. Pure, with no JSX or CSS, so they run and are tested under Node (views.test.ts).

import type { ApiClient } from "@sandtable/model";
import { topologyRoutes, type PartyHosting, type TopologyMembers, type TopologyTimeline, type VettingMatrix } from "../shared/index.ts";

// The views of the screen, each its own address below /topology.
export const VIEWS = ["parties", "vetting", "members", "transactions"] as const;
export type View = (typeof VIEWS)[number];

/** The view an address below /topology names. Parties for the bare screen and anything unknown. */
export function viewOf(rest: string): View {
  for (const view of ["vetting", "members", "transactions"] as const) if (rest === `/${view}` || rest.startsWith(`/${view}/`)) return view;
  return "parties";
}

// The Ledger API views are read and refreshed together, and so are the Admin API views.
export function isAdminView(view: View): boolean {
  return view === "members" || view === "transactions";
}

// Cache keys of the views. A refresh, and the topology/snapshot topic, set parties and vetting; an
// Admin API refresh, and the topology/admin topic, set members and transactions.
export const TOPOLOGY_KEYS = {
  parties: "topology/parties",
  vetting: "topology/vetting",
  members: "topology/members",
  transactions: "topology/transactions",
} as const satisfies Record<View, string>;

export interface ViewData {
  parties: PartyHosting;
  vetting: VettingMatrix;
  members: TopologyMembers;
  transactions: TopologyTimeline;
}

/** Reads one view from the daemon. The screen and the view use the same loader under the same key. */
export function loadView<V extends View>(api: ApiClient, view: V, signal: AbortSignal): Promise<ViewData[V]> {
  const loaded: Promise<ViewData[View]> =
    view === "parties"
      ? api.call(topologyRoutes.parties, { signal })
      : view === "vetting"
        ? api.call(topologyRoutes.vetting, { signal })
        : view === "members"
          ? api.call(topologyRoutes.members, { signal })
          : api.call(topologyRoutes.transactions, { signal });
  return loaded as Promise<ViewData[V]>;
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A read time for a sentence: the local time of day, or "an unknown time". */
export function time(at: string | number | null): string {
  if (at === null) return "an unknown time";
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? String(at) : date.toLocaleTimeString();
}
