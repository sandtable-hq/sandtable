// Planning (PLAN.md sections 6.7, 7.2, and 7.4): compares the spec and the run intents asked for with
// what state knows, decides what changes, and builds the plan for it. Pure apart from rendering,
// which is pure too: nothing here touches Docker or the nodes.
//
// What it decides:
// - Units in the spec that state does not know are created, with an instance id and a port block,
//   and join. Port blocks come from the lock when it has one for the unit.
// - Units state knows that left the spec (orphans), and condemned units, are removed: a destructive
//   step that waits for approval.
// - Run intents are recorded. In the shared layout a stopped validator is parked: it leaves the
//   running configuration and keeps its databases and port block. A stopped sv unit stops the
//   network: every container of its Compose projects that runs is stopped, also when nothing
//   became ready yet, and also on a later plan when hosts run although the network is stopped.
// - A change to the running configuration is applied with one restart. A network's first start, or
//   validators added while the SV is not running, take two rounds: the SV first, then the
//   validators, which need onboarding secrets from it.
// - An offline unit stays in the running configuration, and its participant is disconnected from
//   its synchronizers by its kind's connectivity steps, after any rounds: when the change takes it
//   offline, and whenever the plan starts or restarts the hosts, which connects every participant
//   again by itself. Asking again for a unit that is offline already disconnects it again, for a
//   participant that something connected again. Coming back online connects it again, with no
//   restart. Only a kind with connectivity steps can be offline: never the sv unit.

import {
  EPHEMERAL_PORT_START,
  PORT_BLOCK_SIZE,
  type Lock,
  type NetworkSpec,
  type NetworkState,
  type Plan,
  type Problem,
  type RunIntent,
  type UnitState,
} from "@sandtable/model";
import { kindOf, type NetworkContext } from "./context.ts";
import { ServiceError } from "./errors.ts";
import { maxClass, type PlanDecisions, type PlanRecord, type Round } from "./plan-record.ts";
import { IDLE_HOOKS, buildProgram, planStepsOf } from "./program.ts";
import { PLACEHOLDER_SECRET, needsOnboardingSecret, portBaseOf, render, renderReady, type Rendering, type UnitRef } from "./render.ts";
import { seedPending } from "./seed.ts";

export interface PlanInput {
  spec: NetworkSpec;
  specRevision: string;
  state: NetworkState | null;
  lock: Lock | null;
  // Run intents the change asks for, by unit id.
  intents: Record<string, RunIntent>;
  // Whether every host of the running configuration runs. Null when Docker cannot be asked.
  hostsRunning: boolean | null;
  // Whether any container of the network's Compose projects runs, Postgres included, whether or not
  // anything became ready: what a stop has to stop. Null when Docker cannot be asked. Absent: the
  // same as hostsRunning.
  anyRunning?: boolean | null;
  // Memory Docker has, for the plan's estimate. Null when unknown.
  dockerMiB: number | null;
  // Unit id to seed key to the fingerprint each seed entry has now (seed.ts seedInputs).
  seed?: Record<string, Record<string, string>>;
}

export function makePlan(ctx: NetworkContext, input: PlanInput): PlanRecord {
  const decisions = decide(ctx, input);
  const program = buildProgram(ctx, input.spec, decisions.decisions, IDLE_HOOKS);
  const lastRestart = [...decisions.decisions.rounds.entries()].reverse().find(([, round]) => round.cost.restarts.length > 0);
  const restartStep = lastRestart === undefined ? undefined : program.find((step) => step.restart && step.round === lastRestart[0]);
  const plan: Plan = {
    id: ctx.newId("plan"),
    title: titleOf(input, decisions.decisions),
    specRevision: input.specRevision,
    createdAt: ctx.now().toISOString(),
    // The engine moves it on from here: safe steps run until one waits for approval.
    state: program.length === 0 ? "done" : program[0]?.class === "safe" ? "running" : "awaiting-approval",
    steps: planStepsOf(program),
    restart:
      lastRestart !== undefined && restartStep !== undefined
        ? { hosts: lastRestart[1].cost.restarts, expectedSeconds: lastRestart[1].cost.expectedSeconds, stepId: restartStep.id }
        : null,
    memory:
      input.dockerMiB === null || decisions.after === null
        ? null
        : { beforeMiB: decisions.beforeMiB, afterMiB: decisions.after.memoryMiB, limitMiB: input.dockerMiB },
    adds: decisions.decisions.creates.map((create) => create.id),
    removes: decisions.decisions.removals.map((removal) => removal.id),
  };
  return { plan, spec: input.spec, decisions: decisions.decisions, operationId: null, approved: [], requestedIntents: { ...input.intents } };
}

