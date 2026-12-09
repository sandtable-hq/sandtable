// Small fakes for the services tests: a world that stands in for Docker and the nodes, a layout, an sv
// and a validator unit kind, a runtime driver, and node access. They follow the model's interfaces
// and the order of operations the spike proved (e2e/spike/e12-shared.ts), with none of the detail.

import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeAdmin } from "@sandtable/testkit";
import {
  SPEC_API_VERSION,
  apiVersionOf,
  canonicalJson,
  networkFileOf,
  type ChangeCost,
  type ComposeProject,
  type ConnectivityDirection,
  type Contribution,
  type ContainerRun,
  type DiscoveredProject,
  type Layout,
  type LedgerApi,
  type NetworkSpecInput,
  type NodeAccess,
  type Observation,
  type ProbeContext,
  type RenderedLayout,
  type RuntimeDriver,
  type StepDef,
  type UnitKind,
  type UnitSpec,
} from "@sandtable/model";
import { networkPaths, projectPaths } from "@sandtable/store";
import type { NetworkContext } from "../src/index.ts";

export const HOSTS = ["canton", "splice", "postgres"];

// What Docker and the nodes would say.
export class World {
  // The configuration the shared hosts were last started with, and whether they run.
  hostsHash: string | null = null;
  hostsRunning = false;
  // Every container stopped, Postgres included.
  allStopped = false;
  dockerDown = false;
  databases = new Set<string>();
  secretsIssued = 0;
  restarts = 0;
  stops = 0;
  // Configurations whose hosts never become ready.
  failHashes = new Set<string>();
  // Units whose configuration breaks the hosts, like a validator with a secret the SV never issued.
  breaking = new Set<string>();
  // When set, the restart waits for this before it finishes.
  holdRestart: Promise<void> | null = null;
  // Called with the count of each restart, before it happens. May wait.
  onRestart: ((count: number) => Promise<void>) | null = null;
  // When set, the script step waits for this.
  holdScript: Promise<void> | null = null;
  // When set, the wait for readiness waits for this first.
  holdWait: Promise<void> | null = null;
  // Pre-flight refuses, with this reason.
  refusePreflight: string | null = null;
  // `docker stats` fails while the rest of Docker answers.
  statsDown = false;
  // `docker stats` answers "--" for every container: Docker could not measure them.
  unmeasured = false;
  // What discovery by label finds. Null: the containers `snapshot` shows, without labels.
  discovered: DiscoveredProject[] | null = null;
  // What each `down` asked for: true when it deleted the volumes too.
  downs: boolean[] = [];
  // The labels discovery finds on the network's containers, such as its instance id.
  containerLabels: Record<string, string> = {};
  // The exit code the hosts left when they stopped: 143 when stopped, 1 after a crash.
  hostsExitCode = 143;
  // Units whose join has a step that cannot be probed, like a script.
  unprobeable = new Set<string>();
  scriptRuns = 0;
  log: string[] = [];
  logLines: Record<string, string[]> = {};
  // Units in the configuration the hosts run.
  included: string[] = [];
  // The Admin API, for units whose participant it knows (see `participant`). A restart of the hosts
  // starts those participants again, which connects them to their synchronizers.
  admin = new FakeAdmin();
  adminUnits = new Set<string>();
  // Node access has no Admin API at all, as a daemon without its protos.
  noAdmin = false;

  // A participant for the unit in the Admin API, connected to the sv's synchronizer.
  participant(unit: string): void {
    this.admin.addNode(unit, "participant");
    this.admin.register(unit, { alias: "global", synchronizerId: SYNCHRONIZER });
    this.adminUnits.add(unit);
  }

  connected(unit: string): boolean {
    return this.admin.connectionsOf(unit).some((connection) => connection.connected);
  }
}

export const SYNCHRONIZER = "global::1220aa";

const PROJECT = (name: string): ComposeProject => ({
  project: `st-${name}`,
  projectDirectory: "/upstream/localnet",
  dir: `/net/${name}`,
  files: ["compose.yaml", "overlay.yaml"],
  envFiles: [],
  profiles: [],
  allProfiles: [],
  env: {},
});

