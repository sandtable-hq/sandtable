// Observed status (PLAN.md section 7.3): derived from state, the spec, Docker, and the nodes each
// time it is asked for, never stored as truth. A host or unit that cannot be asked is unknown,
// never absent.
//
// In the shared layout units share hosts, so a unit is never interrupted or stray on its own: those
// describe hosts (model status.ts UNIT_STATUSES and HOST_STATUSES). A unit whose hosts are down
// while it should run is reported stopped, with the reason in its detail.
//
// A unit whose intent is offline runs in its hosts like any other, so it is asked like one: its
// kind's probe reads from the Admin API whether it is disconnected (model status.ts), and its links
// come from the same list.

import {
  type AppDef,
  HOST_STATUSES,
  UNIT_STATUSES,
  linksOf,
  type ContainerRun,
  type ContainerStats,
  type Endpoint,
  type HostSnapshot,
  type LinkSnapshot,
  type NetworkSnapshot,
  type NetworkSpec,
  type NetworkState,
  type ObservedStatus,
  type Observation,
  type UnitSnapshot,
  type UnitSpec,
} from "@sandtable/model";
import { ADMIN_USER, kindOf, type NetworkContext } from "./context.ts";
import type { Activity } from "./engine.ts";
import { STATUS_CALL } from "./driver.ts";
import { messageOf } from "./errors.ts";
import { contributionOf, endpointOf, portBaseOf, refOf, render, renderReady, type Rendering } from "./render.ts";

export interface SnapshotInput {
  spec: NetworkSpec;
  // The apps the spec on disk resolves to. None when the caller has no spec files to hand.
  apps?: readonly AppDef[];
  specRevision: string;
  state: NetworkState | null;
  activity: Activity;
  dockerMiB: number | null;
  // How long one probe of a node may take.
  probeTimeoutMs?: number;
}

interface Docker {
  // Null when Docker could not be asked.
  containers: ContainerRun[] | null;
  stats: ContainerStats[] | null;
  error: string | null;
}

export async function deriveSnapshot(ctx: NetworkContext, input: SnapshotInput): Promise<NetworkSnapshot> {
  const { spec, state, activity } = input;
  const observedAt = ctx.now().toISOString();
  const sv = spec.units.find((unit) => unit.kind === "sv");
  const networkIntent = (sv !== undefined ? state?.units[sv.id]?.intent : undefined) ?? "running";
  const running = runningConfiguration(ctx, spec, state);
  const docker = await askDocker(ctx, running);

  const inSpec = new Set(spec.units.map((unit) => unit.id));
  const unitIds = [...spec.units.map((unit) => unit.id), ...Object.keys(state?.units ?? {}).filter((id) => !inSpec.has(id))];
  const kindOfId = (id: string): string => spec.units.find((unit) => unit.id === id)?.kind ?? state?.units[id]?.kind ?? "validator";
  const hostsOf = (kind: string): string[] => {
    try {
      return ctx.layout.hostsOf(kind as UnitSpec["kind"]);
    } catch {
      return [];
    }
  };
  const runningUnits = new Set(state?.ready?.units ?? []);

  // Hosts.
  const hostNames = [...new Set(unitIds.flatMap((id) => hostsOf(kindOfId(id))))];
  const hosts: HostSnapshot[] = hostNames.map((name) => {
    const container = docker.containers?.find((item) => item.service === name) ?? null;
    const stats = container === null ? undefined : docker.stats?.find((item) => item.name === container.name);
    return {
      name,
      status: hostStatus(name, container, docker, state, networkIntent, activity),
      units: unitIds.filter((id) => runningUnits.has(id) && hostsOf(kindOfId(id)).includes(name)),
      memoryMiB: stats?.memoryMiB ?? null,
      limitMiB: stats?.limitMiB ?? null,
    };
  });
  const hostStatusOf = new Map(hosts.map((host) => [host.name, host.status]));

  // Units.
  const probeTimeoutMs = input.probeTimeoutMs ?? 5_000;
  const units = await Promise.all(
    unitIds.map(async (id): Promise<UnitSnapshot> => {
      const kind = kindOfId(id);
      const known = state?.units[id];
      const unitHosts = hostsOf(kind);
      const unitSpec = spec.units.find((unit) => unit.id === id) ?? ({ id, kind } as UnitSpec);
      let endpoints: Endpoint[] = [];
      if (known !== undefined && state !== null) {
        try {
          const ref = refOf(state, id);
          if (ref !== null) endpoints = contributionOf(ctx, spec, ref).ports.map(endpointOf);
        } catch {
          // Endpoints stay empty when the unit kind cannot say.
        }
      }
      const base = {
        id,
        instanceId: known?.instanceId ?? null,
        kind: kind as UnitSnapshot["kind"],
        activity: runningUnits.has(id) && unitHosts.some((host) => activity.restarting.includes(host)) ? ("restarting" as const) : null,
        intent: known?.intent ?? "running",
        inSpec: inSpec.has(id),
        hosts: unitHosts,
        portBase: known === undefined ? null : portBaseOf(spec, known.block),
        participantId: known?.identity?.participantId ?? null,
        operatorParty: known?.identity?.operatorParty ?? null,
        endpoints,
      };

      const decided = statusWithoutProbe(id, {
        known: known !== undefined,
        inSpec: inSpec.has(id),
        condemned: known?.condemned !== undefined,
        intent: known?.intent ?? "running",
        networkIntent,
        inRunningConfiguration: runningUnits.has(id),
        hostStatuses: unitHosts.map((host) => hostStatusOf.get(host) ?? "unknown"),
        docker,
        activity,
      });
      if (decided !== null || state === null) return { ...base, status: decided?.status ?? "absent", statusDetail: decided?.detail ?? null };

      // The hosts run: ask the unit.
      let observation: Observation;
      try {
        observation = await withTimeout(
          kindOf(ctx.kinds, kind).probe(unitSpec, { spec, state, nodes: ctx.nodes, signal: AbortSignal.timeout(probeTimeoutMs) }),
          probeTimeoutMs,
        );
      } catch (error) {
        return { ...base, status: "unknown", statusDetail: `its probe failed: ${messageOf(error)}` };
      }
      return {
        ...base,
        status: unitStatusOf(observation.status),
        statusDetail: observation.detail,
        participantId: observation.participantId ?? base.participantId,
        operatorParty: observation.operatorParty ?? base.operatorParty,
        endpoints: observation.endpoints.length > 0 ? observation.endpoints : base.endpoints,
      };
    }),
  );

  const links = await linksFor(ctx, spec, units, probeTimeoutMs);
  // A container Docker could not measure makes the total unknown, never a smaller number.
  const usedMiB =
    docker.stats === null || docker.stats.some((item) => item.memoryMiB === null) ? null : docker.stats.reduce((sum, item) => sum + (item.memoryMiB ?? 0), 0);
  return {
    name: spec.name,
    instanceId: state?.instanceId ?? null,
    layout: spec.runtime.layout,
    specRevision: input.specRevision,
    appliedSpecRevision: state?.appliedSpecRevision ?? null,
    observedAt,
    hosts,
    units,
    links,
    departed: (state?.departed ?? []).map((unit) => ({
      id: unit.id,
      instanceId: unit.instanceId,
      participantId: unit.participantId ?? null,
      removedAt: unit.removedAt,
    })),
    apps: [...(input.apps ?? [])],
    memory: usedMiB !== null && input.dockerMiB !== null ? { usedMiB, dockerMiB: input.dockerMiB } : null,
  };
}