// A plan that starts the hosts again with the configuration state says they run, after a host
// crashed (PLAN.md section 7.8). It applies nothing new: pending changes to the spec wait for a plan
// of their own. Starting stopped hosts interrupts nothing, so it is safe and runs at once.
export function makeRecoveryPlan(ctx: NetworkContext, input: { spec: NetworkSpec; specRevision: string; state: NetworkState; title: string }): PlanRecord {
  const ready = renderReady(ctx, input.spec, input.state);
  if (ready === null) throw new ServiceError("internal", "nothing became ready, so there is nothing to start again");
  const decisions: PlanDecisions = {
    network: null,
    creates: [],
    intents: [],
    rounds: [{ joins: [], leaves: [], apply: true, preflight: true, cost: ctx.layout.classify(null, ready.layout) }],
    removals: [],
    stop: false,
    seeds: [],
    // The restart connects every participant again: those whose intent is offline are disconnected
    // after it.
    offline: Object.entries(input.state.units)
      .filter(([id, unit]) => unit.intent === "offline" && unit.condemned === undefined && ready.units.includes(id))
      .map(([id]) => id),
    online: [],
  };
  const program = buildProgram(ctx, input.spec, decisions, IDLE_HOOKS);
  const plan: Plan = {
    id: ctx.newId("plan"),
    title: input.title,
    specRevision: input.specRevision,
    createdAt: ctx.now().toISOString(),
    state: program[0]?.class === "safe" ? "running" : "awaiting-approval",
    steps: planStepsOf(program),
    restart: null,
    memory: null,
    adds: [],
    removes: [],
  };
  return { plan, spec: input.spec, decisions, operationId: null, approved: [], requestedIntents: {} };
}

// A plan that deletes the network (PLAN.md section 7.4): every container, volume, and Docker network
// of its Compose projects, after an approval that names the step. Once it is done, the engine forgets
// the network's state, so the next plan creates a new network with new keys. The spec, the lock, and
// the DARs are the person's files and stay.
export function makeDestroyPlan(ctx: NetworkContext, input: { spec: NetworkSpec; specRevision: string }): PlanRecord {
  const decisions: PlanDecisions = {
    network: null,
    creates: [],
    intents: [],
    rounds: [],
    removals: [],
    stop: false,
    seeds: [],
    offline: [],
    online: [],
    destroy: true,
  };
  const program = buildProgram(ctx, input.spec, decisions, IDLE_HOOKS);
  const plan: Plan = {
    id: ctx.newId("plan"),
    title: "Destroy the network",
    specRevision: input.specRevision,
    createdAt: ctx.now().toISOString(),
    state: "awaiting-approval",
    steps: planStepsOf(program),
    restart: null,
    memory: null,
    adds: [],
    removes: [],
  };
  return { plan, spec: input.spec, decisions, operationId: null, approved: [], requestedIntents: {} };
}

interface Decided {
  decisions: PlanDecisions;
  beforeMiB: number;
  after: Rendering | null;
}