export function fakeLayout(world: World): Layout {
  return {
    name: "shared",
    render(input): RenderedLayout {
      const configHash = createHash("sha256")
        .update(canonicalJson(input.units.map((item) => ({ id: item.unit.id, contribution: item.contribution }))))
        .digest("hex")
        .slice(0, 16);
      const ports = input.units.flatMap((item) => item.contribution.ports);
      const seen = new Set<number>();
      const problems: string[] = [];
      for (const port of ports) {
        if (seen.has(port.host)) problems.push(`port ${port.host} is used twice`);
        seen.add(port.host);
      }
      return {
        configHash,
        projects: [PROJECT(input.spec.name)],
        files: [],
        ports,
        databases: input.units.flatMap((item) => item.contribution.databases),
        problems,
      };
    },
    classify(before, after): ChangeCost {
      if (before === null || before.configHash === after.configHash) return { restarts: [], expectedSeconds: 0, class: "safe" };
      return { restarts: ["canton", "splice"], expectedSeconds: 90, class: "disruptive" };
    },
    hostsOf: () => HOSTS,
    apply(): StepDef[] {
      return [
        {
          id: "databases",
          class: "safe",
          title: "Create the databases",
          interrupts: null,
          loses: null,
          deadlineMs: 10_000,
          probe: async (ctx) => (world.dockerDown ? "unknown" : (ctx.rendered?.databases ?? []).every((db) => world.databases.has(db)) ? "done" : "not-done"),
          act: async (ctx) => {
            if (world.dockerDown) throw new Error("Docker is not running");
            for (const db of ctx.rendered?.databases ?? []) world.databases.add(db);
          },
        },
        {
          id: "restart",
          class: "disruptive",
          restartsHosts: true,
          title: "Restart the shared hosts",
          interrupts: "Every node restarts",
          loses: null,
          deadlineMs: 10_000,
          probe: async (ctx) => (world.dockerDown ? "unknown" : world.hostsRunning && world.hostsHash === ctx.rendered?.configHash ? "done" : "not-done"),
          act: async (ctx) => {
            if (world.dockerDown) throw new Error("Docker is not running");
            world.restarts++;
            world.log.push(`restart ${ctx.rendered?.configHash}`);
            if (world.holdRestart !== null) await world.holdRestart;
            if (world.onRestart !== null) await world.onRestart(world.restarts);
            world.hostsHash = ctx.rendered?.configHash ?? null;
            world.hostsRunning = true;
            world.hostsExitCode = 143;
            world.allStopped = false;
            world.included = (ctx.rendered?.databases ?? []).filter((db) => db.startsWith("participant-")).map((db) => db.slice("participant-".length));
            for (const unit of world.included) if (world.adminUnits.has(unit)) world.admin.restartParticipant(unit);
          },
        },
        {
          id: "wait",
          class: "safe",
          title: "Wait until every node is ready",
          interrupts: null,
          loses: null,
          deadlineMs: 10_000,
          probe: async (ctx) => {
            // A held wait has not finished.
            if (world.holdWait !== null) return "not-done";
            const hash = ctx.rendered?.configHash ?? "";
            const broken = world.failHashes.has(hash) || world.included.some((id) => world.breaking.has(id));
            return world.hostsRunning && world.hostsHash === hash && !broken ? "done" : "not-done";
          },
          act: async (ctx) => {
            ctx.progress?.("waiting for the fake hosts");
            if (world.holdWait !== null) await world.holdWait;
            const hash = ctx.rendered?.configHash ?? "";
            if (world.failHashes.has(hash) || world.included.some((id) => world.breaking.has(id))) {
              world.hostsRunning = false;
              world.hostsExitCode = 1;
              throw new Error("splice exited with code 1");
            }
            if (!world.hostsRunning) throw new Error(`the hosts stopped with exit code ${world.hostsExitCode}`);
          },
        },
      ];
    },
    release(unit: UnitSpec, contribution: Contribution): StepDef[] {
      return [
        {
          id: "drop-databases",
          class: "destructive",
          title: `Drop ${unit.id}'s databases`,
          interrupts: null,
          loses: `${contribution.databases.join(", ")}`,
          deadlineMs: 10_000,
          probe: async () => (contribution.databases.some((db) => world.databases.has(db)) ? "not-done" : "done"),
          act: async () => {
            for (const db of contribution.databases) world.databases.delete(db);
          },
        },
      ];
    },
  };
}

