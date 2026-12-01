// The steps that bring the shared hosts to a rendered configuration (PLAN.md section 6.2, "Applying a
// change"), and the step that deletes a removed unit's databases. Each step reads its target from
// `ctx.rendered` and follows probe, act, probe: it first asks the system whether its effect is
// already there, so an operation that resumes after a crash asks again instead of trusting its
// journal (section 7.5).
//
// A rollback is the same steps with the configuration that last became ready rendered into
// `ctx.rendered`.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  ENDPOINT_NAMES,
  NodeError,
  type ComposeProject,
  type ContainerRun,
  type Contribution,
  type RenderedLayout,
  type StepContext,
  type StepDef,
  type UnitSpec,
} from "@sandtable/model";
import { fileMatches, modeOf, readJsonIfPresent, writeAtomic } from "./files.ts";
import { checkMerged } from "./merged.ts";
import { createDatabase, dropDatabase, listDatabases, postgresContainer } from "./postgres.ts";
import { recordOf, type SharedRecord } from "./record.ts";
import { projectName } from "./render.ts";
import { HOSTS } from "./upstream.ts";

const POLL_MS = 5000;

// The merged configuration the hosts last started with, and a marker that names it.
export const EFFECTIVE_FILE = "effective.json";
export const APPLIED_FILE = "applied.json";

interface Target {
  rendered: RenderedLayout;
  project: ComposeProject;
  record: SharedRecord;
}

function targetOf(ctx: StepContext): Target {
  const rendered = ctx.rendered;
  if (rendered === null) throw new Error("the shared layout's steps need the rendered configuration, and none was given");
  const project = rendered.projects[0];
  if (project === undefined || rendered.projects.length !== 1)
    throw new Error(`the shared layout renders one project, this rendering has ${rendered.projects.length}`);
  const record = recordOf(rendered);
  if (record === null) throw new Error("the rendering has no record of the shared layout. It was not made by this layout");
  return { rendered, project, record };
}

function overlayDigest(rendered: RenderedLayout): string {
  const overlay = rendered.files.find((file) => file.path === "overlay.yaml");
  return createHash("sha256")
    .update(overlay?.content ?? "")
    .digest("hex");
}

function listed(problems: string[]): string {
  return problems.map((problem) => `\n  - ${problem}`).join("");
}

async function pause(ctx: StepContext, pollMs: number, reason: () => string): Promise<void> {
  try {
    await sleep(pollMs, undefined, { signal: ctx.signal });
  } catch {
    throw new Error(reason());
  }
}

// ---------------------------------------------------------------------------------------------
// Docker's disk

// Room a start needs on Docker's disk: Postgres keeps every node's data there, and the hosts their
// logs. A network's Postgres volume grew to 0.8 to 0.9 GB in the spike; this is the floor to start.
export const MIN_FREE_DISK_MIB = 1024;

// The Postgres image of the merged configuration: on this machine once the network ran, and pulled
// by the first start otherwise.
export function postgresImageOf(merged: unknown): string | null {
  const services = (merged as { services?: Record<string, { image?: unknown }> } | null)?.services;
  const image = services?.["postgres"]?.image;
  return typeof image === "string" && image !== "" ? image : null;
}

export function diskMessage(freeMiB: number): string {
  return (
    `Docker's disk has ${freeMiB} MiB free, and starting the network needs at least ${MIN_FREE_DISK_MIB} MiB: Postgres keeps every node's data there. ` +
    "Docker Desktop keeps everything in one virtual disk, whose free space your computer's free space does not show. " +
    "Free space in it, then try again: docker builder prune deletes Docker's build cache, for every project on this machine, and docker image prune deletes untagged images no container uses. " +
    "Or raise the disk limit in Docker Desktop's settings, if your computer has the room. Nothing was started"
  );
}

// Null when there is room, or when the free space cannot be read: an unknown is not a refusal.
async function diskProblem(ctx: StepContext, project: ComposeProject): Promise<string | null> {
  const read = ctx.driver.freeDiskMiB;
  if (read === undefined) return null;
  let image: string | null;
  try {
    image = postgresImageOf(await ctx.driver.mergedConfig(project));
  } catch {
    return null;
  }
  if (image === null) return null;
  const free = await read.call(ctx.driver, image);
  return free !== null && free < MIN_FREE_DISK_MIB ? diskMessage(free) : null;
}

// ---------------------------------------------------------------------------------------------
// Hosts

interface HostState {
  running: boolean;
  healthy: boolean;
  // Set when the host is not running and a container of it exited.
  exitCode: number | null;
}

