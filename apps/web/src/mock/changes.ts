// How the mock daemon turns changes into a plan, and what each step does to the network while it
// runs. Pure: the daemon in daemon.ts applies the effects on a timer. The steps follow PLAN.md
// section 6.2 ("Applying a change") and 6.7: every change to the set of running nodes is one restart
// of the shared processes, whatever it adds, parks, brings back, or removes.

import type { LinkSnapshot, NetworkChange, NetworkSnapshot, Plan, PlanStep, StepClass, UnitSnapshot } from "@sandtable/model";
import { joinNames } from "@sandtable/ui/plan";
import { DOCKER_LIMIT_MIB, estimateMiB, instanceIdOf, operatorPartyOf, participantIdOf, unitEndpoints } from "./fixtures.ts";

/** The hosts a change to the set of nodes restarts. Postgres is never restarted for one (PLAN.md section 6.2). */
export const RESTARTED_HOSTS = ["canton", "splice"] as const;
const ALL_HOSTS = [...RESTARTED_HOSTS, "postgres"];
const RESTART_SECONDS = 90;

export type Effect =
  | { op: "create-unit"; unit: string; portBase: number; connects: string }
  | { op: "restart-hosts"; hosts: string[]; joining: string[]; parking: string[]; leaving: string[] }
  | { op: "hosts-ready"; hosts: string[]; joining: string[] }
  | { op: "record-identity"; unit: string }
  | { op: "depart"; unit: string }
  // Taking a validator offline or bringing it online: no restart, the hosts keep running.
  | { op: "connectivity"; unit: string; offline: boolean };

/** Effects applied when a step starts and when it ends. */
export interface StepEffects {
  start: Effect[];
  end: Effect[];
}

export interface PlannedChange {
  plan: Plan;
  effects: Record<string, StepEffects>;
}

export interface Problem {
  path: string;
  message: string;
}

export interface PlanOptions {
  id: string;
  specRevision: string;
  createdAt: string;
}

/** Problems with the changes against the network as it is. Empty when they can be planned. */
export function checkChanges(network: NetworkSnapshot, changes: readonly NetworkChange[]): Problem[] {
  const problems: Problem[] = [];
  const sv = network.units.find((u) => u.kind === "sv");
  const ids = new Set(network.units.map((u) => u.id));
  changes.forEach((change, index) => {
    const path = `changes.${index}`;
    switch (change.op) {
      case "add-validator":
        if (ids.has(change.id)) problems.push({ path: `${path}.id`, message: `A unit named ${change.id} exists already.` });
        if (change.connects?.some((target) => target !== sv?.id)) {
          problems.push({ path: `${path}.connects`, message: `A validator connects to the SV unit${sv ? `, ${sv.id}` : ""}, and only to it.` });
        }
        ids.add(change.id);
        break;
      case "remove-unit":
      case "set-intent": {
        const unit = network.units.find((u) => u.id === change.id);
        if (!unit) problems.push({ path: `${path}.id`, message: `There is no unit named ${change.id}.` });
        else if (unit.kind !== "validator")
          problems.push({ path: `${path}.id`, message: `${change.id} is the ${unit.kind}. Only validators can be parked or removed.` });
        break;
      }
      default:
        problems.push({ path: `${path}.op`, message: `The mock daemon keeps no seed, so "${change.op}" is not supported.` });
    }
  });
  return problems;
}

/**
 * The changes written into the spec since the network last ran a plan, followed by new ones. The
 * daemon makes a plan for the spec on disk against what runs, so one plan carries every change that
 * has not run, with one restart (PLAN.md section 7.4). A later intent for a unit replaces an earlier
 * one, and adding then removing a unit that was never created leaves nothing.
 */
export function mergeChanges(earlier: readonly NetworkChange[], later: readonly NetworkChange[]): NetworkChange[] {
  const merged: NetworkChange[] = [];
  for (const change of [...earlier, ...later]) {
    if (change.op === "set-intent") {
      const index = merged.findIndex((c) => c.op === "set-intent" && c.id === change.id);
      if (index !== -1) {
        merged[index] = change;
        continue;
      }
    }
    if (change.op === "remove-unit") {
      const added = merged.findIndex((c) => c.op === "add-validator" && c.id === change.id);
      if (added !== -1) {
        merged.splice(added, 1);
        continue;
      }
    }
    merged.push(change);
  }
  return merged;
}

/** The lowest free block of 100 ports from the network's port base. */
function freePortBases(network: NetworkSnapshot, count: number): number[] {
  const taken = new Set(network.units.map((u) => u.portBase).filter((p): p is number => p !== null));
  const base = Math.min(20000, ...taken);
  const free: number[] = [];
  for (let port = base; free.length < count; port += 100) if (!taken.has(port)) free.push(port);
  return free;
}

function isParked(unit: UnitSnapshot): boolean {
  return unit.intent === "stopped";
}

function runningValidators(units: readonly UnitSnapshot[]): number {
  return units.filter((u) => u.kind === "validator" && !isParked(u)).length;
}