function contribution(unit: UnitSpec, portBase: number, secret: string | null): Contribution {
  const participant = unit.kind === "sv" ? "sv" : unit.id;
  return {
    canton: { conf: `participant ${participant}`, authConf: "" },
    splice: { conf: `validator ${participant}${secret === null ? "" : ` secret ${secret}`}`, authConf: "" },
    databases: [`participant-${participant === "sv" ? unit.id : participant}`, `validator-${unit.id}`],
    ports: [
      { name: "json-api", host: portBase + 75, container: portBase + 75, protocol: "http", auth: "token" },
      { name: "admin-api", host: portBase + 2, container: portBase + 2, protocol: "grpc", auth: "none" },
    ],
    env: secret === null ? {} : { [`SECRET_${unit.id}`]: secret },
    additionalConfig: { canton: [], splice: [] },
    memoryMiB: unit.kind === "sv" ? 4200 : 300,
    databaseConnections: 21,
  };
}

function identityStep(world: World, id: string): StepDef {
  return {
    id: "identity",
    class: "safe",
    title: `Record ${id}'s identity`,
    interrupts: null,
    loses: null,
    deadlineMs: 10_000,
    probe: async (ctx) => (ctx.state.units[id]?.identity !== undefined ? "done" : "not-done"),
    act: async (ctx) => {
      const unit = ctx.state.units[id];
      if (unit === undefined) throw new Error(`${id} is not in state`);
      if (!world.hostsRunning) throw new Error(`${id} is not ready`);
      unit.identity = {
        participantId: await ctx.nodes.ledger(id, { userId: "ledger-api-user" }).participantId(),
        operatorParty: await ctx.nodes.validatorApp(id).operatorParty(),
      };
    },
  };
}

// The validator's connectivity steps in brief: probe, act, and probe over the Admin API.
function connectivityStep(id: string, direction: ConnectivityDirection): StepDef {
  const offline = direction === "offline";
  return {
    id: offline ? "disconnect" : "reconnect",
    class: "safe",
    title: offline ? `Disconnect ${id}` : `Connect ${id} again`,
    interrupts: offline ? `${id} stops seeing and confirming transactions` : null,
    loses: null,
    deadlineMs: 10_000,
    probe: async (ctx) => {
      try {
        const list = await (ctx.nodes.admin?.(id).participant.synchronizers() ?? Promise.reject(new Error("no Admin API")));
        const connected = list.some((connection) => connection.connected);
        return connected === offline ? "not-done" : "done";
      } catch {
        return "unknown";
      }
    },
    act: async (ctx) => {
      const participant = ctx.nodes.admin?.(id).participant;
      if (participant === undefined) throw new Error("no Admin API");
      for (const connection of await participant.synchronizers()) {
        if (offline && connection.connected) await participant.disconnect(connection.alias);
        if (!offline && !connection.connected && !(await participant.reconnect(connection.alias))) throw new Error(`${connection.alias} did not answer`);
      }
    },
  };
}

export function fakeKinds(world: World): Record<string, UnitKind> {
  const probe = async (unit: UnitSpec, ctx: ProbeContext): Promise<Observation> => {
    const base = { participantId: null, operatorParty: null, endpoints: [] };
    if (ctx.state.units[unit.id]?.intent === "offline") {
      try {
        const list = await (ctx.nodes.admin?.(unit.id).participant.synchronizers() ?? Promise.reject(new Error("no Admin API")));
        if (!list.some((connection) => connection.connected)) return { status: "stopped", detail: "offline", ...base };
        return { status: "running", detail: "should be offline", ...base };
      } catch (error) {
        return { status: "unknown", detail: String(error), ...base };
      }
    }
    return { status: world.hostsRunning && world.included.includes(unit.id) ? "running" : "degraded", detail: null, ...base };
  };
  const sv: UnitKind = {
    kind: "sv",
    contribute: (input) => contribution(input.unit, input.portBase, null),
    steps: (action, unit) => (action === "join" ? { prepare: [], settle: [identityStep(world, unit.id)] } : { prepare: [], settle: [] }),
    probe,
  };
  const validator: UnitKind = {
    kind: "validator",
    contribute: (input) => contribution(input.unit, input.portBase, input.onboardingSecret),
    steps: (action, unit) => {
      if (action !== "join") return { prepare: [], settle: [] };
      const prepare: StepDef[] = [
        {
          id: "onboarding-secret",
          class: "safe",
          title: `Get an onboarding secret for ${unit.id}`,
          interrupts: null,
          loses: null,
          deadlineMs: 10_000,
          probe: async (ctx) => (ctx.state.units[unit.id]?.onboardingSecret !== undefined ? "done" : "not-done"),
          act: async (ctx) => {
            const secret = await ctx.nodes.svApp().issueOnboardingSecret();
            const known = ctx.state.units[unit.id];
            if (known !== undefined) known.onboardingSecret = { value: secret, issuedAt: new Date().toISOString() };
          },
        },
      ];
      const settle: StepDef[] = [identityStep(world, unit.id)];
      if (world.unprobeable.has(unit.id)) {
        settle.push({
          id: "script",
          class: "safe",
          title: `Run ${unit.id}'s script`,
          interrupts: null,
          loses: null,
          deadlineMs: 10_000,
          probe: async () => "unknown",
          act: async () => {
            world.scriptRuns++;
            if (world.holdScript !== null) await world.holdScript;
          },
        });
      }
      return { prepare, settle };
    },
    probe,
    connectivity: (direction, unit) => [connectivityStep(unit.id, direction)],
  };
  return { sv, validator };
}

