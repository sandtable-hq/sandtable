// Routes the network feature adds under /api/network, next to the core's own `/api/network` and
// `/api/network/changes` (coreRoutes in @sandtable/model).
//
// The screen uses the core routes for everything it changes, with the revision it was looking at.
// These routes are for the CLI, whose commands take plain arguments (CliCommand in the model): each
// one reads the current spec revision and asks the core's NetworkService for the same change the
// screen would make. The result is a plan, and its disruptive and destructive steps still wait for an
// approval that names them and the revision.

import { z } from "zod";
import { route, type NoParams, type Plan } from "@sandtable/model";
import type { MemoryEstimateReport } from "./estimate.ts";

// One string with ids separated by commas or spaces, as a command line gives it, or a list.
export const AddValidatorsBodySchema = z.strictObject({
  ids: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
});
export type AddValidatorsBody = z.infer<typeof AddValidatorsBodySchema>;

// Taking a validator offline runs at once, because every step of its plan is safe, so a client says
// first what it interrupts: without `confirm` the route changes nothing and answers with that.
// "true" and "false" as text too, as a command line gives them.
export const ConfirmBodySchema = z.strictObject({ confirm: z.union([z.boolean(), z.enum(["true", "false"])]).optional() }).optional();
export type ConfirmBody = z.infer<typeof ConfirmBodySchema>;

export function isConfirmed(body: ConfirmBody): boolean {
  return body?.confirm === true || body?.confirm === "true";
}

// What taking a validator offline, or bringing it online, answers: what it does and interrupts, as
// the screen says before asking, and the plan it made, which runs at once. The plan is null when
// nothing was asked for yet: taking a validator offline without `confirm`.
export interface ConnectivityAnswer {
  unit: string;
  action: "offline" | "online";
  statement: string[];
  plan: Plan | null;
}

// The query parameter of the estimate: running validators in the network to estimate. Without it,
// the network as it runs now.
export const ESTIMATE_VALIDATORS_PARAM = "validators";
// Far beyond what the reference machine holds. Keeps a typo from becoming a silly number.
export const MAX_ESTIMATE_VALIDATORS = 200;

export const networkRoutes = {
  estimate: route<NoParams, undefined, MemoryEstimateReport>("GET", "/api/network/estimate"),
  addValidators: route<NoParams, AddValidatorsBody, Plan>("POST", "/api/network/validators"),
  parkUnit: route<{ id: string }, undefined, Plan>("POST", "/api/network/units/:id/park"),
  resumeUnit: route<{ id: string }, undefined, Plan>("POST", "/api/network/units/:id/resume"),
  offlineUnit: route<{ id: string }, ConfirmBody, ConnectivityAnswer>("POST", "/api/network/units/:id/offline"),
  onlineUnit: route<{ id: string }, undefined, ConnectivityAnswer>("POST", "/api/network/units/:id/online"),
  removeUnit: route<{ id: string }, undefined, Plan>("POST", "/api/network/units/:id/remove"),
} as const;
