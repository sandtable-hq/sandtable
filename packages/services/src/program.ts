// The steps of a plan, built from its spec and decisions (PLAN.md section 7.5, model units.ts). In
// order:
//
// 1. Recording run intents, and condemning the units to remove.
// 2. Each round: creating new unit instances, the joining and leaving units' `prepare` steps, a
//    pre-flight check, the layout's `apply` steps, the layout's `release` steps for the units that
//    left the running configuration in this round, then the units' `settle` steps.
// 3. Connectivity (PLAN.md section 6.7): units coming online are connected to their synchronizers
//    again, and then recorded as running; units that are to be offline are disconnected.
// 4. Seed: every seeded unit's parties, then users and rights, then DARs (section 7.6).
// 5. Removed units that were not running: their `release` steps, then their leave steps.
// 6. Forgetting each removed instance, if its leave steps did not already, and stopping the hosts
//    when the network stops.
//
// Releasing comes before the leaving unit's settle steps: a validator's settle forgets its instance,
// and its databases are dropped only once the hosts run without it (PLAN.md section 6.7).
//
// Connectivity comes after every round, because starting or restarting the hosts connects every
// participant again by itself, and before seed, which needs a unit coming online connected. A unit
// coming online is recorded as running only once it is connected, so a failure leaves it offline,
// with the action that brings it online still offered.
//
// Step ids are "<unit>:<step>" for a unit's steps, "apply/<step>" (or "apply-<round>/<step>") for the
// layout's, and "network/stop". The same spec and decisions always give the same steps with the same
// ids, which is what lets an operation resume after a crash.

import type { ConnectivityDirection, NetworkSpec, PlanStep, PreflightResult, RunIntent, StepClass, StepContext, StepDef, UnitSteps } from "@sandtable/model";
import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { kindOf, type NetworkContext } from "./context.ts";
import { destroyProblems } from "./ownership.ts";
import type { PlanDecisions } from "./plan-record.ts";
import { contributionOf, renderReady, runningConfiguration, unitSpecOf, type Rendering } from "./render.ts";

export type Phase = "intent" | "condemn" | "create" | "prepare" | "apply" | "settle" | "release" | "connectivity" | "seed" | "forget" | "stop";

export interface ProgramStep {
  id: string;
  phase: Phase;
  // The round a create, prepare, apply, release, or settle step belongs to.
  round: number | null;
  unit: string | null;
  def: StepDef;
  class: StepClass;
  title: string;
  interrupts: string | null;
  loses: string | null;
  // Acting again after a crash is harmless even when the probe cannot tell, such as a check.
  repeatable: boolean;
  // The step that restarts the hosts, while the hosts' units show as restarting.
  restart: boolean;
  // The layout's step that starts or restarts the hosts, whatever the change costs.
  hostsStep: boolean;
}

// What the engine gives the steps it adds itself.
export interface RunHooks {
  // The configuration of the round being applied, or null before it is rendered.
  rendering(): Rendering | null;
  preflighted(result: PreflightResult): void;
}

export const IDLE_HOOKS: RunHooks = { rendering: () => null, preflighted: () => undefined };

const SHORT_DEADLINE_MS = 60_000;

// A unit's step id: unit kinds already name theirs "<unit>:<step>".
export function unitStepId(unit: string, id: string): string {
  return id.startsWith(`${unit}:`) ? id : `${unit}:${id}`;
}

