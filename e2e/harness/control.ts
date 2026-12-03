// Steps the suites take through the control API, and the checks they make on what it reports.
// Waiting polls the API, so it also works across a daemon restart; the event stream is used only
// to see transitions, such as how many times the shared hosts restarted.

import { coreRoutes, type NetworkChange, type NetworkSnapshot, type Plan, type UnitSnapshot } from "@sandtable/model";
import { ControlApiError, type ControlClient } from "@sandtable/testkit";

export const FINAL_PLAN_STATES: readonly Plan["state"][] = ["done", "failed", "cancelled"];

// Polls until `check` returns a value. Errors while the daemon cannot be reached are retried.
export async function waitUntil<T>(what: string, check: () => Promise<T | undefined>, options: { timeoutMs: number; intervalMs?: number }): Promise<T> {
  const deadline = Date.now() + options.timeoutMs;
  let last: unknown = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value !== undefined) return value;
    } catch (error) {
      if (!(error instanceof ControlApiError) && !(error instanceof TypeError)) throw error;
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 1000));
  }
  throw new Error(`timed out after ${Math.round(options.timeoutMs / 1000)} s waiting for ${what}${last ? ` (last error: ${String(last)})` : ""}`);
}

export async function waitForPlan(
  client: ControlClient,
  planId: string,
  timeoutMs: number,
  states: readonly Plan["state"][] = FINAL_PLAN_STATES,
): Promise<Plan> {
  return waitUntil(
    `plan ${planId} to be ${states.join(" or ")}`,
    async () => {
      const plan = await client.call(coreRoutes.plan, { params: { id: planId } });
      return states.includes(plan.state) ? plan : undefined;
    },
    { timeoutMs },
  );
}

export async function waitForNetwork(
  client: ControlClient,
  what: string,
  matches: (network: NetworkSnapshot) => boolean,
  timeoutMs: number,
): Promise<NetworkSnapshot> {
  return waitUntil(
    what,
    async () => {
      const network = await client.call(coreRoutes.network);
      return matches(network) ? network : undefined;
    },
    { timeoutMs, intervalMs: 2000 },
  );
}

// Approves every step that waits for approval.
export async function approveWaiting(client: ControlClient, plan: Plan): Promise<Plan> {
  const steps = plan.steps.filter((step) => step.state === "awaiting-approval").map((step) => step.id);
  if (steps.length === 0) return plan;
  return client.call(coreRoutes.approvePlan, { params: { id: plan.id }, body: { specRevision: plan.specRevision, steps } });
}

// Writes changes against the spec revision the daemon reports now, and returns the plan.
export async function change(client: ControlClient, changes: NetworkChange[]): Promise<Plan> {
  const network = await client.call(coreRoutes.network);
  return client.call(coreRoutes.changeNetwork, { body: { baseRevision: network.specRevision, changes } });
}

// Changes, approves, and waits until the plan ends.
export async function applyChanges(client: ControlClient, changes: NetworkChange[], timeoutMs: number): Promise<Plan> {
  const plan = await approveWaiting(client, await change(client, changes));
  return waitForPlan(client, plan.id, timeoutMs);
}

// Brings the network to the spec on disk: a plan from the spec, approved, run to the end. A plan from
// the spec keeps the run intents, so a network that an earlier run's close stopped, every unit of
// it, would stay stopped: it is started first, through an approved plan. A unit a suite stopped on
// purpose in a network that runs stays stopped. Returns the last plan; bringUpPlans returns each.
export async function bringUp(client: ControlClient, timeoutMs: number): Promise<Plan> {
  const plans = await bringUpPlans(client, timeoutMs);
  return plans[plans.length - 1] as Plan;
}

// The plans bringUp ran, in order: the one that started a stopped network, when it had to, and the
// one from the spec. Starting applies the spec's changes too, so a step a suite looks for, such as a
// seed step, may be in either. Stops after a plan that did not finish.
export async function bringUpPlans(client: ControlClient, timeoutMs: number): Promise<Plan[]> {
  const plans: Plan[] = [];
  const network = await client.call(coreRoutes.network);
  const units = network.units.filter((unit) => unit.inSpec);
  if (units.length > 0 && units.every((unit) => unit.intent === "stopped")) {
    const started = await applyChanges(
      client,
      units.map((unit) => ({ op: "set-intent", id: unit.id, intent: "running" })),
      timeoutMs,
    );
    plans.push(started);
    if (started.state !== "done") return plans;
  }
  const plan = await approveWaiting(client, await client.call(coreRoutes.planFromSpec));
  plans.push(await waitForPlan(client, plan.id, timeoutMs));
  return plans;
}

// Stops every unit, keeping its data: the `down` verb through the API.
export async function stopAll(client: ControlClient, timeoutMs: number): Promise<Plan | null> {
  const network = await client.call(coreRoutes.network);
  const running = network.units.filter((unit) => unit.inSpec && unit.intent === "running");
  if (running.length === 0) return null;
  return applyChanges(
    client,
    running.map((unit) => ({ op: "set-intent", id: unit.id, intent: "stopped" })),
    timeoutMs,
  );
}

export function unitOf(network: NetworkSnapshot, id: string): UnitSnapshot {
  const unit = network.units.find((item) => item.id === id);
  if (!unit) throw new Error(`no unit ${id} in the network. Units: ${network.units.map((item) => item.id).join(", ")}`);
  return unit;
}

// Everything that would show a change applied twice: a unit listed twice, two units with one
// participant or operator party, a departed instance listed twice, or a unit that is also departed
// under the same instance.
export function duplicateProblems(network: NetworkSnapshot): string[] {
  const problems: string[] = [];
  const repeated = (values: (string | null)[]): string[] => {
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const value of values) {
      if (value === null) continue;
      if (seen.has(value)) twice.add(value);
      seen.add(value);
    }
    return [...twice];
  };
  for (const id of repeated(network.units.map((unit) => unit.id))) problems.push(`unit ${id} is listed twice`);
  for (const id of repeated(network.units.map((unit) => unit.participantId))) problems.push(`participant ${id} belongs to two units`);
  for (const party of repeated(network.units.map((unit) => unit.operatorParty))) problems.push(`operator party ${party} belongs to two units`);
  for (const id of repeated(network.departed.map((unit) => unit.instanceId))) problems.push(`departed instance ${id} is listed twice`);
  for (const unit of network.units) {
    if (unit.instanceId !== null && network.departed.some((departed) => departed.instanceId === unit.instanceId))
      problems.push(`unit ${unit.id} is also departed`);
  }
  return problems;
}

// How many times the shared hosts restarted across a run of snapshots: each time some unit's
// activity becomes "restarting" after a snapshot where none was.
export function restartEpisodes(snapshots: readonly NetworkSnapshot[]): number {
  let episodes = 0;
  let restarting = false;
  for (const snapshot of snapshots) {
    const now = snapshot.units.some((unit) => unit.activity === "restarting");
    if (now && !restarting) episodes += 1;
    restarting = now;
  }
  return episodes;
}

// Participant ids by unit, to compare identities before and after.
export function identities(network: NetworkSnapshot): Record<string, string | null> {
  return Object.fromEntries(network.units.map((unit) => [unit.id, unit.participantId]));
}
