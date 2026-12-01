// Small fakes for this package's tests: a runtime driver that keeps containers and databases in
// memory, node access that answers readiness, and helpers to render real unit contributions. The
// shared fakes in packages/testkit replace these once they exist. Not exported from the package.

import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  NodeError,
  StackManifestSchema,
  parseSpec,
  type ComposeProject,
  type ContainerRun,
  type Contribution,
  type DiscoveredProject,
  type ExecResult,
  type LedgerApi,
  type NetworkSpec,
  type NetworkSpecInput,
  type NetworkState,
  type NodeAccess,
  type PreflightResult,
  type RenderedLayout,
  type RuntimeDriver,
  type StackManifest,
  type StepContext,
  type StepDef,
  type UnitSpec,
} from "@sandtable/model";
import { contributeSv } from "@sandtable/unit-sv";
import { contributeValidator } from "@sandtable/unit-validator";
import { recordOf } from "./record.ts";
import { renderShared } from "./render.ts";
import { SERVICES, UPSTREAM_DATABASES } from "./upstream.ts";

export const repoRoot = join(import.meta.dirname, "..", "..", "..");

// The one stack manifest in stacks/, read without naming its version here.
export async function loadStack(): Promise<StackManifest> {
  const names = (await readdir(join(repoRoot, "stacks"))).filter((name) => name.endsWith(".json") && !name.endsWith(".qualification.json"));
  assert.equal(names.length, 1, "the tests expect exactly one stack manifest");
  return StackManifestSchema.parse(JSON.parse(await readFile(join(repoRoot, "stacks", names[0] ?? ""), "utf8")));
}

export function specOf(input: Omit<NetworkSpecInput, "apiVersion">): NetworkSpec {
  const parsed = parseSpec({ apiVersion: "sandtable/v1", ...input });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.value;
}

// What the operation engine passes to `render`: every unit with its contribution, ports from its
// block. Units without a secret are left out, as the engine does.
export function contributions(
  spec: NetworkSpec,
  stack: StackManifest,
  secrets: Record<string, string>,
  blocks: Record<string, number> = {},
): { unit: UnitSpec; contribution: Contribution }[] {
  return spec.units.flatMap((unit, index): { unit: UnitSpec; contribution: Contribution }[] => {
    const portBase = spec.runtime.portBase + 100 * (blocks[unit.id] ?? index);
    if (unit.kind === "sv") return [{ unit, contribution: contributeSv({ unit, spec, stack, portBase, onboardingSecret: null }) }];
    const secret = secrets[unit.id];
    if (secret === undefined) return [];
    return [{ unit, contribution: contributeValidator({ unit, spec, stack, portBase, onboardingSecret: secret }) }];
  });
}

export function render(spec: NetworkSpec, stack: StackManifest, secrets: Record<string, string>, networkDir = "/sandtable/demo"): RenderedLayout {
  return renderShared({ spec, stack, units: contributions(spec, stack, secrets), networkDir, upstreamDir: "/upstream" });
}

// The merged configuration Compose would resolve for a rendering, with the facts the checks read.
export function fakeMerged(rendered: RenderedLayout): Record<string, unknown> {
  const record = recordOf(rendered);
  assert.ok(record);
  const services: Record<string, unknown> = {};
  for (const name of SERVICES) {
    const ports = (record.services[name]?.ports ?? []).map((entry) => {
      const [hostIp, published, target] = [entry.split(":")[0], entry.split(":")[1], entry.split(":")[2]];
      return { mode: "ingress", host_ip: hostIp, target: Number(target), published, protocol: "tcp" };
    });
    const definition: Record<string, unknown> = { container_name: `${record.project}-${name}`, restart: "no", ports, labels: { "sandtable.layout": "shared" } };
    if (name === "canton" || name === "splice") {
      definition.volumes = [
        { type: "bind", source: join(record.dir, "config", record.configHash, name), target: "/app/app-user/on", read_only: true, bind: {} },
      ];
      definition.environment = { SV_PROFILE: "on", APP_PROVIDER_PROFILE: "off", APP_USER_PROFILE: "off" };
    }
    if (name === "postgres") definition.command = ["postgres", "-c", "max_connections=1000"];
    services[name] = definition;
  }
  return {
    name: record.project,
    services,
    networks: { default: { name: record.project, driver: "bridge", ipam: {} } },
    volumes: { postgres: { name: `${record.project}_postgres` }, "domain-upgrade-dump": { name: `${record.project}_domain-upgrade-dump` } },
  };
}

// A runtime driver over containers and databases kept in memory.
export class FakeDriver implements RuntimeDriver {
  containers: ContainerRun[] = [];
  databases = new Set<string>(UPSTREAM_DATABASES);
  merged: unknown = null;
  calls: string[] = [];
  // Free space on Docker's disk, as freeDiskMiB reads it. Null: it cannot be read.
  freeDisk: number | null = null;
  // What each container wrote, by container name, for logs.
  logLines: Record<string, string[]> = {};
  // How containers end up after a full `up`. Tests replace it to make a host crash.
  afterUp: (driver: FakeDriver) => void = (driver) => {
    for (const service of SERVICES) driver.set(service, { state: "running", health: "healthy" });
  };
  private started = 0;