function decide(ctx: NetworkContext, input: PlanInput): Decided {
  const { spec, state } = input;
  const units: Record<string, UnitState> = state?.units ?? {};
  const sv = spec.units.find((unit) => unit.kind === "sv");
  if (sv === undefined) throw new ServiceError("invalid-spec", "the spec has no sv unit", [{ path: "units", message: "there must be exactly one sv unit" }]);

  const problems: Problem[] = [];
  spec.units.forEach((unit, index) => {
    const known = units[unit.id];
    if (known !== undefined && known.kind !== unit.kind && known.condemned === undefined) {
      problems.push({ path: `units.${index}.kind`, message: `"${unit.id}" exists as a ${known.kind}. Remove it before adding a ${unit.kind} with that id` });
    }
  });
  for (const [id, known] of Object.entries(units)) {
    if (known.kind === "sv" && id !== sv.id)
      problems.push({ path: "units", message: `the sv unit "${id}" founded this network and cannot be removed or replaced` });
  }
  for (const id of Object.keys(input.intents)) {
    if (!spec.units.some((unit) => unit.id === id) && units[id] === undefined) problems.push({ path: "", message: `no unit "${id}" to start or stop` });
  }
  if (problems.length > 0) throw new ServiceError("invalid-spec", "the spec cannot be applied to this network", problems);
  // Only a unit kind with connectivity steps can be offline. The sv unit's nodes are the synchronizer.
  const cannotGoOffline = Object.entries(input.intents)
    .filter(([, intent]) => intent === "offline")
    .flatMap(([id]): Problem[] => {
      const kind = spec.units.find((unit) => unit.id === id)?.kind ?? units[id]?.kind;
      if (kind === undefined || kindOf(ctx.kinds, kind).connectivity !== undefined) return [];
      return [
        {
          path: "",
          message:
            kind === "sv"
              ? `"${id}" is the sv unit, which cannot be taken offline: its participant, sequencer, and mediator are the synchronizer every validator connects to`
              : `"${id}" is a ${kind} unit, which cannot be taken offline`,
        },
      ];
    });
  if (cannotGoOffline.length > 0) throw new ServiceError("invalid-request", cannotGoOffline.map((problem) => problem.message).join("; "), cannotGoOffline);

  const inSpec = new Set(spec.units.map((unit) => unit.id));
  const currentIntent = (id: string): RunIntent => units[id]?.intent ?? "running";
  const finalIntent = (id: string): RunIntent => input.intents[id] ?? currentIntent(id);
  const readyUnits = new Set(state?.ready?.units ?? []);
  const hostsUp = state !== null && state.ready !== null && input.hostsRunning === true && currentIntent(sv.id) === "running";

  const intentChanges = Object.entries(input.intents).filter(([id, intent]) => {
    const known = units[id];
    return known !== undefined && known.condemned === undefined && known.intent !== intent;
  });
  const network = state === null ? { instanceId: ctx.newId("net"), createdAt: ctx.now().toISOString() } : null;

  // The network stops: record the intents and stop the hosts. Nothing else changes until it runs.
  // Whatever runs is stopped, whether or not anything became ready: a first start cancelled or
  // failed after it started the hosts leaves them running with nothing ready. A plan made while the
  // network is already stopped stops hosts that run anyway, stray ones (PLAN.md section 7.3).
  if (finalIntent(sv.id) === "stopped") {
    const anyRunning = input.anyRunning === undefined ? input.hostsRunning : input.anyRunning;
    const stop = state !== null && anyRunning !== false;
    const intentClass = stop ? "disruptive" : "safe";
    return {
      decisions: {
        network: null,
        creates: [],
        intents: intentChanges.map(([id, intent]) => ({ id, intent, class: intentClass })),
        rounds: [],
        removals: [],
        stop,
        seeds: [],
        // Nothing to disconnect or connect while the hosts stop. The next start disconnects again
        // every unit whose intent is offline.
        offline: [],
        online: [],
      },
      beforeMiB: 0,
      after: null,
    };
  }

  // Orphans and condemned instances are removed. The sv unit never is.
  const removals = Object.entries(units)
    .filter(([id, known]) => known.kind !== "sv" && (!inSpec.has(id) || known.condemned !== undefined))
    .map(([id, known]) => ({ id, kind: known.kind, instanceId: known.instanceId, block: known.block }));
  const removing = new Set(removals.map((removal) => removal.id));

  // A unit joins when it should run, offline included, and has not joined yet. A condemned instance
  // has to be removed before its id can join again as a new instance.
  const joins = spec.units.filter((unit) => {
    if (finalIntent(unit.id) === "stopped") return false;
    const known = units[unit.id];
    if (known === undefined) return true;
    return known.condemned === undefined && known.identity === undefined && !readyUnits.has(unit.id);
  });

  const blocks = assignBlocks(
    spec,
    units,
    input.lock,
    joins.filter((unit) => units[unit.id] === undefined).map((unit) => unit.id),
  );
  for (const [id, block] of Object.entries(blocks)) {
    const last = portBaseOf(spec, block) + PORT_BLOCK_SIZE;
    if (last > EPHEMERAL_PORT_START)
      problems.push({ path: "runtime.portBase", message: `${id}'s port block ${block} reaches the ephemeral port range at ${EPHEMERAL_PORT_START}` });
  }
  if (problems.length > 0) throw new ServiceError("invalid-spec", "the spec cannot be applied to this network", problems);
  const creates = joins
    .filter((unit) => units[unit.id] === undefined)
    .map((unit) => ({ id: unit.id, kind: unit.kind, instanceId: ctx.newId("unit"), block: blocks[unit.id] ?? 0 }));

  // Units whose join needs an onboarding secret from a running SV.
  const needSecret = new Set(joins.filter((unit) => needsOnboardingSecret(unit.kind) && units[unit.id]?.onboardingSecret === undefined).map((unit) => unit.id));
  const joinIds = joins.map((unit) => unit.id);
  const twoRounds = needSecret.size > 0 && (!hostsUp || joinIds.includes(sv.id));

  // What the running configuration will be: every unit that should run, offline ones included, and
  // is not being removed. Secrets not issued yet are stood in for, which is enough to classify the
  // change.
  const refsWithout = (later: Set<string>): UnitRef[] =>
    spec.units
      .filter((unit) => finalIntent(unit.id) !== "stopped" && !removing.has(unit.id) && !later.has(unit.id))
      .flatMap((unit): UnitRef[] => {
        const known = units[unit.id];
        if (known?.condemned !== undefined) return [];
        const block = known?.block ?? blocks[unit.id];
        if (block === undefined) return [];
        const secret = known?.onboardingSecret?.value ?? (needsOnboardingSecret(unit.kind) ? PLACEHOLDER_SECRET : null);
        return [{ id: unit.id, kind: unit.kind, block, secret }];
      });

  const before = hostsUp && state !== null ? renderReady(ctx, spec, state) : null;
  const instanceId = state?.instanceId ?? network?.instanceId;
  const after = checked(render(ctx, spec, refsWithout(new Set()), instanceId));
  const leaves = removals.filter((removal) => readyUnits.has(removal.id)).map((removal) => removal.id);

  let rounds: Round[];
  if (twoRounds) {
    const base = checked(render(ctx, spec, refsWithout(needSecret), instanceId));
    rounds = [
      {
        joins: joinIds.filter((id) => !needSecret.has(id)),
        leaves,
        apply: true,
        preflight: true,
        cost: ctx.layout.classify(before?.layout ?? null, base.layout),
      },
      { joins: joinIds.filter((id) => needSecret.has(id)), leaves: [], apply: true, preflight: true, cost: ctx.layout.classify(base.layout, after.layout) },
    ];
  } else {
    const changed = before === null || before.layout.configHash !== after.layout.configHash;
    const apply = changed || joinIds.length > 0 || leaves.length > 0;
    rounds = apply ? [{ joins: joinIds, leaves, apply, preflight: true, cost: ctx.layout.classify(before?.layout ?? null, after.layout) }] : [];
  }

  // Seed runs on every unit that will run and has an entry not applied in its current version. A
  // unit joining in this plan has none applied yet.
  const seeds = spec.units
    .filter((unit) => finalIntent(unit.id) === "running" && !removing.has(unit.id) && units[unit.id]?.condemned === undefined)
    .filter((unit) => units[unit.id] !== undefined || joinIds.includes(unit.id))
    .filter((unit) => seedPending(units[unit.id], input.seed?.[unit.id]))
    .map((unit) => unit.id);
  // Seeding needs the hosts: a network that is not up starts first.
  if (seeds.length > 0 && rounds.length === 0 && !hostsUp) {
    rounds = [{ joins: [], leaves: [], apply: true, preflight: true, cost: ctx.layout.classify(before?.layout ?? null, after.layout) }];
  }

  // Offline units that stay: disconnected when this change takes them offline or asks again, and
  // after any round, because starting or restarting the hosts connects every participant again.
  const stays = (id: string): boolean => inSpec.has(id) && units[id] !== undefined && units[id].condemned === undefined && !removing.has(id);
  const offline = spec.units
    .filter((unit) => finalIntent(unit.id) === "offline" && stays(unit.id) && (rounds.length > 0 || input.intents[unit.id] === "offline"))
    .map((unit) => unit.id);
  // Offline units the change brings back: connected again, with no restart.
  const online = spec.units
    .filter((unit) => currentIntent(unit.id) === "offline" && finalIntent(unit.id) === "running" && stays(unit.id))
    .map((unit) => unit.id);

  // An intent is approved with the change it causes. Coming online causes no restart.
  const intentClass = maxClass(rounds.map((round) => round.cost.class));
  return {
    decisions: {
      network,
      creates,
      intents: intentChanges.map(([id, intent]) => ({ id, intent, class: online.includes(id) ? "safe" : intentClass })),
      rounds,
      removals,
      stop: false,
      seeds,
      offline,
      online,
    },
    beforeMiB: before?.memoryMiB ?? 0,
    after,
  };
}