// The configuration the hosts run: the one that last became ready. Before anything became ready,
// the sv unit alone, which is enough to name the hosts. Null when even that cannot be rendered.
export function runningConfiguration(ctx: NetworkContext, spec: NetworkSpec, state: NetworkState | null): Rendering | null {
  try {
    if (state !== null && state.ready !== null) return renderReady(ctx, spec, state);
    const sv = spec.units.find((unit) => unit.kind === "sv");
    if (sv === undefined) return null;
    return render(ctx, spec, [{ id: sv.id, kind: "sv", block: state?.units[sv.id]?.block ?? 0, secret: null }], state?.instanceId);
  } catch {
    return null;
  }
}

async function askDocker(ctx: NetworkContext, running: Rendering | null): Promise<Docker> {
  if (running === null) return { containers: null, stats: null, error: "the running configuration cannot be rendered" };
  try {
    const containers: ContainerRun[] = [];
    // Memory that cannot be read is unknown, never 0.
    let stats: ContainerStats[] | null = [];
    for (const project of running.layout.projects) {
      containers.push(...(await ctx.driver.snapshot(project.project, STATUS_CALL)));
      const read = await ctx.driver.stats(project.project, STATUS_CALL).catch(() => null);
      stats = stats === null || read === null ? null : [...stats, ...read];
    }
    return { containers, stats, error: null };
  } catch (error) {
    return { containers: null, stats: null, error: messageOf(error) };
  }
}

function hostStatus(
  name: string,
  container: ContainerRun | null,
  docker: Docker,
  state: NetworkState | null,
  networkIntent: string,
  activity: Activity,
): ObservedStatus {
  if (docker.containers === null) return "unknown";
  const restarting = activity.restarting.includes(name);
  let status: ObservedStatus;
  if (container === null) {
    if (state === null || state.ready === null) status = activity.running ? "creating" : "absent";
    else if (restarting) status = "creating";
    else if (networkIntent === "running") status = activity.applyFailed ? "failed" : "interrupted";
    else status = "stopped";
  } else if (container.state === "running") {
    if (networkIntent === "stopped" && !activity.running) status = "stray";
    else if (container.health === "unhealthy") status = "degraded";
    else if (container.health === "starting" || restarting) status = "creating";
    else status = "running";
  } else if (restarting) status = "creating";
  else if (networkIntent === "running") status = activity.applyFailed ? "failed" : "interrupted";
  else status = "stopped";
  return HOST_STATUSES.includes(status) ? status : "unknown";
}

