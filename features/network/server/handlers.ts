// What the network feature's routes do, written against the core's NetworkService so they are tested
// without a daemon. Each change reads the current spec revision and asks for the same change the screen
// makes through POST /api/network/changes. The answer is a plan: nothing that interrupts or deletes
// runs until that plan is approved.

import type { NetworkChange, NetworkService, NetworkSnapshot, Plan, RunIntent, UnitSnapshot } from "@sandtable/model";
import { actionLines } from "../shared/actions.ts";
import { estimateReport, runningValidators, type MemoryEstimateReport } from "../shared/estimate.ts";
import { checkNewValidatorIds, splitIds } from "../shared/ids.ts";
import {
  ESTIMATE_VALIDATORS_PARAM,
  isConfirmed,
  MAX_ESTIMATE_VALIDATORS,
  type AddValidatorsBody,
  type ConfirmBody,
  type ConnectivityAnswer,
} from "../shared/routes.ts";
import { RouteError } from "./errors.ts";

export async function estimate(network: NetworkService, query: Record<string, string>): Promise<MemoryEstimateReport> {
  const snapshot = await network.snapshot();
  const raw = query[ESTIMATE_VALIDATORS_PARAM];
  if (raw === undefined || raw === "") return estimateReport(snapshot, runningValidators(snapshot));
  if (!/^\d+$/.test(raw) || Number(raw) > MAX_ESTIMATE_VALIDATORS) {
    throw new RouteError("invalid-request", `${ESTIMATE_VALIDATORS_PARAM} is a whole number from 0 to ${MAX_ESTIMATE_VALIDATORS}, not "${raw}".`);
  }
  return estimateReport(snapshot, Number(raw));
}

async function change(network: NetworkService, snapshot: NetworkSnapshot, changes: NetworkChange[]): Promise<Plan> {
  return network.change({ baseRevision: snapshot.specRevision, changes });
}

export async function addValidators(network: NetworkService, body: AddValidatorsBody): Promise<Plan> {
  const snapshot = await network.snapshot();
  const check = checkNewValidatorIds(splitIds(body.ids), snapshot);
  if (check.problems.length > 0) {
    throw new RouteError("invalid-request", check.problems.map((problem) => problem.message).join(" "), check.problems);
  }
  return change(
    network,
    snapshot,
    check.ids.map((id) => ({ op: "add-validator", id })),
  );
}

function validatorInSpec(snapshot: NetworkSnapshot, id: string, what = "parked, brought back, or removed"): UnitSnapshot {
  const unit = snapshot.units.find((u) => u.id === id);
  if (!unit) throw new RouteError("not-found", `There is no unit named ${id}.`);
  if (unit.kind !== "validator") throw new RouteError("invalid-request", `${id} is the ${unit.kind}. Only validators are ${what}.`);
  if (!unit.inSpec) {
    throw new RouteError(
      "invalid-request",
      `${id} is not in the spec any more. A plan from the spec removes it once that plan is approved, or put it back in the spec to keep it.`,
    );
  }
  return unit;
}

// Parks a validator, or brings a parked one back. A validator that is offline can be parked; it is
// brought online, not back.
export async function setIntent(network: NetworkService, id: string, intent: Exclude<RunIntent, "offline">): Promise<Plan> {
  const snapshot = await network.snapshot();
  const unit = validatorInSpec(snapshot, id);
  if (intent === "stopped" && unit.intent === "stopped") throw new RouteError("invalid-request", `${id} is parked already.`);
  if (intent === "running" && unit.intent === "offline") throw new RouteError("invalid-request", `${id} is offline, not parked: bring it online instead.`);
  if (intent === "running" && unit.intent === "running") throw new RouteError("invalid-request", `${id} is not parked, so there is nothing to bring back.`);
  return change(network, snapshot, [{ op: "set-intent", id, intent }]);
}

const OFFLINE_SV = "taken offline: the sv unit's participant, sequencer, and mediator are the synchronizer every validator connects to";

// Takes a validator offline (PLAN.md section 6.7). Its plan is safe and runs at once, so without
// `confirm` this only says what it interrupts and changes nothing. A validator whose intent is
// offline but whose status says it is connected again, or cannot be read, may be taken offline again.
export async function takeOffline(network: NetworkService, id: string, body: ConfirmBody): Promise<ConnectivityAnswer> {
  const snapshot = await network.snapshot();
  const unit = validatorInSpec(snapshot, id, OFFLINE_SV);
  if (unit.instanceId === null) throw new RouteError("invalid-request", `${id} has not been created yet, so it has no participant to disconnect.`);
  if (unit.intent === "stopped") {
    throw new RouteError("invalid-request", `${id} is parked: its participant is not running, so there is nothing to disconnect. Bring it back first.`);
  }
  if (unit.intent === "offline" && unit.status === "stopped") throw new RouteError("invalid-request", `${id} is offline already.`);
  const statement = [
    ...(unit.intent === "offline" ? [`${id} should be offline, but its status is ${unit.status}: this disconnects it again.`] : []),
    ...actionLines("offline", unit),
  ];
  if (!isConfirmed(body)) {
    return {
      unit: id,
      action: "offline",
      statement: [...statement, "Nothing was changed. Confirm to take it offline: the plan runs at once, because every step is safe."],
      plan: null,
    };
  }
  return { unit: id, action: "offline", statement, plan: await change(network, snapshot, [{ op: "set-intent", id, intent: "offline" }]) };
}

// Brings an offline validator back online. It interrupts nothing, so it needs no confirmation.
export async function bringOnline(network: NetworkService, id: string): Promise<ConnectivityAnswer> {
  const snapshot = await network.snapshot();
  const unit = validatorInSpec(snapshot, id, OFFLINE_SV);
  if (unit.intent === "stopped") throw new RouteError("invalid-request", `${id} is parked, not offline: bring it back instead.`);
  if (unit.intent !== "offline") throw new RouteError("invalid-request", `${id} is not offline.`);
  return {
    unit: id,
    action: "online",
    statement: actionLines("online", unit),
    plan: await change(network, snapshot, [{ op: "set-intent", id, intent: "running" }]),
  };
}

export async function removeValidator(network: NetworkService, id: string): Promise<Plan> {
  const snapshot = await network.snapshot();
  validatorInSpec(snapshot, id);
  return change(network, snapshot, [{ op: "remove-unit", id }]);
}