  set(service: string, change: Partial<ContainerRun>): void {
    const existing = this.containers.find((run) => run.service === service);
    if (existing !== undefined) Object.assign(existing, change);
    else
      this.containers.push({
        name: `fake-${service}`,
        service,
        id: `id-${service}`,
        state: "running",
        exitCode: 0,
        startedAt: `t${++this.started}`,
        health: null,
        ...change,
      });
  }

  async preflight(input: { neededMiB: number; ports: number[]; minCompose: string }): Promise<PreflightResult> {
    return { ok: true, dockerMiB: 7836, availableMiB: 7836, neededMiB: input.neededMiB, busyPorts: [], problems: [] };
  }

  async mergedConfig(project: ComposeProject): Promise<unknown> {
    this.calls.push(`config ${project.project}`);
    return this.merged;
  }

  async up(project: ComposeProject, options?: { services?: string[]; signal?: AbortSignal }): Promise<void> {
    this.calls.push(`up ${project.project} ${options?.services?.join(",") ?? "all"}`);
    if (options?.services !== undefined) {
      for (const service of options.services) this.set(service, { state: "running", health: "healthy" });
      return;
    }
    this.afterUp(this);
  }

  async stop(): Promise<void> {
    for (const run of this.containers) Object.assign(run, { state: "exited", exitCode: 143 });
  }

  async down(): Promise<void> {
    this.containers = [];
  }

  async snapshot(project: string): Promise<ContainerRun[]> {
    this.calls.push(`snapshot ${project}`);
    return this.containers.map((run) => ({ ...run }));
  }

  async stats(): Promise<[]> {
    return [];
  }

  // Understands the three statements the layout sends to psql.
  async exec(container: string, argv: string[]): Promise<ExecResult> {
    this.calls.push(`exec ${container} ${argv.at(-1) ?? ""}`);
    const running = this.containers.find((run) => run.id === container && run.state === "running");
    if (running === undefined) return { code: 1, stdout: "", stderr: `container ${container} is not running` };
    const sql = argv.at(-1) ?? "";
    if (sql === "SELECT datname FROM pg_database") return { code: 0, stdout: [...this.databases].join("\n") + "\n", stderr: "" };
    const create = /^CREATE DATABASE "([^"]+)"$/.exec(sql);
    if (create?.[1] !== undefined) {
      if (this.databases.has(create[1])) return { code: 1, stdout: "", stderr: `database "${create[1]}" already exists` };
      this.databases.add(create[1]);
      return { code: 0, stdout: "", stderr: "" };
    }
    const drop = /^DROP DATABASE IF EXISTS "([^"]+)" WITH \(FORCE\)$/.exec(sql);
    if (drop?.[1] !== undefined) {
      this.databases.delete(drop[1]);
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected statement ${sql}` };
  }

  async logs(container: string): Promise<string[]> {
    return this.logLines[container] ?? [];
  }

  async freeDiskMiB(image: string): Promise<number | null> {
    this.calls.push(`df ${image}`);
    return this.freeDisk;
  }

  async imageDigests(): Promise<Record<string, string | null>> {
    return {};
  }

  async listProjects(): Promise<DiscoveredProject[]> {
    return [];
  }
}

// Node access where every validator app answers as `ready` says.
export class FakeNodes implements NodeAccess {
  ready = new Map<string, boolean | NodeError>();

  validatorApp(unit: string) {
    return {
      ready: async () => {
        const answer = this.ready.get(unit) ?? true;
        if (answer instanceof NodeError) throw answer;
        return answer;
      },
      operatorParty: async () => `${unit}::1220`,
    };
  }

  svApp() {
    return { ready: async () => true, issueOnboardingSecret: async () => "secret" };
  }

  scan() {
    return { ready: async () => true, validatorLicenses: async () => [] };
  }

  ledger(): LedgerApi {
    throw new NodeError("protocol", "the layout's steps do not use the Ledger API");
  }
}

export function emptyState(): NetworkState {
  return { stateVersion: 1, instanceId: "n-1", createdAt: "2026-11-30T18:00:00.000Z", appliedSpecRevision: null, units: {}, departed: [], ready: null };
}

export function contextOf(
  spec: NetworkSpec,
  stack: StackManifest,
  rendered: RenderedLayout | null,
  driver: RuntimeDriver,
  nodes: NodeAccess,
  state = emptyState(),
): StepContext {
  return {
    spec,
    specDir: "/nonexistent/project",
    stack,
    state,
    rendered,
    driver,
    nodes,
    journal: { append: async () => {} },
    operationId: "op-1",
    signal: AbortSignal.timeout(10_000),
    log: () => {},
  };
}

// Runs steps the way the operation engine does: probe, act if needed, probe again. Returns the ids
// of the steps that acted.
export async function runSteps(steps: StepDef[], ctx: StepContext): Promise<string[]> {
  const acted: string[] = [];
  for (const step of steps) {
    if ((await step.probe(ctx)) === "done") continue;
    await step.act(ctx);
    assert.equal(await step.probe(ctx), "done", `${step.id} is not done after acting`);
    acted.push(step.id);
  }
  return acted;
}