export function fakeDriver(world: World): RuntimeDriver {
  const check = (): void => {
    if (world.dockerDown) throw new Error("Cannot connect to the Docker daemon");
  };
  const driver: RuntimeDriver = {
    preflight: async (input) => {
      check();
      const problems = world.refusePreflight === null ? [] : [world.refusePreflight];
      return { ok: problems.length === 0, dockerMiB: 7833, availableMiB: 7000, neededMiB: input.neededMiB, busyPorts: [], problems };
    },
    mergedConfig: async () => ({}),
    up: async () => {
      check();
      world.hostsRunning = true;
    },
    stop: async () => {
      check();
      world.stops++;
      world.hostsRunning = false;
      world.hostsExitCode = 143;
      world.allStopped = true;
    },
    down: async (project, options) => {
      check();
      world.downs.push(options.volumes);
      world.hostsRunning = false;
      // With the volumes, nothing of the network is left: its containers and its databases go.
      if (options.volumes) {
        world.hostsHash = null;
        world.databases.clear();
        if (world.discovered !== null) world.discovered = world.discovered.filter((found) => found.project !== project.project);
      }
    },
    snapshot: async (project): Promise<ContainerRun[]> => {
      check();
      if (world.hostsHash === null) return [];
      const up = (service: string): boolean => world.hostsRunning || (service === "postgres" && !world.allStopped);
      return HOSTS.map((service) => ({
        name: `${project}-${service}`,
        service,
        id: `id-${service}`,
        state: up(service) ? "running" : "exited",
        exitCode: up(service) ? 0 : world.hostsExitCode,
        startedAt: "2026-11-30T10:00:00Z",
        health: world.hostsRunning ? "healthy" : null,
      }));
    },
    stats: async (project) => {
      check();
      if (world.statsDown) throw new Error("docker stats timed out");
      if (!world.hostsRunning) return [];
      return HOSTS.map((service) => ({ name: `${project}-${service}`, memoryMiB: world.unmeasured ? null : 1000, limitMiB: world.unmeasured ? null : 4096 }));
    },
    exec: async () => ({ code: 0, stdout: "", stderr: "" }),
    logs: async (container) => {
      check();
      return world.logLines[container] ?? [];
    },
    imageDigests: async () => ({}),
    listProjects: async (prefix) => {
      check();
      if (world.discovered !== null) return world.discovered.filter((found) => found.project.startsWith(prefix));
      const containers = await driver.snapshot(prefix);
      return containers.length === 0
        ? []
        : [{ project: prefix, containers: containers.map((container) => ({ ...container, labels: { ...world.containerLabels } })), networks: [], volumes: [] }];
    },
  };
  return driver;
}

function notUsed(name: string): () => never {
  return () => {
    throw new Error(`${name} is not used in these tests`);
  };
}