// The last line a host's exited container wrote, such as Postgres's "No space left on device", so a
// failed step says why. Null when there is none or the logs cannot be read.
async function lastLogLine(ctx: StepContext, project: string, service: string): Promise<string | null> {
  try {
    const container = (await ctx.driver.snapshot(project)).find((run) => run.service === service && run.state !== "running");
    if (container === undefined) return null;
    const lines = await ctx.driver.logs(container.name, { tail: 20 });
    const said = lines
      .map((line) => line.replace(/^\S+Z\s+/, "").trim())
      .filter((line) => line !== "")
      .pop();
    return said === undefined ? null : said.slice(0, 300);
  } catch {
    return null;
  }
}

function hostState(runs: ContainerRun[], service: string): HostState {
  const mine = runs.filter((run) => run.service === service);
  const running = mine.find((run) => run.state === "running");
  if (running !== undefined) return { running: true, healthy: running.health === "healthy", exitCode: null };
  const exited = mine.find((run) => run.state === "exited" || run.state === "dead");
  return { running: false, healthy: false, exitCode: exited?.exitCode ?? null };
}

async function hostStates(ctx: StepContext, project: string): Promise<Record<string, HostState>> {
  const runs = await ctx.driver.snapshot(project);
  return Object.fromEntries(HOSTS.map((host) => [host, hostState(runs, host)]));
}

interface Readiness {
  ready: boolean;
  waitingFor: string[];
  // Hosts that exited with a code other than 0 or 143. With `restart: "no"` they stay down, so
  // waiting longer is pointless. A unit that cannot start can take the whole Splice process down
  // with it (spike, F15).
  crashed: string[];
  // Hosts that were stopped, exiting with 0 or 143 (SIGTERM), as when Docker restarts. Not a crash,
  // and they stay down too.
  stopped: string[];
}

// Every host running and healthy, and every unit with a validator app answering. Upstream's health
// checks cover the SV's nodes but none of the generated ones, so those are asked one by one.
async function readiness(ctx: StepContext, target: Target): Promise<Readiness> {
  const hosts = await hostStates(ctx, target.project.project);
  const exited = Object.entries(hosts).filter(([, host]) => !host.running && host.exitCode !== null);
  const cleanly = (code: number | null): boolean => code === 0 || code === 143;
  const crashed = exited.filter(([, host]) => !cleanly(host.exitCode)).map(([name, host]) => `${name} (exit code ${host.exitCode})`);
  const stopped = exited.filter(([, host]) => cleanly(host.exitCode)).map(([name, host]) => `${name} (exit code ${host.exitCode})`);
  const waitingFor = Object.entries(hosts)
    .filter(([, host]) => !(host.running && host.healthy))
    .map(([name]) => name);
  const apps = target.record.units.filter((unit) => unit.endpoints.some((endpoint) => endpoint.name === ENDPOINT_NAMES.validatorApi)).map((unit) => unit.id);
  const answers = await Promise.all(
    apps.map(async (id) => {
      try {
        return (await ctx.nodes.validatorApp(id).ready()) ? null : id;
      } catch (error) {
        if (error instanceof NodeError) return `${id} (${error.reason})`;
        throw error;
      }
    }),
  );
  waitingFor.push(...answers.filter((answer): answer is string => answer !== null));
  return { ready: waitingFor.length === 0, waitingFor, crashed, stopped };
}

// ---------------------------------------------------------------------------------------------
// apply()

