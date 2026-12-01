// What the mock daemon starts with: the network in fixtures.ts and one plan waiting for approval,
// which adds bank-c and restarts the shared processes. The plan comes from the same builder that
// answers POST /api/network/changes.

import type { NetworkChange, NetworkSnapshot, Plan } from "@sandtable/model";
import { planChanges, type PlannedChange } from "./changes.ts";
import { initialNetwork } from "./fixtures.ts";

export const INITIAL_PLAN_ID = "plan-0007";

export interface Scenario {
  network: NetworkSnapshot;
  plans: PlannedChange[];
  /** Changes in the spec that have not run yet. */
  unapplied: NetworkChange[];
}

export function initialScenario(now: Date): Scenario {
  const network = initialNetwork(now);
  const unapplied: NetworkChange[] = [{ op: "add-validator", id: "bank-c" }];
  const addBankC = planChanges(network, unapplied, {
    id: INITIAL_PLAN_ID,
    specRevision: network.specRevision,
    createdAt: now.toISOString(),
  });
  return { network, plans: [addBankC], unapplied };
}

/** The plan the mock starts with. */
export function initialPlan(now: Date): Plan {
  const [first] = initialScenario(now).plans;
  if (!first) throw new Error("the mock scenario has no plan");
  return first.plan;
}
