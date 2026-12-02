// The network feature's CLI commands. The CLI builds its command table from these descriptions
// without knowing the feature (PLAN.md section 10.6). Every command that changes the network makes
// a plan and runs nothing that interrupts or deletes: its summary says what the plan will cost once
// it is approved.
//
// Taking a validator offline restarts nothing, so its plan is safe and runs at once. So `offline`
// without --confirm only prints what it would interrupt, and changes nothing:
//
//   sandtable offline bank-a              says what going offline interrupts
//   sandtable offline bank-a --confirm    takes it offline
//   sandtable online bank-a               brings it back online, which interrupts nothing

import type { CliCommand } from "@sandtable/model";
import { RESTART_INTERRUPTS, SHARED_RESTART, offlineInterrupts } from "./actions.ts";
import { ESTIMATE_VALIDATORS_PARAM, networkRoutes } from "./routes.ts";

const PLAN_ONLY = "Makes a plan and runs nothing until it is approved.";

export const cliCommands: CliCommand[] = [
  {
    name: "add",
    summary: `Add one or more validators in one plan. ${PLAN_ONLY} When it runs: ${SHARED_RESTART}`,
    route: networkRoutes.addValidators,
    destructive: false,
    arguments: [
      {
        name: "ids",
        description: "Validator ids, separated by commas or spaces, such as bank-a,bank-b",
        required: true,
        in: "body",
        kind: "list",
        variadic: true,
      },
    ],
  },
  {
    name: "park",
    summary: `Park a validator: leave it out of the running configuration, keeping its databases, onboarding secret, and port block. ${PLAN_ONLY} When it runs: ${SHARED_RESTART}`,
    route: networkRoutes.parkUnit,
    destructive: true,
    arguments: [{ name: "id", description: "The validator to park", required: true, in: "path" }],
  },
  {
    name: "resume",
    summary: `Bring a parked validator back, with the same identity. ${PLAN_ONLY} When it runs: ${SHARED_RESTART}`,
    route: networkRoutes.resumeUnit,
    destructive: false,
    arguments: [{ name: "id", description: "The parked validator to bring back", required: true, in: "path" }],
  },
  {
    name: "offline",
    summary:
      `Take a validator offline: disconnect its participant from its synchronizers, with no restart. Without --confirm it only says what that ` +
      `interrupts and changes nothing. With it, the plan runs at once, since every step is safe. Interrupts: ${offlineInterrupts("the validator")} Nothing is lost.`,
    route: networkRoutes.offlineUnit,
    destructive: true,
    arguments: [
      { name: "id", description: "The validator to take offline", required: true, in: "path" },
      { name: "confirm", description: "Take it offline. Without it, nothing changes", required: false, in: "body", kind: "boolean" },
    ],
  },
  {
    name: "online",
    summary:
      "Bring a validator that is offline back online: connect its participant to its synchronizers again, with no restart. Interrupts nothing; the plan runs at once.",
    route: networkRoutes.onlineUnit,
    destructive: false,
    arguments: [{ name: "id", description: "The offline validator to bring online", required: true, in: "path" }],
  },
  {
    name: "remove",
    summary:
      `Remove a validator. ${PLAN_ONLY} When it is approved and runs, it deletes the validator's two databases with all its ledger data and keys, ` +
      `its onboarding secret, and its port block. Its license and party hostings stay on the synchronizer. ${RESTART_INTERRUPTS}`,
    route: networkRoutes.removeUnit,
    destructive: true,
    arguments: [{ name: "id", description: "The validator to remove", required: true, in: "path" }],
  },
  {
    name: "estimate",
    summary: "Estimate the memory of the network with a number of running validators, and whether it fits in what Docker has. Changes nothing.",
    route: networkRoutes.estimate,
    arguments: [
      {
        name: ESTIMATE_VALIDATORS_PARAM,
        description: "Running validators to estimate for. Defaults to the network as it runs now",
        required: false,
        in: "query",
      },
    ],
  },
];
