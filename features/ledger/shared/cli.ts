// CLI commands of the ledger feature. The CLI builds its command table from these descriptions.

import type { CliCommand } from "@sandtable/model";
import { DEFAULT_CONTRACT_PAGE, DEFAULT_UPDATE_PAGE, ledgerRoutes, MAX_CONTRACT_PAGE, MAX_UPDATE_PAGE } from "./routes.ts";

export const cliCommands: CliCommand[] = [
  {
    name: "updates",
    summary: "List a unit's updates, newest first, from Sandtable's index. Older history is read from the node",
    route: ledgerRoutes.updates,
    arguments: [
      { name: "unit", description: "The unit, such as bank-a", required: true, in: "path" },
      { name: "party", description: "Only updates this party witnessed", required: false, in: "body" },
      { name: "before", description: "Only updates with an offset below this one, to page back", required: false, in: "body" },
      { name: "limit", description: `How many, at most ${MAX_UPDATE_PAGE}. Default ${DEFAULT_UPDATE_PAGE}`, required: false, in: "body" },
    ],
  },
  {
    name: "tx",
    summary: "Show one update's events as the nodes return them. Without --unit, asks every participant",
    route: ledgerRoutes.lookup,
    arguments: [
      { name: "updateId", description: "The update id, the same on every participant that sees it", required: true, in: "path" },
      { name: "unit", description: "Ask only this unit", required: false, in: "body" },
      { name: "party", description: "The view of this party, as the node returns it for that party", required: false, in: "body" },
    ],
  },
  {
    name: "acs",
    summary: "List active contracts on a unit at a stated offset. Without --offset, at the ledger end, which the output states",
    route: ledgerRoutes.activeContracts,
    arguments: [
      { name: "unit", description: "The unit, such as bank-a", required: true, in: "path" },
      { name: "party", description: "Only contracts this party is a stakeholder of", required: false, in: "body" },
      { name: "offset", description: "The offset to read at. Use the same offset for every page", required: false, in: "body" },
      { name: "pageSize", description: `How many, at most ${MAX_CONTRACT_PAGE}. Default ${DEFAULT_CONTRACT_PAGE}`, required: false, in: "body" },
      { name: "pageToken", description: "The nextPageToken of the previous page", required: false, in: "body" },
    ],
  },
  {
    name: "ledger collectors",
    summary: "Show each unit's update collector: its state, how far it has read, and the record time reached per synchronizer",
    route: ledgerRoutes.collectors,
    arguments: [],
  },
  {
    name: "privacy",
    summary:
      "Ask every participant's node about one update id: sees (with events and parties), no events, not linked then, or unknown with the reason. No events means no ledger events for the parties hosted there, not that nothing of the transaction reached that participant",
    route: ledgerRoutes.privacy,
    arguments: [{ name: "updateId", description: "The update id, seen on any participant", required: true, in: "path" }],
  },
  {
    name: "ledger parties",
    summary: "List the parties a unit's participant knows, with the aliases from the spec",
    route: ledgerRoutes.parties,
    arguments: [{ name: "unit", description: "The unit, such as bank-a", required: true, in: "path" }],
  },
];
