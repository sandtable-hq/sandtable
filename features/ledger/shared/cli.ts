// CLI commands of the ledger feature. The CLI builds its command table from these descriptions.

import type { CliCommand } from "@sandtable/model";
import { DEFAULT_CONTRACT_PAGE, DEFAULT_LIVE, DEFAULT_UPDATE_PAGE, ledgerRoutes, MAX_CONTRACT_PAGE, MAX_LIVE, MAX_UPDATE_PAGE } from "./routes.ts";

const PARTY = "A party alias from the spec's seed, such as alice, or a party id";
const TEMPLATE = "Module:Template, #package-name:Module:Template, or a full template id";
const AUTOMATION =
  "Leave out network automation: transactions of Splice templates that only the units' operator parties and the DSO party witnessed, such as rewards and rounds. The answer says how many it left out";

export const cliCommands: CliCommand[] = [
  {
    name: "updates",
    summary: "List a unit's updates, newest first, from Sandtable's index. Older history is read from the node",
    route: ledgerRoutes.updates,
    arguments: [
      { name: "unit", description: "The unit, such as bank-a", required: true, in: "path" },
      { name: "party", description: `Only updates this party witnessed. ${PARTY}`, required: false, in: "body", kind: "string" },
      {
        name: "after",
        description: "Only updates with an offset above this one, such as the ledger end before you acted",
        required: false,
        in: "body",
        kind: "integer",
      },
      { name: "before", description: "Only updates with an offset below this one, to page back", required: false, in: "body", kind: "integer" },
      { name: "limit", description: `How many, at most ${MAX_UPDATE_PAGE}. Default ${DEFAULT_UPDATE_PAGE}`, required: false, in: "body", kind: "integer" },
      { name: "hideAutomation", description: AUTOMATION, required: false, in: "body", kind: "boolean" },
    ],
  },
  {
    name: "tx",
    summary: "Show one update's events as the nodes return them. Without --unit, asks every participant",
    route: ledgerRoutes.lookup,
    arguments: [
      { name: "updateId", description: "The update id, the same on every participant that sees it", required: true, in: "path" },
      { name: "unit", description: "Ask only this unit", required: false, in: "body", kind: "string" },
      { name: "party", description: `The view of this party, as the node returns it for that party. ${PARTY}`, required: false, in: "body", kind: "string" },
    ],
  },
  {
    name: "acs",
    summary: "List active contracts on a unit at a stated offset. Without --offset, at the ledger end, which the output states",
    route: ledgerRoutes.activeContracts,
    arguments: [
      { name: "unit", description: "The unit, such as bank-a", required: true, in: "path" },
      { name: "party", description: `Only contracts this party is a stakeholder of. ${PARTY}`, required: false, in: "body", kind: "string" },
      { name: "template", description: `Only contracts of this template: ${TEMPLATE}`, required: false, in: "body", kind: "string" },
      { name: "offset", description: "The offset to read at. Use the same offset for every page", required: false, in: "body", kind: "integer" },
      {
        name: "pageSize",
        description: `How many, at most ${MAX_CONTRACT_PAGE}. Default ${DEFAULT_CONTRACT_PAGE}`,
        required: false,
        in: "body",
        kind: "integer",
      },
      { name: "pageToken", description: "The nextPageToken of the previous page", required: false, in: "body", kind: "string" },
    ],
  },
  {
    name: "ledger collectors",
    summary: "Show each unit's update collector: its state, how far it has read, and the record time reached per synchronizer",
    route: ledgerRoutes.collectors,
    arguments: [
      {
        name: "app",
        description: "Only the collectors of this app's validators. Several apps separated by commas",
        required: false,
        in: "query",
        kind: "string",
      },
    ],
  },
  {
    name: "privacy",
    summary:
      "Ask every participant's node about one update id: sees (with events and parties), no events, not linked then, or unknown with the reason. No events means no ledger events for the parties hosted there, not that nothing of the transaction reached that participant",
    route: ledgerRoutes.privacy,
    arguments: [{ name: "updateId", description: "The update id, seen on any participant", required: true, in: "path" }],
  },
  {
    name: "contract",
    summary:
      "Show one contract's lifecycle on a unit, read from its node: the transaction that created it with its arguments, signatories, and observers, every exercise, the one that archived it, and whether it is active. Says what the search did not cover",
    route: ledgerRoutes.contract,
    arguments: [
      { name: "unit", description: "The unit, such as bank-a", required: true, in: "path" },
      { name: "contractId", description: "The contract id", required: true, in: "path" },
      { name: "party", description: `The contract as this party sees it. ${PARTY}`, required: false, in: "body", kind: "string" },
      {
        name: "template",
        description: `The contract's template, so only updates that touch it are read: ${TEMPLATE}`,
        required: false,
        in: "body",
        kind: "string",
      },
    ],
  },
  {
    name: "lineage",
    summary:
      "Show the transactions around one: those that created the contracts it used, and those that later used the contracts it created, on this unit and, where its view ends, on the others",
    route: ledgerRoutes.lineage,
    arguments: [
      { name: "unit", description: "The unit, such as bank-a", required: true, in: "path" },
      { name: "updateId", description: "The transaction's update id", required: true, in: "path" },
      { name: "party", description: `As this party sees it. ${PARTY}`, required: false, in: "body", kind: "string" },
    ],
  },
  {
    name: "ledger types",
    summary:
      "Show a template's fields and choices with their types, read from the DARs the spec's seed names. Contracts of a template no such DAR holds are shown as the node returns them",
    route: ledgerRoutes.templateTypes,
    arguments: [{ name: "templateId", description: "The template id as the ledger reports it: <package id>:<module>:<entity>", required: true, in: "path" }],
  },
  {
    name: "ledger recent",
    summary:
      "List the newest updates across units, one entry per unit that holds each, filtered by unit, party, template, app, or workflow, with the apps each update belongs to and, when the apps list workflow specs, the workflow steps each was matched to",
    route: ledgerRoutes.live,
    arguments: [
      { name: "unit", description: "Only this unit's updates", required: false, in: "body", kind: "string" },
      { name: "party", description: `Only updates this party witnessed. ${PARTY}`, required: false, in: "body", kind: "string" },
      { name: "template", description: `Only updates that touch this template: ${TEMPLATE}`, required: false, in: "body", kind: "string" },
      { name: "limit", description: `How many, at most ${MAX_LIVE}. Default ${DEFAULT_LIVE}`, required: false, in: "body", kind: "integer" },
      {
        name: "app",
        description: "Only updates of this app: held by its validators or witnessed by its parties. Several apps separated by commas",
        required: false,
        in: "body",
        kind: "string",
      },
      {
        name: "hideAutomation",
        description: `${AUTOMATION}. An update is left out only when it is automation on every unit that holds it`,
        required: false,
        in: "body",
        kind: "boolean",
      },
      {
        name: "workflow",
        description: "Only updates matched to this workflow, as <app>/<workflow id>, such as registry/transfer. workflows check lists them",
        required: false,
        in: "body",
        kind: "string",
      },
      { name: "step", description: "With workflow: only updates matched to this step of it, by its id", required: false, in: "body", kind: "string" },
    ],
  },
  {
    name: "ledger parties",
    summary: "List the parties a unit's participant knows, with the aliases from the spec",
    route: ledgerRoutes.parties,
    arguments: [{ name: "unit", description: "The unit, such as bank-a", required: true, in: "path" }],
  },
];