/** Turns changes into one plan with at most one restart. Call `checkChanges` first. */
export function planChanges(network: NetworkSnapshot, changes: readonly NetworkChange[], options: PlanOptions): PlannedChange {
  const sv = network.units.find((u) => u.kind === "sv")?.id ?? "global";
  const unit = (id: string) => network.units.find((u) => u.id === id);
  const adds: string[] = [];
  const parks: string[] = [];
  const resumes: string[] = [];
  const removes: string[] = [];
  const offlines: string[] = [];
  const onlines: string[] = [];
  for (const change of changes) {
    if (change.op === "add-validator") adds.push(change.id);
    if (change.op === "remove-unit") removes.push(change.id);
    if (change.op === "set-intent") {
      const current = unit(change.id);
      if (!current || current.intent === change.intent) continue;
      // Offline keeps the hosts running, so going offline or coming back from it needs no restart.
      if (change.intent === "offline") offlines.push(change.id);
      else if (change.intent === "running" && current.intent === "offline") onlines.push(change.id);
      else (change.intent === "stopped" ? parks : resumes).push(change.id);
    }
  }

  const steps: PlanStep[] = [];
  const effects: Record<string, StepEffects> = {};
  const step = (cls: StepClass, title: string, fields: Partial<Pick<PlanStep, "unit" | "interrupts" | "loses">> = {}, effect: Partial<StepEffects> = {}) => {
    const id = `s${steps.length + 1}`;
    steps.push({
      id,
      class: cls,
      title,
      unit: fields.unit ?? null,
      interrupts: fields.interrupts ?? null,
      loses: fields.loses ?? null,
      state: cls === "safe" ? "pending" : "awaiting-approval",
      detail: null,
    });
    effects[id] = { start: effect.start ?? [], end: effect.end ?? [] };
    return id;
  };

  const restarts = adds.length + parks.length + resumes.length + removes.length > 0;
  let restartStep: string | null = null;
  if (restarts) {
    const ports = freePortBases(network, adds.length);
    for (const id of adds) step("safe", `Issue an onboarding secret from ${sv}`, { unit: id });
    step("safe", "Render the new configuration and validate it");
    adds.forEach((id, i) => {
      step(
        "safe",
        `Create the databases participant-${id} and validator-${id}`,
        { unit: id },
        { start: [{ op: "create-unit", unit: id, portBase: ports[i] ?? 0, connects: sv }] },
      );
    });
    const away = network.units.filter((u) => !isParked(u) && u.hosts.some((h) => (RESTARTED_HOSTS as readonly string[]).includes(h))).map((u) => u.id);
    restartStep = step(
      "disruptive",
      "Restart the shared processes with the new configuration",
      { interrupts: away.length > 0 ? `${joinNames(away)} until they are ready again` : null },
      { start: [{ op: "restart-hosts", hosts: [...RESTARTED_HOSTS], joining: [...adds, ...resumes], parking: parks, leaving: removes }] },
    );
    step(
      "safe",
      "Wait until every node is ready, or roll back to the last ready configuration",
      {},
      { end: [{ op: "hosts-ready", hosts: [...RESTARTED_HOSTS], joining: [...adds, ...resumes] }] },
    );
    for (const id of adds) step("safe", `Record the participant id and operator party of ${id}`, { unit: id }, { end: [{ op: "record-identity", unit: id }] });
    for (const id of removes) {
      const portBase = unit(id)?.portBase ?? null;
      step(
        "destructive",
        `Drop the databases of ${id} and forget its onboarding secret and port block`,
        {
          unit: id,
          loses:
            `the databases participant-${id} and validator-${id}, with the ledger data and keys of ${id}; its onboarding secret; and its port block` +
            (portBase === null ? "" : ` ${portBase}–${portBase + 99}`) +
            `. Its license and party hostings stay on the synchronizer`,
        },
        { end: [{ op: "depart", unit: id }] },
      );
    }
  }

  for (const id of offlines)
    step(
      "safe",
      `Disconnect ${id} from its synchronizers`,
      { unit: id, interrupts: `${id}: it stops seeing and confirming transactions, and its apps get errors. Nothing is lost` },
      { end: [{ op: "connectivity", unit: id, offline: true }] },
    );
  for (const id of onlines) step("safe", `Reconnect ${id} to its synchronizers`, { unit: id }, { end: [{ op: "connectivity", unit: id, offline: false }] });

  const phrases = [
    ...adds.map((id) => `add validator ${id}`),
    ...offlines.map((id) => `take ${id} offline`),
    ...onlines.map((id) => `bring ${id} online`),
    ...parks.map((id) => `park ${id}`),
    ...resumes.map((id) => `bring back ${id}`),
    ...removes.map((id) => `remove validator ${id}`),
  ];
  const title = phrases.length === 0 ? "Nothing to change" : capitalize(joinNames(phrases));
  const before = runningValidators(network.units);
  const removedRunning = removes.filter((id) => {
    const removed = unit(id);
    return removed !== undefined && !isParked(removed);
  }).length;
  const after = before + adds.length + resumes.length - parks.length - removedRunning;
  const waits = steps.some((s) => s.state === "awaiting-approval");

  return {
    plan: {
      id: options.id,
      title,
      specRevision: options.specRevision,
      createdAt: options.createdAt,
      state: steps.length === 0 ? "done" : waits ? "awaiting-approval" : "running",
      steps,
      restart: restartStep ? { hosts: [...RESTARTED_HOSTS], expectedSeconds: RESTART_SECONDS, stepId: restartStep } : null,
      memory: restarts ? { beforeMiB: estimateMiB(before), afterMiB: estimateMiB(after), limitMiB: DOCKER_LIMIT_MIB } : null,
      adds,
      removes,
    },
    effects,
  };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Host unit lists follow the units' own `hosts`. */
function withHostUnits(network: NetworkSnapshot): NetworkSnapshot {
  return { ...network, hosts: network.hosts.map((h) => ({ ...h, units: network.units.filter((u) => u.hosts.includes(h.name)).map((u) => u.id) })) };
}

function setLink(links: readonly LinkSnapshot[], from: string, state: LinkSnapshot["state"]): LinkSnapshot[] {
  return links.map((l) => (l.from === from ? { ...l, state } : l));
}

/** What one effect does to the network. */
export function applyEffect(network: NetworkSnapshot, effect: Effect, now: Date): NetworkSnapshot {
  switch (effect.op) {
    case "create-unit": {
      const instanceId = instanceIdOf(effect.unit, effect.portBase);
      const created: UnitSnapshot = {
        id: effect.unit,
        instanceId,
        kind: "validator",
        status: "creating",
        statusDetail: null,
        activity: null,
        intent: "running",
        inSpec: true,
        hosts: ["postgres"],
        portBase: effect.portBase,
        participantId: null,
        operatorParty: null,
        endpoints: unitEndpoints("validator", effect.portBase),
      };
      return withHostUnits({
        ...network,
        units: [...network.units, created],
        links: [...network.links, { from: effect.unit, to: effect.connects, state: "disconnected" }],
      });
    }
    case "connectivity": {
      const links = setLink(network.links, effect.unit, effect.offline ? "disconnected" : "connected");
      const units = network.units.map((u): UnitSnapshot => {
        if (u.id !== effect.unit) return u;
        return effect.offline
          ? {
              ...u,
              status: "stopped",
              intent: "offline",
              statusDetail: "Offline: disconnected from its synchronizers. Its node keeps running, and nothing is lost.",
            }
          : { ...u, status: "running", intent: "running", statusDetail: null };
      });
      return withHostUnits({ ...network, units, links });
    }
    case "restart-hosts": {
      let links = network.links;
      const units = network.units.map((u): UnitSnapshot => {
        if (effect.joining.includes(u.id)) return { ...u, status: "joining", statusDetail: null, activity: null, intent: "running", hosts: [...ALL_HOSTS] };
        if (effect.parking.includes(u.id)) {
          links = setLink(links, u.id, "disconnected");
          return {
            ...u,
            status: "stopped",
            intent: "stopped",
            activity: null,
            hosts: ["postgres"],
            statusDetail: "Parked: left out of the running configuration. Its databases are kept.",
          };
        }
        if (effect.leaving.includes(u.id)) {
          links = setLink(links, u.id, "disconnected");
          return {
            ...u,
            status: "removing",
            statusDetail: "Left out of the running configuration. Its databases are dropped next.",
            activity: null,
            hosts: ["postgres"],
          };
        }
        return u.hosts.some((h) => effect.hosts.includes(h)) ? { ...u, activity: "restarting" } : u;
      });
      const hosts = network.hosts.map((h) => (effect.hosts.includes(h.name) ? { ...h, status: "creating" as const } : h));
      return withHostUnits({ ...network, units, links, hosts });
    }
    case "hosts-ready": {
      let links = network.links;
      const units = network.units.map((u): UnitSnapshot => {
        if (effect.joining.includes(u.id)) {
          links = setLink(links, u.id, "connected");
          return { ...u, status: "running", statusDetail: null, activity: null };
        }
        return u.activity === "restarting" ? { ...u, activity: null } : u;
      });
      const hosts = network.hosts.map((h) => (effect.hosts.includes(h.name) ? { ...h, status: "running" as const } : h));
      return withHostUnits({ ...network, units, links, hosts });
    }
    case "record-identity":
      return {
        ...network,
        units: network.units.map((u) =>
          u.id === effect.unit && u.instanceId !== null
            ? { ...u, participantId: participantIdOf(u.id, u.instanceId), operatorParty: operatorPartyOf(u.id, u.instanceId) }
            : u,
        ),
      };
    case "depart": {
      const gone = network.units.find((u) => u.id === effect.unit);
      if (!gone) return network;
      return withHostUnits({
        ...network,
        units: network.units.filter((u) => u.id !== effect.unit),
        links: network.links.filter((l) => l.from !== effect.unit),
        departed: [
          ...network.departed,
          { id: gone.id, instanceId: gone.instanceId ?? `ui-${gone.id}`, participantId: gone.participantId, removedAt: now.toISOString() },
        ],
      });
    }
  }
}
