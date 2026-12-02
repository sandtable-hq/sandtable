// CLI commands for the deploy routes (PLAN.md section 10.6). The CLI builds its command table from
// these and puts each argument where `in` says, read by its `kind`: lists are comma-separated, flags
// are given alone (`--preview`) or as `--vetAllPackages=false`, JSON is parsed, and a DAR's path is
// made absolute against the directory the CLI runs in. The request schemas accept the same values
// from other clients as strings too (requests.ts).

import type { CliArgument, CliCommand } from "@sandtable/model";
import { deployRoutes } from "./routes.ts";

const on = { name: "on", description: "The validator", required: true, in: "body", kind: "string" } as const;
const userId = {
  name: "userId",
  description: "The user to act as. Defaults to Sandtable's own user",
  required: false,
  in: "body",
  kind: "string",
} as const;
const commandId = {
  name: "commandId",
  description: "Reuse one to get an earlier submission's outcome without submitting twice",
  required: false,
  in: "body",
  kind: "string",
} as const;
const actAs = { name: "actAs", description: "Aliases or party ids, comma-separated", required: true, in: "body", kind: "list" } as const;
const readAs = { name: "readAs", description: "Aliases or party ids, comma-separated", required: false, in: "body", kind: "list" } as const;

// The app filter (PLAN.md v6, phase A8): an app id, or several separated by commas.
function appArgument(what: string): CliArgument {
  return { name: "app", description: `${what}. Several apps separated by commas`, required: false, in: "query", kind: "string" };
}