export function writeConfigStep(): StepDef {
  return {
    id: "shared:write-config",
    class: "safe",
    title: "Write the generated configuration",
    interrupts: null,
    loses: null,
    deadlineMs: 30_000,
    async probe(ctx) {
      const { rendered, project } = targetOf(ctx);
      if (rendered.problems.length > 0) return "not-done";
      try {
        for (const file of rendered.files) if (!(await fileMatches(join(project.dir, file.path), file.content, modeOf(file)))) return "not-done";
        return "done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      const { rendered, project } = targetOf(ctx);
      if (rendered.problems.length > 0) throw new Error(`the configuration has problems. Nothing was written or started:${listed(rendered.problems)}`);
      for (const file of rendered.files) await writeAtomic(join(project.dir, file.path), file.content, modeOf(file));
      ctx.log(`wrote configuration ${rendered.configHash}`);
    },
  };
}

async function mergedProblems(ctx: StepContext, target: Target): Promise<string[]> {
  const merged = await ctx.driver.mergedConfig(target.project);
  const applied = await readJsonIfPresent(join(target.project.dir, EFFECTIVE_FILE));
  return checkMerged(target.record, merged, applied);
}

// Validates before anything starts. One misconfigured node can stop every node in the shared
// processes (spike, F13).
export function checkConfigStep(): StepDef {
  return {
    id: "shared:check-config",
    class: "safe",
    title: "Check the merged configuration against the unit rules",
    interrupts: null,
    loses: null,
    deadlineMs: 120_000,
    async probe(ctx) {
      const target = targetOf(ctx);
      try {
        return (await mergedProblems(ctx, target)).length === 0 ? "done" : "not-done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      const target = targetOf(ctx);
      const problems = await mergedProblems(ctx, target);
      if (problems.length > 0) throw new Error(`the merged configuration breaks the unit rules. Nothing was started:${listed(problems)}`);
    },
  };
}

export function startPostgresStep(pollMs = POLL_MS): StepDef {
  return {
    id: "shared:start-postgres",
    class: "safe",
    title: "Make sure Postgres runs",
    interrupts: null,
    loses: null,
    deadlineMs: 300_000,
    async probe(ctx) {
      const { project } = targetOf(ctx);
      try {
        const postgres = (await hostStates(ctx, project.project)).postgres;
        return postgres?.running === true && postgres.healthy ? "done" : "not-done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      const { project } = targetOf(ctx);
      const disk = await diskProblem(ctx, project);
      if (disk !== null) throw new Error(disk);
      // Postgres's definition does not depend on the units, so this never restarts a running one.
      ctx.progress?.("starting Postgres");
      await ctx.driver.up(project, { services: ["postgres"], signal: ctx.signal });
      ctx.progress?.("waiting for Postgres to report healthy");
      for (;;) {
        const postgres = (await hostStates(ctx, project.project)).postgres;
        if (postgres?.running === true && postgres.healthy) return;
        if (postgres?.exitCode !== null && postgres?.exitCode !== undefined) {
          const said = await lastLogLine(ctx, project.project, "postgres");
          throw new Error(`Postgres exited with code ${postgres.exitCode}${said === null ? "" : `. It said: ${said}`}`);
        }
        await pause(ctx, pollMs, () => "Postgres did not become healthy in time");
      }
    },
  };
}

async function missingDatabases(ctx: StepContext, target: Target): Promise<string[] | null> {
  const container = await postgresContainer(ctx.driver, target.project.project);
  if (container === null) return null;
  const existing = await listDatabases(ctx.driver, container);
  return target.rendered.databases.filter((database) => !existing.has(database));
}

export function createDatabasesStep(): StepDef {
  return {
    id: "shared:create-databases",
    class: "safe",
    title: "Create the new nodes' databases in the running Postgres",
    interrupts: null,
    loses: null,
    deadlineMs: 120_000,
    async probe(ctx) {
      const target = targetOf(ctx);
      try {
        const missing = await missingDatabases(ctx, target);
        return missing !== null && missing.length === 0 ? "done" : "not-done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      const target = targetOf(ctx);
      const container = await postgresContainer(ctx.driver, target.project.project);
      if (container === null) throw new Error("Postgres is not running");
      const existing = await listDatabases(ctx.driver, container);
      for (const database of target.rendered.databases) {
        if (existing.has(database)) continue;
        await createDatabase(ctx.driver, container, database);
        ctx.log(`created database ${database}`);
      }
    },
  };
}

async function appliedMatches(ctx: StepContext, target: Target): Promise<boolean> {
  const marker = await readJsonIfPresent(join(target.project.dir, APPLIED_FILE));
  if (typeof marker !== "object" || marker === null) return false;
  const { configHash, overlay } = marker as { configHash?: unknown; overlay?: unknown };
  if (configHash !== target.rendered.configHash || overlay !== overlayDigest(target.rendered)) return false;
  const hosts = await hostStates(ctx, target.project.project);
  return HOSTS.every((host) => hosts[host]?.running === true);
}

// Starts the hosts, or recreates the ones whose definition changed. Compose recreates exactly what
// changed: with an unchanged rendering it does nothing (spike, F14).
export function restartHostsStep(): StepDef {
  return {
    id: "shared:restart-hosts",
    class: "disruptive",
    restartsHosts: true,
    title: "Start or restart the shared processes with the new configuration",
    interrupts: "Every node in the shared Canton and Splice processes, the SV's included, is away for one to two minutes. Data is kept",
    loses: null,
    deadlineMs: 900_000,
    async probe(ctx) {
      const target = targetOf(ctx);
      try {
        return (await appliedMatches(ctx, target)) ? "done" : "not-done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      const target = targetOf(ctx);
      const disk = await diskProblem(ctx, target.project);
      if (disk !== null) throw new Error(disk);
      // Upstream's Compose file starts Splice only once Canton reports healthy, so this takes a minute
      // or two on a first start.
      ctx.progress?.("starting the shared processes. Compose starts Splice once Canton reports healthy");
      await ctx.driver.up(target.project, { signal: ctx.signal });
      // The merged configuration holds machine paths and onboarding secrets: local state, owner-only.
      const merged = await ctx.driver.mergedConfig(target.project);
      await writeAtomic(join(target.project.dir, EFFECTIVE_FILE), JSON.stringify(merged, null, 2) + "\n", 0o600);
      const marker = { configHash: target.rendered.configHash, overlay: overlayDigest(target.rendered), at: new Date().toISOString() };
      await writeAtomic(join(target.project.dir, APPLIED_FILE), JSON.stringify(marker, null, 2) + "\n", 0o600);
      ctx.log(`started the shared processes with configuration ${target.rendered.configHash}`);
    },
  };
}

// Waits until every node is ready. Fails at once when a host exits. The operation engine records
// the configuration as the one that last became ready (state.ready) once this, the last apply step,
// is done: a layout's steps leave state.ready to the engine.
export function waitReadyStep(pollMs = POLL_MS): StepDef {
  return {
    id: "shared:wait-ready",
    class: "safe",
    title: "Wait until every node is ready",
    interrupts: null,
    loses: null,
    // Restarts took 95 to 230 seconds with ten validators. A cold start of the SV took 135.
    deadlineMs: 900_000,
    // Done when the hosts were started with this configuration, still run, and every node is ready.
    async probe(ctx) {
      const target = targetOf(ctx);
      try {
        if (!(await appliedMatches(ctx, target))) return "not-done";
        return (await readiness(ctx, target)).ready ? "done" : "not-done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      const target = targetOf(ctx);
      let waitingFor: string[] = [];
      for (;;) {
        const now = await readiness(ctx, target);
        if (now.crashed.length > 0) throw new Error(`the shared processes stopped: ${now.crashed.join(", ")}`);
        if (now.stopped.length > 0)
          throw new Error(`the shared processes were stopped from outside, not crashed: ${now.stopped.join(", ")}. Docker may have restarted`);
        if (now.ready) break;
        waitingFor = now.waitingFor;
        ctx.progress?.(`waiting for ${waitingFor.join(", ")}`);
        await pause(ctx, pollMs, () => `not ready in time, still waiting for ${waitingFor.join(", ")}`);
      }
      ctx.log(`configuration ${target.rendered.configHash} is ready`);
    },
  };
}

export function applySteps(): StepDef[] {
  return [writeConfigStep(), checkConfigStep(), startPostgresStep(), createDatabasesStep(), restartHostsStep(), waitReadyStep()];
}

// ---------------------------------------------------------------------------------------------
// release()

// Drops a removed unit's databases. Runs only after an approved removal, once the hosts run without
// the unit, so nothing holds the databases any more.
export function dropDatabasesStep(unit: UnitSpec, databases: string[]): StepDef {
  return {
    id: `${unit.id}:drop-databases`,
    class: "destructive",
    title: `Drop ${unit.id}'s databases`,
    interrupts: null,
    loses: `${unit.id}'s databases ${databases.join(" and ")}: its ledger, keys, and wallet. Its license and party hostings stay on the synchronizer`,
    deadlineMs: 120_000,
    async probe(ctx) {
      try {
        const container = await postgresContainer(ctx.driver, projectName(ctx.spec.name));
        if (container === null) return "unknown";
        const existing = await listDatabases(ctx.driver, container);
        return databases.some((database) => existing.has(database)) ? "not-done" : "done";
      } catch {
        return "unknown";
      }
    },
    async act(ctx) {
      const container = await postgresContainer(ctx.driver, projectName(ctx.spec.name));
      if (container === null) throw new Error(`Postgres is not running, so ${unit.id}'s databases cannot be dropped`);
      for (const database of databases) {
        await dropDatabase(ctx.driver, container, database);
        ctx.log(`dropped database ${database}`);
      }
    },
  };
}

export function releaseSteps(unit: UnitSpec, contribution: Contribution): StepDef[] {
  return contribution.databases.length === 0 ? [] : [dropDatabasesStep(unit, [...contribution.databases])];
}