// Rendering problems, such as two units with the same port, refuse the plan before anything runs.
function checked(rendering: Rendering): Rendering {
  if (rendering.layout.problems.length > 0) {
    throw new ServiceError(
      "invalid-spec",
      "the configuration for this spec is not valid",
      rendering.layout.problems.map((message) => ({ path: "", message })),
    );
  }
  return rendering;
}

// Port blocks for new units (PLAN.md section 6.5). Block 0 is the sv unit's. A block the lock records
// for the unit is reused when it is free, so endpoints are the same on every machine. Otherwise the
// lowest block that no unit in state uses and the lock does not keep for another unit in the spec.
export function assignBlocks(spec: NetworkSpec, units: Record<string, UnitState>, lock: Lock | null, ids: string[]): Record<string, number> {
  const used = new Set(Object.values(units).map((unit) => unit.block));
  const locked = lock?.portBlocks ?? {};
  const kept = new Map<number, string>();
  for (const unit of spec.units) {
    const block = locked[unit.id];
    if (block !== undefined && units[unit.id] === undefined) kept.set(block, unit.id);
  }
  const assigned: Record<string, number> = {};
  const ordered = [...ids].sort((a, b) => Number(kindIs(spec, b, "sv")) - Number(kindIs(spec, a, "sv")));
  for (const id of ordered) {
    const isSv = kindIs(spec, id, "sv");
    const preferred = isSv ? 0 : locked[id];
    let block: number;
    if (preferred !== undefined && !used.has(preferred) && (kept.get(preferred) ?? id) === id && (isSv || preferred !== 0)) {
      block = preferred;
    } else {
      block = 1;
      while (used.has(block) || (kept.has(block) && kept.get(block) !== id)) block++;
    }
    used.add(block);
    assigned[id] = block;
  }
  return assigned;
}