export function buildProgram(ctx: NetworkContext, spec: NetworkSpec, decisions: PlanDecisions, hooks: RunHooks): ProgramStep[] {
  const steps: ProgramStep[] = [];
  const seen = new Set<string>();
  const add = (
    id: string,
    step: Omit<ProgramStep, "id" | "title" | "interrupts" | "loses" | "repeatable" | "restart" | "hostsStep"> &
      Partial<Pick<ProgramStep, "title" | "interrupts" | "loses" | "repeatable" | "restart" | "hostsStep">>,
  ): void => {
    let unique = id;
    for (let n = 2; seen.has(unique); n++) unique = `${id}-${n}`;
    seen.add(unique);
    steps.push({
      id: unique,
      title: step.def.title,
      interrupts: step.def.interrupts,
      loses: step.def.loses,
      repeatable: false,
      restart: false,
      hostsStep: false,
      ...step,
    });
  };
  const addUnitSteps = (unit: string, defs: StepDef[], phase: Phase, round: number | null): void => {
    for (const def of defs) add(unitStepId(unit, def.id), { phase, round, unit, def, class: def.class });
  };

  const kindOfUnit = (id: string): string =>
    spec.units.find((unit) => unit.id === id)?.kind ??
    decisions.removals.find((removal) => removal.id === id)?.kind ??
    decisions.creates.find((create) => create.id === id)?.kind ??
    "validator";
  const stepsOf = (id: string, action: "join" | "leave" | "seed"): UnitSteps =>
    kindOf(ctx.kinds, kindOfUnit(id)).steps(action, unitSpecOf(spec, id, kindOfUnit(id)));
  const releaseOf = (id: string): StepDef[] => {
    const removal = decisions.removals.find((item) => item.id === id);
    if (removal === undefined) return [];
    const ref = { id: removal.id, kind: removal.kind, block: removal.block, secret: null };
    return ctx.layout.release(unitSpecOf(spec, removal.id, removal.kind), contributionOf(ctx, spec, ref));
  };
  const svId = spec.units.find((unit) => unit.kind === "sv")?.id;
  const comingOnline = new Set(decisions.online);
  const addIntent = (change: PlanDecisions["intents"][number], phase: Phase): void => {
    add(`${change.id}:intent`, {
      phase,
      round: null,
      unit: change.id,
      def: intentStep(change.id, change.intent, change.id === svId, comingOnline.has(change.id)),
      class: change.class,
      repeatable: true,
    });
  };

  for (const change of decisions.intents) if (!comingOnline.has(change.id)) addIntent(change, "intent");

  for (const removal of decisions.removals) {
    add(`${removal.id}:condemn`, {
      phase: "condemn",
      round: null,
      unit: removal.id,
      def: condemnStep(ctx, removal.id, removal.instanceId),
      class: "destructive",
      repeatable: true,
    });
  }

  const left = new Set<string>();
  decisions.rounds.forEach((round, index) => {
    const scope = decisions.rounds.length > 1 ? `apply-${index + 1}` : "apply";
    for (const id of round.joins) {
      const create = decisions.creates.find((item) => item.id === id);
      if (create !== undefined) add(`${id}:create`, { phase: "create", round: index, unit: id, def: createStep(create), class: "safe", repeatable: true });
    }
    const joining = round.joins.map((id) => ({ id, steps: stepsOf(id, "join") }));
    const leaving = round.leaves.map((id) => ({ id, steps: stepsOf(id, "leave") }));
    for (const { id, steps: unit } of [...joining, ...leaving]) addUnitSteps(id, unit.prepare, "prepare", index);
    if (round.apply) {
      if (round.preflight)
        add(`${scope}/preflight`, { phase: "apply", round: index, unit: null, def: preflightStep(ctx, spec, hooks), class: "safe", repeatable: true });
      const defs = ctx.layout.apply();
      const restartIndex = restartStepIndex(defs);
      defs.forEach((def, position) => {
        if (position !== restartIndex) {
          add(`${scope}/${def.id}`, { phase: "apply", round: index, unit: null, def, class: def.class });
          return;
        }
        // What a restart costs depends on the change, so the layout's classification sets its class.
        const restarting = round.cost.restarts.length > 0;
        add(`${scope}/${def.id}`, {
          phase: "apply",
          round: index,
          unit: null,
          def,
          class: def.class === "destructive" ? "destructive" : round.cost.class,
          interrupts: restarting
            ? (def.interrupts ?? `Restarts ${round.cost.restarts.join(", ")}: every node is away for about ${round.cost.expectedSeconds} seconds`)
            : null,
          restart: restarting,
          hostsStep: true,
        });
      });
    }
    for (const { id } of leaving) {
      addUnitSteps(id, releaseOf(id), "release", index);
      left.add(id);
    }
    for (const { id, steps: unit } of [...joining, ...leaving]) addUnitSteps(id, unit.settle, "settle", index);
  });

  // Connectivity. Disconnecting or connecting again is harmless to repeat, so a step interrupted by a
  // crash runs again instead of waiting for a decision.
  const connectivityOf = (id: string, direction: ConnectivityDirection): StepDef[] =>
    kindOf(ctx.kinds, kindOfUnit(id)).connectivity?.(direction, unitSpecOf(spec, id, kindOfUnit(id))) ?? [];
  const addConnectivity = (id: string, direction: ConnectivityDirection): void => {
    for (const def of connectivityOf(id, direction))
      add(unitStepId(id, def.id), { phase: "connectivity", round: null, unit: id, def, class: def.class, repeatable: true });
  };
  for (const id of decisions.online) {
    addConnectivity(id, "online");
    const change = decisions.intents.find((item) => item.id === id);
    if (change !== undefined) addIntent(change, "connectivity");
  }
  for (const id of decisions.offline) addConnectivity(id, "offline");

  // Seed, once every unit has joined. A unit kind lists its seed steps in the order of section 7.6,
  // parties, then users and rights, then DARs, and each position runs for every unit before the
  // next, so a user is granted rights only once every party exists.
  const seeding = decisions.seeds.map((id) => {
    const seed = stepsOf(id, "seed");
    return { id, steps: [...seed.prepare, ...seed.settle] };
  });
  const positions = Math.max(0, ...seeding.map((unit) => unit.steps.length));
  for (let position = 0; position < positions; position++) {
    for (const { id, steps: unit } of seeding) {
      const def = unit[position];
      if (def !== undefined) addUnitSteps(id, [def], "seed", null);
    }
  }

  // Removed units that were not in the running configuration: nothing to restart for them.
  for (const removal of decisions.removals) {
    if (left.has(removal.id)) continue;
    addUnitSteps(removal.id, releaseOf(removal.id), "release", null);
    const leave = stepsOf(removal.id, "leave");
    addUnitSteps(removal.id, [...leave.prepare, ...leave.settle], "settle", null);
  }

  for (const removal of decisions.removals) {
    add(`${removal.id}:forget`, { phase: "forget", round: null, unit: removal.id, def: forgetStep(ctx, removal), class: "safe", repeatable: true });
  }

  if (decisions.stop) add("network/stop", { phase: "stop", round: null, unit: null, def: stopStep(ctx, spec), class: "disruptive", repeatable: true });
  if (decisions.destroy === true)
    add("network/destroy", { phase: "stop", round: null, unit: null, def: destroyStep(ctx, spec), class: "destructive", repeatable: true });

  return steps;
}