export const cliCommands: CliCommand[] = [
  {
    name: "deploy dar",
    summary: "Upload a DAR to validators and vet its packages. Adds packages, interrupts nothing, and leaves the spec as it is",
    route: deployRoutes.uploadDar,
    destructive: false,
    arguments: [
      { name: "path", description: "The DAR file, relative to the current directory", required: true, in: "body", kind: "file" },
      { name: "on", description: "Validators to upload to, comma-separated", required: true, in: "body", kind: "list" },
      {
        name: "vetAllPackages",
        description: "Vet every package of the DAR. On by default: --vetAllPackages=false uploads without vetting",
        required: false,
        in: "body",
        kind: "boolean",
      },
      {
        name: "synchronizerId",
        description: "The synchronizer to vet on, when a validator is connected to more than one",
        required: false,
        in: "body",
        kind: "string",
      },
    ],
  },
  {
    name: "deploy dars",
    summary: "List the DARs Sandtable knows, whether each is in the spec, and which validators have it",
    route: deployRoutes.dars,
    arguments: [appArgument("Only this app's validators, and the DARs its spec declares or they hold")],
  },
  {
    name: "deploy packages",
    summary: "List the packages a validator has, with names and versions where the node reports them",
    route: deployRoutes.packages,
    arguments: [{ name: "unit", description: "The validator", required: true, in: "path", kind: "string" }],
  },
  {
    name: "party add",
    summary: "Allocate a party on a validator, with its alias as the hint, and let Sandtable's user act as it. The spec is not changed",
    route: deployRoutes.allocateParty,
    destructive: false,
    arguments: [
      { name: "alias", description: "The party's alias, which becomes its hint", required: true, in: "body", kind: "string" },
      { ...on, description: "The validator that hosts it" },
      {
        name: "synchronizerId",
        description: "Needed when the validator is connected to more than one synchronizer",
        required: false,
        in: "body",
        kind: "string",
      },
    ],
  },
  {
    name: "party list",
    summary: "List the local parties of every validator, and whether each is in the spec",
    route: deployRoutes.parties,
    arguments: [appArgument("Only this app's validators and their parties")],
  },
  {
    name: "user add",
    summary: "Create a ledger user with party rights, or grant the missing rights to one that exists. The spec is not changed",
    route: deployRoutes.createUser,
    destructive: false,
    arguments: [
      { name: "id", description: "The user id", required: true, in: "body", kind: "string" },
      on,
      { name: "primaryParty", description: "Alias or party id", required: false, in: "body", kind: "string" },
      { ...actAs, required: false },
      readAs,
    ],
  },
  {
    name: "user list",
    summary: "List the users of every validator with their rights, and whether each is in the spec",
    route: deployRoutes.users,
    arguments: [appArgument("Only this app's validators and their users")],
  },
  {
    name: "submit create",
    summary: "Create a contract and wait for the transaction. A committed transaction cannot be undone",
    route: deployRoutes.submit,
    destructive: false,
    arguments: [
      { ...on, description: "The validator to submit through" },
      actAs,
      { name: "templateId", description: '"#<package name>:<Module>:<Template>"', required: true, in: "body", kind: "string" },
      { name: "arguments", description: "The create arguments as a JSON object", required: true, in: "body", kind: "json" },
      readAs,
      userId,
      commandId,
    ],
  },
  {
    name: "submit exercise",
    summary: "Exercise a choice on a contract and wait for the transaction. A committed transaction cannot be undone",
    route: deployRoutes.submit,
    destructive: true,
    arguments: [
      { ...on, description: "The validator to submit through" },
      actAs,
      { name: "templateId", description: "The contract's template or interface id", required: true, in: "body", kind: "string" },
      { name: "contractId", description: "The contract", required: true, in: "body", kind: "string" },
      { name: "choice", description: "The choice name", required: true, in: "body", kind: "string" },
      { name: "arguments", description: "The choice argument as a JSON object. Defaults to {}", required: false, in: "body", kind: "json" },
      readAs,
      userId,
      commandId,
    ],
  },
  {
    name: "deploy watch",
    summary: "Show watch mode: whether it is on, which Daml projects it watches for which seed DARs, whether dpm was found, and the last builds",
    route: deployRoutes.watch,
    arguments: [],
  },
  {
    name: "deploy watch start",
    summary:
      "Turn watch mode on: after every change to a seed DAR's Daml sources, build it with your dpm, write the DAR the spec names, and upload and vet it on the validators the spec names. For your session only",
    route: deployRoutes.watchStart,
    arguments: [],
  },
  {
    name: "deploy watch stop",
    summary: "Turn watch mode off. A build that runs is stopped, and nothing more is uploaded",
    route: deployRoutes.watchStop,
    arguments: [],
  },
  {
    name: "deploy watch build",
    summary: "Build and upload now, without waiting for a change, while watch mode is on. For your session only",
    route: deployRoutes.watchBuild,
    arguments: [
      { name: "dar", description: "The seed DAR's path as the spec writes it. Every watched one when left out", required: false, in: "body", kind: "string" },
    ],
  },
  {
    name: "deploy watch bump",
    summary:
      "Change the version in the daml.yaml that builds a seed DAR to the next patch version, so a validator takes a changed package. Watch mode never does this by itself. For your session only",
    route: deployRoutes.watchBump,
    arguments: [
      { name: "dar", description: "The seed DAR's path as the spec writes it", required: true, in: "body", kind: "string" },
      {
        name: "from",
        description: "The version you expect daml.yaml to say. Nothing is written when it says another",
        required: false,
        in: "body",
        kind: "string",
      },
    ],
  },
  {
    name: "spec add",
    summary: "Add a party, user, or DAR made through Sandtable to the spec's seed, and show the plan for the new revision",
    route: deployRoutes.adopt,
    destructive: false,
    arguments: [
      { name: "kind", description: "party, user, or dar", required: true, in: "body", kind: "string" },
      { name: "id", description: "Party id or alias, user id, or DAR checksum", required: true, in: "body", kind: "string" },
      {
        name: "on",
        description: "The validator. For a DAR, the validators, comma-separated, which default to every one that has it",
        required: false,
        in: "body",
        kind: "list",
      },
      { name: "preview", description: "Show the changes without writing them", required: false, in: "body", kind: "boolean" },
    ],
  },
];
