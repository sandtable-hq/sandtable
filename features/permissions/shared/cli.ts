// CLI commands for the permissions routes (PLAN.md section 10.6). The CLI builds its command table
// from these: positional words fill the arguments in the order written here, and any argument can
// also be given as --<name> <value>. Rights are written as in rights.ts: "actAs:alice",
// "read-as:alice::1220…", "participantAdmin". Several rights are one comma-separated value.
//
//   sandtable users [--unit bank-a]
//   sandtable user create alice-app --on bank-a --rights actAs:alice,readAs:bob
//   sandtable grant alice-app readAs:bob --on bank-a
//   sandtable revoke alice-app actAs:alice --on bank-a                  says what stops working
//   sandtable revoke alice-app actAs:alice --on bank-a --confirm        revokes
//   sandtable user delete alice-app --on bank-a                         says what stops working
//   sandtable user delete alice-app --on bank-a --confirm               deletes
//   sandtable can alice-app act-as alice --on bank-a [--prove]
//   sandtable party access alice [--unit bank-a]
//   sandtable user adopt alice-app --on bank-a [--preview]

import type { CliCommand } from "@sandtable/model";
import { permissionsRoutes } from "./routes.ts";

const user = { name: "user", description: "The user id", required: true, in: "body", kind: "string" } as const;
const on = { name: "on", description: "The validator", required: true, in: "body", kind: "string" } as const;
// The app filter (PLAN.md v6, phase A8).
const app = {
  name: "app",
  description: "Only what belongs to this app, by the id its app spec gives it. Several separated by commas",
  required: false,
  in: "query",
  kind: "string",
} as const;

export const cliCommands: CliCommand[] = [
  {
    name: "users",
    summary: "List the users of every validator with their rights, and whether the spec has them",
    route: permissionsRoutes.users,
    arguments: [{ name: "unit", description: "Only this validator", required: false, in: "query" }, app],
  },
  {
    name: "user create",
    summary: "Create a ledger user with any rights, or grant the rights it lacks to one that exists. The spec is not changed",
    route: permissionsRoutes.createUser,
    destructive: false,
    arguments: [
      { name: "id", description: "The user id", required: true, in: "body", kind: "string" },
      on,
      { name: "rights", description: "Rights, comma-separated, such as actAs:alice,readAs:bob,participantAdmin", required: false, in: "body", kind: "list" },
      { name: "primaryParty", description: "An alias or party id hosted on the validator", required: false, in: "body", kind: "string" },
    ],
  },
  {
    name: "grant",
    summary: "Grant rights to a user. Adds access, interrupts nothing, and leaves the spec as it is",
    route: permissionsRoutes.grant,
    destructive: false,
    arguments: [
      user,
      { name: "rights", description: "Rights, comma-separated, such as actAs:alice or readAsAnyParty", required: true, in: "body", kind: "list" },
      on,
    ],
  },
  {
    name: "revoke",
    summary: "Say what stops working if rights are revoked from a user. With --confirm, revoke them",
    route: permissionsRoutes.revoke,
    destructive: true,
    arguments: [
      user,
      { name: "rights", description: "Rights, comma-separated, such as actAs:alice", required: true, in: "body", kind: "list" },
      on,
      { name: "confirm", description: "Revoke them. Without it nothing is revoked", required: false, in: "body", kind: "boolean" },
    ],
  },
  {
    name: "user delete",
    summary: "Say what stops working if a user is deleted, with its rights. With --confirm, delete it",
    route: permissionsRoutes.deleteUser,
    destructive: true,
    arguments: [user, on, { name: "confirm", description: "Delete it. Without it nothing is deleted", required: false, in: "body", kind: "boolean" }],
  },
  {
    name: "can",
    summary: "Say whether a user can act, read, or execute as a party, or administer the participant, and why. Changes nothing",
    route: permissionsRoutes.check,
    arguments: [
      user,
      {
        name: "ability",
        description: "act-as, read-as, execute-as, act-as-any-party, read-as-any-party, execute-as-any-party, or participant-admin",
        required: true,
        in: "body",
        kind: "string",
      },
      { name: "party", description: "The alias or party id, for act-as, read-as, and execute-as", required: false, in: "body", kind: "string" },
      on,
      { name: "prove", description: "Also try a harmless read with the user's own token", required: false, in: "body", kind: "boolean" },
    ],
  },
  {
    name: "party access",
    summary: "List which users can act, read, or execute as each party, on each validator",
    route: permissionsRoutes.parties,
    arguments: [
      { name: "party", description: "One party, by alias or id", required: false, in: "query" },
      { name: "unit", description: "Only parties hosted on this validator", required: false, in: "query" },
      app,
    ],
  },
  {
    name: "user adopt",
    summary: "Add a user made through Sandtable to the spec's seed, with the parties its rights name, and show the plan",
    route: permissionsRoutes.adoptUser,
    destructive: false,
    arguments: [user, on, { name: "preview", description: "Show the changes without writing them", required: false, in: "body", kind: "boolean" }],
  },
];