// The step that starts or restarts the hosts: the one the layout marks with `restartsHosts`. A
// layout that marks none is read the old way: the first step that says what it interrupts, or else
// the first that is not safe.
export function restartStepIndex(defs: StepDef[]): number {
  const marked = defs.findIndex((def) => def.restartsHosts === true);
  if (marked !== -1) return marked;
  const interrupting = defs.findIndex((def) => def.interrupts !== null);
  return interrupting !== -1 ? interrupting : defs.findIndex((def) => def.class !== "safe");
}

export function planStepsOf(program: ProgramStep[]): PlanStep[] {
  return program.map((step) => ({
    id: step.id,
    class: step.class,
    title: step.title,
    unit: step.unit,
    interrupts: step.interrupts,
    loses: step.loses,
    state: step.class === "safe" ? "pending" : "awaiting-approval",
    detail: null,
  }));
}

// Records a unit's run intent. Taking a unit offline and bringing it online are said by their
// connectivity steps, which do the work; this step only remembers which it is to be.
function intentStep(id: string, intent: RunIntent, isSv: boolean, online: boolean): StepDef {
  const title = isSv
    ? intent === "stopped"
      ? "Record that the network should stop"
      : "Record that the network should run"
    : intent === "stopped"
      ? `Park ${id}`
      : intent === "offline"
        ? `Record that ${id} is to be offline`
        : online
          ? `Record that ${id} is online again`
          : `Bring ${id} back`;
  return {
    id: "intent",
    class: "safe",
    title,
    interrupts: !isSv && intent === "stopped" ? `${id} stops. Its databases, onboarding secret, and port block are kept` : null,
    loses: null,
    deadlineMs: SHORT_DEADLINE_MS,
    // A unit not in state has nothing to record.
    probe: async (ctx) => (ctx.state.units[id] === undefined || ctx.state.units[id].intent === intent ? "done" : "not-done"),
    act: async (ctx) => {
      const unit = ctx.state.units[id];
      if (unit !== undefined) unit.intent = intent;
    },
  };
}