function kindIs(spec: NetworkSpec, id: string, kind: string): boolean {
  return spec.units.some((unit) => unit.id === id && unit.kind === kind);
}

function titleOf(input: PlanInput, decisions: PlanDecisions): string {
  const svId = input.spec.units.find((unit) => unit.kind === "sv")?.id;
  if (decisions.network !== null) return `Create network ${input.spec.name}`;
  const parts: string[] = [];
  const intents = decisions.intents.filter((change) => change.id !== svId);
  const svIntent = decisions.intents.find((change) => change.id === svId);
  if (decisions.stop || svIntent?.intent === "stopped") parts.push("Stop the network");
  else if (svIntent?.intent === "running") parts.push("Start the network");
  const added = decisions.creates.map((create) => create.id);
  if (added.length > 0) parts.push(`Add ${added.join(", ")}`);
  const parked = intents.filter((change) => change.intent === "stopped").map((change) => change.id);
  if (parked.length > 0) parts.push(`Park ${parked.join(", ")}`);
  const back = intents.filter((change) => change.intent === "running" && !decisions.online.includes(change.id)).map((change) => change.id);
  if (back.length > 0) parts.push(`Bring back ${back.join(", ")}`);
  // Taken offline by this change, or asked for again; not those disconnected again after a restart.
  const offline = [
    ...new Set([
      ...intents.filter((change) => change.intent === "offline").map((change) => change.id),
      ...decisions.offline.filter((id) => input.intents[id] === "offline"),
    ]),
  ];
  if (offline.length > 0) parts.push(`Take ${offline.join(", ")} offline`);
  if (decisions.online.length > 0) parts.push(`Bring ${decisions.online.join(", ")} online`);
  const removed = decisions.removals.map((removal) => removal.id);
  if (removed.length > 0) parts.push(`Remove ${removed.join(", ")}`);
  const seeded = decisions.seeds.filter((id) => !added.includes(id));
  if (seeded.length > 0) parts.push(`Seed ${seeded.join(", ")}`);
  if (parts.length === 0) parts.push(decisions.rounds.length > 0 ? "Apply the spec" : "No changes");
  return parts.join(". ");
}