export function fakeNodes(world: World): NodeAccess {
  const ledger = (unit: string): LedgerApi => ({
    ready: async () => world.hostsRunning,
    participantId: async () => `${unit}::1220${unit.length}`,
    connectedSynchronizers: async () => (world.hostsRunning ? [{ alias: "global", synchronizerId: "global::1220aa" }] : []),
    ledgerEnd: notUsed("ledgerEnd"),
    latestPrunedOffset: notUsed("latestPrunedOffset"),
    parties: notUsed("parties"),
    allocateParty: notUsed("allocateParty"),
    users: notUsed("users"),
    createUser: notUsed("createUser"),
    deleteUser: notUsed("deleteUser"),
    setPrimaryParty: notUsed("setPrimaryParty"),
    rights: notUsed("rights"),
    grantRights: notUsed("grantRights"),
    revokeRights: notUsed("revokeRights"),
    uploadDar: notUsed("uploadDar"),
    packages: notUsed("packages"),
    vetting: notUsed("vetting"),
    updatesPage: notUsed("updatesPage"),
    updateById: notUsed("updateById"),
    updateByOffset: notUsed("updateByOffset"),
    recordTimeToOffset: notUsed("recordTimeToOffset"),
    activeContracts: notUsed("activeContracts"),
    submit: notUsed("submit"),
  });
  const nodes: NodeAccess = {
    ledger,
    validatorApp: (unit) => ({ ready: async () => world.hostsRunning, operatorParty: async () => `st-${unit.replace(/-/g, "")}-1::1220` }),
    svApp: () => ({
      ready: async () => world.hostsRunning,
      issueOnboardingSecret: async () => {
        if (!world.hostsRunning) throw new Error("the SV app is not running");
        world.secretsIssued++;
        return `secret-${world.secretsIssued}`;
      },
    }),
    scan: () => ({ ready: async () => world.hostsRunning, validatorLicenses: async () => [] }),
  };
  return world.noAdmin ? nodes : { ...nodes, admin: (unit) => world.admin.api(unit) };
}

export const SPEC: NetworkSpecInput = {
  apiVersion: "sandtable/v1",
  name: "demo",
  stack: "splice-0.10.3",
  units: [
    { id: "global", kind: "sv" },
    { id: "bank-a", kind: "validator" },
    { id: "bank-b", kind: "validator" },
  ],
};

// A spec as the harness writes it: a v1 one with its units as sandtable/v2, anything else as it is,
// so a test can still write a broken file.
export function onDisk(value: unknown): unknown {
  const units = (value as { units?: unknown } | null)?.units;
  return apiVersionOf(value) === SPEC_API_VERSION && Array.isArray(units) ? networkFileOf(value as NetworkSpecInput) : value;
}

export interface Harness {
  dir: string;
  world: World;
  ctx: NetworkContext;
  logs: string[];
  writeSpec(spec: unknown): Promise<void>;
  cleanup(): Promise<void>;
}

export async function harness(spec: unknown = SPEC, world = new World()): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), "st-services-"));
  // Tests write their specs in the model's v1 shape; on disk they are sandtable/v2, which is what
  // Sandtable reads (model networkFileOf).
  const writeSpecFile = async (value: unknown): Promise<void> => writeFile(join(dir, "sandtable.json"), `${JSON.stringify(onDisk(value), null, 2)}\n`);
  await writeSpecFile(spec);
  const name = (spec as { name?: string }).name ?? "demo";
  let ids = 0;
  let clock = Date.parse("2026-11-30T10:00:00.000Z");
  const logs: string[] = [];
  const ctx: NetworkContext = {
    project: projectPaths(dir),
    network: networkPaths(dir, name),
    layout: fakeLayout(world),
    kinds: fakeKinds(world),
    driver: fakeDriver(world),
    nodes: fakeNodes(world),
    stack: {
      manifest: {
        id: "splice-0.10.3",
        splice: "x",
        canton: "x",
        damlSdk: "x",
        minCompose: "2.26.0",
        upstream: { repository: "r", tag: "t", path: "p" },
        upstreamFiles: {},
      },
      sha256: "c".repeat(64),
    },
    upstreamDir: "/upstream",
    tokens: { audience: "https://canton.network.global", token: (user) => `token-for-${user}` },
    now: () => new Date((clock += 1000)),
    newId: (prefix) => `${prefix}-${++ids}`,
    log: (message) => logs.push(message),
  };
  return { dir, world, ctx, logs, writeSpec: writeSpecFile, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