function createStep(create: PlanDecisions["creates"][number]): StepDef {
  return {
    id: "create",
    class: "safe",
    title: `Create ${create.id}, port block ${create.block}`,
    interrupts: null,
    loses: null,
    deadlineMs: SHORT_DEADLINE_MS,
    probe: async (ctx) => (ctx.state.units[create.id]?.instanceId === create.instanceId ? "done" : "not-done"),
    act: async (ctx) => {
      const existing = ctx.state.units[create.id];
      if (existing !== undefined) throw new Error(`${create.id} still has instance ${existing.instanceId}. Its removal has to finish first`);
      ctx.state.units[create.id] = { instanceId: create.instanceId, kind: create.kind, intent: "running", block: create.block, parties: {}, seed: {} };
    },
  };
}

function condemnStep(ctx: NetworkContext, id: string, instanceId: string): StepDef {
  return {
    id: "condemn",
    class: "destructive",
    title: `Remove ${id}`,
    interrupts: null,
    loses: `${id}'s databases, onboarding secret, and port block. Its license and parties stay on the synchronizer, and adding ${id} again creates a new identity`,
    deadlineMs: SHORT_DEADLINE_MS,
    probe: async (step) => {
      const unit = step.state.units[id];
      return unit === undefined || unit.instanceId !== instanceId || unit.condemned !== undefined ? "done" : "not-done";
    },
    // Journaled before anything is deleted. From here on the removal is carried to completion, and
    // no later spec revision revives this instance (PLAN.md section 7.4).
    act: async (step) => {
      const unit = step.state.units[id];
      if (unit === undefined || unit.instanceId !== instanceId) return;
      const at = ctx.now().toISOString();
      await step.journal.append({ at, operationId: step.operationId, event: "condemned", unit: id, instanceId, reason: "removal" });
      unit.condemned = { at, operationId: step.operationId };
    },
  };
}

function forgetStep(ctx: NetworkContext, removal: PlanDecisions["removals"][number]): StepDef {
  return {
    id: "forget",
    class: "safe",
    title: `Forget ${removal.id}'s port block and onboarding secret`,
    interrupts: null,
    loses: null,
    deadlineMs: SHORT_DEADLINE_MS,
    probe: async (step) => (step.state.units[removal.id]?.instanceId === removal.instanceId ? "not-done" : "done"),
    act: async (step) => {
      const unit = step.state.units[removal.id];
      if (unit === undefined || unit.instanceId !== removal.instanceId) return;
      // Its license and party hostings stay on the synchronizer, so views keep it as departed.
      step.state.departed.push({
        id: removal.id,
        instanceId: unit.instanceId,
        kind: unit.kind,
        ...(unit.identity !== undefined ? { participantId: unit.identity.participantId } : {}),
        removedAt: ctx.now().toISOString(),
      });
      delete step.state.units[removal.id];
    },
  };
}

// Before hosts start or restart (PLAN.md section 3). The network's own Compose projects are left out
// of the memory already in use, because the change replaces them, and ports its running hosts
// already hold are not checked again.
function preflightStep(ctx: NetworkContext, spec: NetworkSpec, hooks: RunHooks): StepDef {
  return {
    id: "preflight",
    class: "safe",
    title: "Check Docker, memory, and host ports",
    interrupts: null,
    loses: null,
    deadlineMs: SHORT_DEADLINE_MS,
    // A check has no lasting effect to look for.
    probe: async () => "unknown",
    act: async (step) => {
      const rendering = hooks.rendering();
      if (rendering === null) throw new Error("nothing is rendered to check");
      const projects = rendering.layout.projects.map((project) => project.project);
      let running = false;
      for (const project of projects) if ((await step.driver.snapshot(project)).some((container) => container.state === "running")) running = true;
      const held = new Set(running ? (renderReady(ctx, spec, step.state)?.layout.ports.map((port) => port.host) ?? []) : []);
      const result = await step.driver.preflight({
        neededMiB: rendering.memoryMiB,
        ports: rendering.layout.ports.map((port) => port.host).filter((port) => !held.has(port)),
        minCompose: step.stack.minCompose,
        excludeProjects: projects,
      });
      hooks.preflighted(result);
      if (!result.ok) {
        const reasons = result.problems.length > 0 ? result.problems : [`host ports in use: ${result.busyPorts.join(", ")}`];
        throw new Error(`pre-flight refused: ${reasons.join("; ")}`);
      }
    },
  };
}