interface UnitFacts {
  known: boolean;
  inSpec: boolean;
  condemned: boolean;
  intent: string;
  networkIntent: string;
  inRunningConfiguration: boolean;
  hostStatuses: ObservedStatus[];
  docker: Docker;
  activity: Activity;
}

// Everything that can be said without asking the node. Null means: ask it.
export function statusWithoutProbe(id: string, facts: UnitFacts): { status: ObservedStatus; detail: string | null } | null {
  const { activity } = facts;
  const inProgress = activity.running;
  if (inProgress && activity.removes.includes(id)) return { status: "removing", detail: null };
  if (inProgress && activity.adds.includes(id)) return { status: facts.known ? "joining" : "creating", detail: null };
  if (!facts.inSpec) return { status: "orphaned", detail: "no longer in the spec. It keeps running until its removal is approved" };
  if (facts.condemned) return { status: "failed", detail: "condemned after a failed change. It is removed when its removal is approved" };
  if (!facts.known) return { status: "absent", detail: null };
  if (facts.intent === "stopped") return { status: "stopped", detail: "parked: left out of the running configuration, with its data kept" };
  if (facts.networkIntent === "stopped") return { status: "stopped", detail: "the network is stopped" };
  const failure = activity.failed[id];
  if (!facts.inRunningConfiguration) {
    return failure !== undefined ? { status: "failed", detail: failure } : { status: "absent", detail: "not in the running configuration yet" };
  }
  if (facts.docker.containers === null) return { status: "unknown", detail: `Docker cannot be asked: ${facts.docker.error ?? "unknown error"}` };
  if (facts.hostStatuses.includes("unknown")) return { status: "unknown", detail: "the state of its hosts is unknown" };
  const down = facts.hostStatuses.filter((status) => status !== "running" && status !== "degraded");
  if (down.length > 0) {
    if (down.includes("failed")) return { status: "failed", detail: failure ?? "its hosts failed to start" };
    if (down.includes("creating")) return { status: "creating", detail: "its hosts are starting" };
    return { status: "stopped", detail: "its hosts are not running, though it should run" };
  }
  return null;
}

// A unit kind's probe speaks the vocabulary of every status. Units in shared hosts use the unit list.
function unitStatusOf(status: ObservedStatus): ObservedStatus {
  if (UNIT_STATUSES.includes(status)) return status;
  if (status === "interrupted") return "stopped";
  if (status === "stray") return "running";
  return "unknown";
}

// Links are confirmed on the validator's participant. Anything not confirmed is unknown. For a unit
// whose intent is offline, from what its Admin API lists as connected, as its status is: its Ledger
// API is not asked to confirm a disconnection.
async function linksFor(ctx: NetworkContext, spec: NetworkSpec, units: UnitSnapshot[], timeoutMs: number): Promise<LinkSnapshot[]> {
  const links: LinkSnapshot[] = [];
  await Promise.all(
    spec.units.map(async (unit) => {
      if (unit.kind !== "validator") return;
      const targets = linksOf(spec, unit);
      const snapshot = units.find((item) => item.id === unit.id);
      let connected: { alias: string }[] | null = null;
      const admin = ctx.nodes.admin?.bind(ctx.nodes);
      if (snapshot?.intent === "offline") {
        if (admin !== undefined && (snapshot.status === "stopped" || snapshot.status === "running" || snapshot.status === "degraded")) {
          try {
            connected = (await withTimeout(admin(unit.id).participant.synchronizers(), timeoutMs)).filter((item) => item.connected);
          } catch {
            connected = null;
          }
        }
      } else if (snapshot?.status === "running") {
        try {
          connected = await withTimeout(ctx.nodes.ledger(unit.id, { userId: ADMIN_USER }).connectedSynchronizers(), timeoutMs);
        } catch {
          connected = null;
        }
      }
      for (const target of targets) {
        let state: LinkSnapshot["state"] = "unknown";
        if (connected !== null) {
          // With one link, any connection is that link. With several, only a matching alias says which.
          if (targets.length === 1) state = connected.length > 0 ? "connected" : "disconnected";
          else if (connected.some((item) => item.alias === target)) state = "connected";
        }
        links.push({ from: unit.id, to: target, state });
      }
    }),
  );
  const order = new Map(spec.units.map((unit, index) => [unit.id, index]));
  return links.sort((a, b) => (order.get(a.from) ?? 0) - (order.get(b.from) ?? 0));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  promise.catch(() => undefined);
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 1000)} seconds`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