// Deletes every container, volume, and Docker network of the network's Compose projects, which hold
// every node's ledger data, parties, and keys. The projects are named as for a stop. Only with
// positive proof that they are this network's (ownership.ts destroyProblems): anything else fails the
// step and deletes nothing. Done when Docker finds nothing left of them; a Docker that cannot be asked
// leaves it unknown, never done.
//
// The proof is written down before anything is deleted, in the network's folder (DESTROY_PROOF), so a
// destroy interrupted after Compose removed the containers, which vouch for the volumes, finishes
// when it runs again.
const DESTROY_PROOF = "destroying.json";

async function provenBefore(file: string, instanceId: string, projects: string[]): Promise<boolean> {
  try {
    const proof = JSON.parse(await readFile(file, "utf8")) as { instanceId?: unknown; projects?: unknown };
    const recorded = proof.projects;
    return proof.instanceId === instanceId && Array.isArray(recorded) && projects.every((project) => recorded.includes(project));
  } catch {
    return false;
  }
}

function destroyStep(ctx: NetworkContext, spec: NetworkSpec): StepDef {
  const projectsOf = (state: StepContext["state"]) => {
    const running = runningConfiguration(ctx, spec, state);
    if (running === null) throw new Error("the network's Compose projects cannot be named: its configuration does not render");
    return running.layout.projects;
  };
  return {
    id: "destroy",
    class: "destructive",
    title: "Delete the network's containers and volumes",
    interrupts: "Every node stops",
    loses: `Every node's ledger data, parties, users, and keys, in the network's Docker volumes, and its containers. The spec, ${basename(ctx.project.lock)}, and your DARs are kept`,
    deadlineMs: 5 * 60_000,
    probe: async (step) => {
      try {
        for (const project of projectsOf(step.state)) {
          const found = (await step.driver.listProjects(project.project)).find((item) => item.project === project.project);
          if (found !== undefined && found.containers.length + found.volumes.length + found.networks.length > 0) return "not-done";
        }
        return "done";
      } catch {
        return "unknown";
      }
    },
    act: async (step) => {
      const projects = projectsOf(step.state);
      const names = projects.map((project) => project.project);
      const proofFile = join(ctx.network.dir, DESTROY_PROOF);
      const proven = await provenBefore(proofFile, step.state.instanceId, names);
      const problems = await destroyProblems(ctx, step.state, names, proven);
      if (problems.length > 0) throw new Error(`nothing was deleted: ${problems.map((problem) => problem.message).join("; ")}`);
      await writeFile(proofFile, `${JSON.stringify({ instanceId: step.state.instanceId, projects: names, at: ctx.now().toISOString() })}\n`, { mode: 0o600 });
      for (const project of projects) await step.driver.down(project, { volumes: true });
      await rm(proofFile, { force: true });
    },
  };
}

// Stops every container of the network's Compose projects, Postgres included. The projects are named
// by the running configuration, which before anything became ready is the sv unit's alone: a first
// start that was cancelled or failed after it started the hosts leaves them running with nothing
// recorded as ready, and they stop like any others.
function stopStep(ctx: NetworkContext, spec: NetworkSpec): StepDef {
  return {
    id: "stop",
    class: "disruptive",
    title: "Stop the network",
    interrupts: "Every node stops. Data is kept",
    loses: null,
    deadlineMs: 5 * 60_000,
    probe: async (step) => {
      const running = runningConfiguration(ctx, spec, step.state);
      if (running === null) return "unknown";
      try {
        for (const project of running.layout.projects) {
          const containers = await step.driver.snapshot(project.project);
          if (containers.some((container) => container.state === "running")) return "not-done";
        }
        return "done";
      } catch {
        return "unknown";
      }
    },
    act: async (step) => {
      const running = runningConfiguration(ctx, spec, step.state);
      if (running === null) throw new Error("the network's Compose projects cannot be named: its configuration does not render");
      for (const project of running.layout.projects) await step.driver.stop(project);
    },
  };
}
