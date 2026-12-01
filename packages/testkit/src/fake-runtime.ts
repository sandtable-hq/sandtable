// An in-memory RuntimeDriver (packages/model/src/runtime.ts). It cannot read Compose files, so a
// test tells it which services a project has: with `defineServices`, or with `setMergedConfig`,
// whose `services` it reads. `up` then creates, recreates, or starts their containers the way
// Compose does, every call is recorded in order, and faults are scripted ahead of time.

import {
  canonicalJson,
  type ComposeProject,
  type ContainerRun,
  type ContainerStats,
  type DiscoveredProject,
  type ExecResult,
  type PreflightResult,
  type RuntimeDriver,
} from "@sandtable/model";
import { fakeHex, systemClock, type Clock } from "./clock.ts";

export interface FakeService {
  name: string;
  // Defaults to Compose's own naming, `<project>-<service>-1`.
  containerName?: string;
  // Started only when one of these profiles is enabled. No profiles: always.
  profiles?: readonly string[];
  memoryMiB?: number;
  limitMiB?: number;
  // The exit code a stop leaves. The spike saw 143 for every JVM and 0 for Postgres and nginx (F10).
  stopExitCode?: number;
  // Health once running. Null for a service without a health check.
  health?: ContainerRun["health"];
  // What Compose compares to decide whether to recreate. When absent, the project's files, env
  // files, and variables are compared instead, so any change to them recreates every service.
  config?: unknown;
}

export interface DriverCall {
  method: keyof RuntimeDriver;
  // The project or container the call was about. Null for preflight and imageDigests.
  target: string | null;
  args: unknown;
  at: string;
}

// What happened to containers and volumes, in order.
export interface DriverEffect {
  kind: "created" | "recreated" | "started" | "stopped" | "exited" | "removed" | "left-temporary" | "volume-removed";
  project: string;
  // A container name or, for "volume-removed", a volume name.
  name: string;
  at: string;
}

export type ExecHandler = (container: string, argv: readonly string[]) => ExecResult | undefined | Promise<ExecResult | undefined>;

type ConfigSource = unknown | ((project: ComposeProject) => unknown);

// The optional last argument of every RuntimeDriver method on the integration branch's model:
// merged into the options object of up, down, and logs. The fake checks the signal when a call
// starts, and a held `up` gives up when the signal aborts or the timeout passes.
export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

// The signal a call honors: its own, aborted also when its timeout passes. The timer keeps the
// process alive while a held call waits, and `done` clears it.
function callSignal(options: CallOptions | undefined): { signal: AbortSignal | undefined; done(): void } {
  if (options?.timeoutMs === undefined) return { signal: options?.signal, done: () => {} };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException(`timed out after ${options.timeoutMs} ms`, "TimeoutError")), options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  return { signal, done: () => clearTimeout(timer) };
}

function checkSignal(options: CallOptions | undefined): void {
  options?.signal?.throwIfAborted();
}

interface FakeContainer {
  run: ContainerRun;
  project: string;
  fingerprint: string;
  def: FakeService;
}

interface UpFault {
  project: string | undefined;
  error: Error;
  // A service whose old container Compose was replacing when it died: left under the temporary
  // name `<id>_<name>` (spike, F15).
  leaveTemporary: string | undefined;
}

export interface FakeRuntimeOptions {
  clock?: Clock;
  // Docker's VM memory.
  dockerMiB?: number;
  composeVersion?: string;
}

export class FakeRuntimeDriver implements RuntimeDriver {
  readonly calls: DriverCall[] = [];
  readonly effects: DriverEffect[] = [];

  readonly #clock: Clock;
  #dockerMiB: number;
  #composeVersion: string;
  #availableMiB: number | null = null;
  readonly #busyPorts = new Set<number>();
  readonly #preflightProblems: string[] = [];
  readonly #services = new Map<string, FakeService[]>();
  readonly #configs = new Map<string, ConfigSource>();
  readonly #containers = new Map<string, FakeContainer>();
  readonly #volumes = new Map<string, Set<string>>();
  readonly #upFaults: UpFault[] = [];
  readonly #upGates: { project: string | undefined; promise: Promise<void> }[] = [];
  readonly #execHandlers: ExecHandler[] = [];
  readonly #execFaults: { container: string | undefined; result: ExecResult }[] = [];
  readonly #logs = new Map<string, string[]>();
  readonly #digests = new Map<string, string>();
  readonly #downListeners: ((project: string, volumes: boolean) => void)[] = [];
  readonly #upListeners: ((project: ComposeProject, started: readonly string[]) => void)[] = [];
  readonly #effectListeners: ((effect: DriverEffect) => void)[] = [];
  #counter = 0;

  constructor(options: FakeRuntimeOptions = {}) {
    this.#clock = options.clock ?? systemClock;
    this.#dockerMiB = options.dockerMiB ?? Math.round(7.65 * 1024);
    this.#composeVersion = options.composeVersion ?? "5.3.1";
  }

  // -------------------------------------------------------------------------------------------
  // Setting up

  // The services `up` runs for a project. Replaces any earlier definition.
  defineServices(project: string, services: readonly (FakeService | string)[]): void {
    this.#services.set(
      project,
      services.map((service) => (typeof service === "string" ? { name: service } : service)),
    );
  }

  // What mergedConfig returns, as a value or computed from the project it is asked for. Its
  // `services` (with `container_name` and `profiles`) and top-level `volumes` are used by `up` when
  // no services were defined with defineServices, and each service's entry is what is compared to
  // decide whether to recreate it.
  setMergedConfig(project: string, config: ConfigSource): void {
    this.#configs.set(project, config);
  }

  setImageDigest(image: string, digest: string | null): void {
    if (digest === null) this.#digests.delete(image);
    else this.#digests.set(image, digest);
  }

  addLogs(container: string, lines: readonly string[]): void {
    this.#logs.set(container, [...(this.#logs.get(container) ?? []), ...lines]);
  }

  // Answers `exec` calls. Handlers are asked newest first; one that returns undefined passes.
  onExec(handler: ExecHandler): () => void {
    this.#execHandlers.unshift(handler);
    return () => {
      const index = this.#execHandlers.indexOf(handler);
      if (index >= 0) this.#execHandlers.splice(index, 1);
    };
  }

  // Calls the listener after every `up` with the project and the containers it created, recreated,
  // or started.
  onUp(listener: (project: ComposeProject, started: readonly string[]) => void): void {
    this.#upListeners.push(listener);
  }

  // Calls the listener with every effect as it happens.
  onEffect(listener: (effect: DriverEffect) => void): void {
    this.#effectListeners.push(listener);
  }

  onDown(listener: (project: string, volumes: boolean) => void): void {
    this.#downListeners.push(listener);
  }

  // A Postgres for a project's service: `psql` through `exec` creates, drops, and lists databases,
  // and `down` with volumes empties it.
  usePostgres(project: string, service = "postgres", postgres = new FakePostgres()): FakePostgres {
    this.onExec((container, argv) => {
      const found = this.#find(container);
      if (!found || found.project !== project || found.def.name !== service) return undefined;
      return postgres.exec(argv);
    });
    this.onDown((downed, volumes) => {
      if (downed === project && volumes) postgres.reset();
    });
    return postgres;
  }

  // -------------------------------------------------------------------------------------------
  // Faults

  // The next `up` (of this project, if named) throws. With `leaveTemporary`, Compose dies while
  // replacing that service's container, which stays behind under a temporary name.
  failNextUp(options: { project?: string; message?: string; leaveTemporary?: string } = {}): void {
    this.#upFaults.push({
      project: options.project,
      error: new Error(options.message ?? "compose up failed"),
      leaveTemporary: options.leaveTemporary,
    });
  }

  // The next `up` waits until the returned function is called. An abort while it waits rejects it.
  holdNextUp(project?: string): () => void {
    let release = (): void => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#upGates.push({ project, promise });
    return release;
  }

  // The container stops by itself with this exit code: a crash, or 137 for an out-of-memory kill.
  exitContainer(container: string, exitCode: number): void {
    const found = this.#require(container);
    found.run = { ...found.run, state: "exited", exitCode, health: null };
    this.#effect("exited", found.project, container);
  }

  setHealth(container: string, health: ContainerRun["health"]): void {
    const found = this.#require(container);
    found.run = { ...found.run, health };
  }

  // The next `exec` (in this container, if named) returns this instead of reaching a handler.
  failNextExec(result: Partial<ExecResult> & { code: number }, container?: string): void {
    this.#execFaults.push({ container, result: { stdout: "", stderr: "", ...result } });
  }

  setBusyPorts(ports: readonly number[]): void {
    this.#busyPorts.clear();
    for (const port of ports) this.#busyPorts.add(port);
  }

  // Memory left in Docker's VM. Defaults to the VM's memory minus what running containers use.
  setAvailableMiB(availableMiB: number | null): void {
    this.#availableMiB = availableMiB;
  }

  setDockerMiB(dockerMiB: number): void {
    this.#dockerMiB = dockerMiB;
  }

  setComposeVersion(version: string): void {
    this.#composeVersion = version;
  }

  addPreflightProblem(problem: string): void {
    this.#preflightProblems.push(problem);
  }

  // -------------------------------------------------------------------------------------------
  // Inspecting

  containers(project?: string): ContainerRun[] {
    return [...this.#containers.values()]
      .filter((container) => project === undefined || container.project === project)
      .map((container) => ({ ...container.run }));
  }

  container(name: string): ContainerRun | undefined {
    const found = this.#containers.get(name);
    return found ? { ...found.run } : undefined;
  }

  volumes(project: string): string[] {
    return [...(this.#volumes.get(project) ?? [])];
  }

  // What discovery by label finds of a project, as packages/runtime's listProjects does: its
  // containers with their labels, read from each service's `labels` in the merged configuration it
  // was started with, and its volumes.
  discover(project: string): { containers: (ContainerRun & { labels: Record<string, string> })[]; volumes: string[] } {
    const containers = [...this.#containers.values()]
      .filter((container) => container.project === project)
      .map((container) => {
        const labels = (container.def.config as { labels?: unknown } | undefined)?.labels;
        const strings =
          typeof labels === "object" && labels !== null
            ? Object.entries(labels).filter((entry): entry is [string, string] => typeof entry[1] === "string")
            : [];
        return { ...container.run, labels: Object.fromEntries(strings) };
      });
    return { containers, volumes: this.volumes(project) };
  }

  // "method target" for each call, for short assertions.
  callLog(): string[] {
    return this.calls.map((call) => (call.target === null ? call.method : `${call.method} ${call.target}`));
  }

  // "kind name" for each effect.
  effectLog(): string[] {
    return this.effects.map((effect) => `${effect.kind} ${effect.name}`);
  }

  // -------------------------------------------------------------------------------------------
  // RuntimeDriver

  // Containers of `excludeProjects` do not count as using memory: they are the network a change
  // replaces.
  async preflight(
    input: { neededMiB: number; ports: number[]; minCompose: string; excludeProjects?: string[] },
    options?: CallOptions,
  ): Promise<PreflightResult> {
    this.#record("preflight", null, input);
    checkSignal(options);
    const usedMiB = [...this.#containers.values()]
      .filter((container) => container.run.state === "running" && !(input.excludeProjects ?? []).includes(container.project))
      .reduce((sum, container) => sum + (container.def.memoryMiB ?? 0), 0);
    const availableMiB = this.#availableMiB ?? this.#dockerMiB - usedMiB;
    const busyPorts = input.ports.filter((port) => this.#busyPorts.has(port));
    const problems = [...this.#preflightProblems];
    if (availableMiB < input.neededMiB) problems.push(`about ${input.neededMiB} MiB needed, ${availableMiB} MiB available`);
    if (busyPorts.length > 0) problems.push(`ports in use: ${busyPorts.join(", ")}`);
    if (compareVersions(this.#composeVersion, input.minCompose) < 0) problems.push(`Compose ${this.#composeVersion} is older than ${input.minCompose}`);
    return { ok: problems.length === 0, dockerMiB: this.#dockerMiB, availableMiB, neededMiB: input.neededMiB, busyPorts, problems };
  }

  async mergedConfig(project: ComposeProject, options?: CallOptions): Promise<unknown> {
    this.#record("mergedConfig", project.project, { files: project.files, profiles: project.profiles });
    checkSignal(options);
    const config = this.#configOf(project);
    if (config !== undefined) return config;
    const services = this.#services.get(project.project);
    if (!services) throw new Error(`no configuration for project ${project.project}: call defineServices or setMergedConfig`);
    return {
      name: project.project,
      services: Object.fromEntries(services.map((service) => [service.name, { container_name: this.#containerName(project.project, service) }])),
      networks: {},
      volumes: {},
    };
  }

  async up(project: ComposeProject, options: { services?: string[] } & CallOptions = {}): Promise<void> {
    this.#record("up", project.project, { services: options.services ?? null, profiles: project.profiles });
    checkSignal(options);
    const gateIndex = this.#upGates.findIndex((gate) => gate.project === undefined || gate.project === project.project);
    if (gateIndex >= 0) {
      const [gate] = this.#upGates.splice(gateIndex, 1);
      const { signal, done } = callSignal(options);
      try {
        await abortable(gate!.promise, signal);
      } finally {
        done();
      }
    }
    checkSignal(options);

    const wanted = this.#servicesOf(project).filter(
      (service) =>
        (options.services === undefined || options.services.includes(service.name)) &&
        ((service.profiles ?? []).length === 0 || (service.profiles ?? []).some((profile) => project.profiles.includes(profile))),
    );
    const faultIndex = this.#upFaults.findIndex((fault) => fault.project === undefined || fault.project === project.project);
    const fault = faultIndex >= 0 ? this.#upFaults.splice(faultIndex, 1)[0] : undefined;

    if (!this.#volumes.has(project.project)) this.#volumes.set(project.project, new Set(this.#volumeNames(project)));
    const started: string[] = [];
    for (const def of wanted) {
      const name = this.#containerName(project.project, def);
      const fingerprint = this.#fingerprint(project, def);
      // Containers are recognized by label, not by name: a temporary leftover is replaced.
      for (const [key, leftover] of this.#containers) {
        if (leftover.project === project.project && leftover.def.name === def.name && key !== name) {
          this.#containers.delete(key);
          this.#effect("removed", project.project, key);
        }
      }
      const existing = this.#containers.get(name);
      if (fault?.leaveTemporary === def.name) {
        if (existing) {
          this.#containers.delete(name);
          const temporary = `${existing.run.id.slice(0, 12)}_${name}`;
          this.#containers.set(temporary, { ...existing, run: { ...existing.run, name: temporary, state: "exited", exitCode: 137, health: null } });
          this.#effect("left-temporary", project.project, temporary);
        }
        throw fault.error;
      }
      if (!existing) {
        this.#containers.set(name, this.#newContainer(project.project, def, name, fingerprint));
        this.#effect("created", project.project, name);
        started.push(name);
      } else if (existing.fingerprint !== fingerprint) {
        this.#containers.set(name, this.#newContainer(project.project, def, name, fingerprint));
        this.#effect("recreated", project.project, name);
        started.push(name);
      } else if (existing.run.state !== "running") {
        existing.run = { ...existing.run, state: "running", exitCode: 0, startedAt: this.#clock.now().toISOString(), health: def.health ?? null };
        this.#effect("started", project.project, name);
        started.push(name);
      }
    }
    if (fault) throw fault.error;
    for (const listener of this.#upListeners) listener(project, started);
  }

  async stop(project: ComposeProject, options?: CallOptions): Promise<void> {
    this.#record("stop", project.project, { profiles: project.allProfiles });
    checkSignal(options);
    for (const [name, container] of this.#containers) {
      if (container.project !== project.project || container.run.state !== "running") continue;
      container.run = { ...container.run, state: "exited", exitCode: container.def.stopExitCode ?? 0, health: null };
      this.#effect("stopped", project.project, name);
    }
  }

  async down(project: ComposeProject, options: { volumes: boolean } & CallOptions): Promise<void> {
    this.#record("down", project.project, { volumes: options.volumes, profiles: project.allProfiles });
    checkSignal(options);
    for (const [name, container] of [...this.#containers]) {
      if (container.project !== project.project) continue;
      this.#containers.delete(name);
      this.#effect("removed", project.project, name);
    }
    if (options.volumes) {
      for (const volume of this.#volumes.get(project.project) ?? []) this.#effect("volume-removed", project.project, volume);
      this.#volumes.delete(project.project);
    }
    for (const listener of this.#downListeners) listener(project.project, options.volumes);
  }

  async snapshot(project: string, options?: CallOptions): Promise<ContainerRun[]> {
    this.#record("snapshot", project, null);
    checkSignal(options);
    return this.containers(project);
  }

  async stats(project: string, options?: CallOptions): Promise<ContainerStats[]> {
    this.#record("stats", project, null);
    checkSignal(options);
    return [...this.#containers.values()]
      .filter((container) => container.project === project && container.run.state === "running")
      .map((container) => ({ name: container.run.name, memoryMiB: container.def.memoryMiB ?? 0, limitMiB: container.def.limitMiB ?? 0 }));
  }

  async exec(container: string, argv: string[], options?: CallOptions): Promise<ExecResult> {
    this.#record("exec", container, argv);
    checkSignal(options);
    const faultIndex = this.#execFaults.findIndex((fault) => fault.container === undefined || fault.container === container);
    if (faultIndex >= 0) return this.#execFaults.splice(faultIndex, 1)[0]!.result;
    const found = this.#find(container);
    if (!found) return { code: 1, stdout: "", stderr: `Error response from daemon: No such container: ${container}` };
    if (found.run.state !== "running") return { code: 1, stdout: "", stderr: `Error response from daemon: container ${found.run.id} is not running` };
    for (const handler of this.#execHandlers) {
      const result = await handler(container, argv);
      if (result) return result;
    }
    return { code: 0, stdout: "", stderr: "" };
  }

  async logs(container: string, options: { since?: string; tail?: number } & CallOptions): Promise<string[]> {
    this.#record("logs", container, { since: options.since, tail: options.tail });
    checkSignal(options);
    if (!this.#containers.has(container) && !this.#logs.has(container)) throw new Error(`No such container: ${container}`);
    const lines = this.#logs.get(container) ?? [];
    return options.tail === undefined ? [...lines] : lines.slice(Math.max(0, lines.length - options.tail));
  }

  async imageDigests(images: string[], options?: CallOptions): Promise<Record<string, string | null>> {
    this.#record("imageDigests", null, images);
    checkSignal(options);
    return Object.fromEntries(images.map((image) => [image, this.#digests.get(image) ?? null]));
  }

  // Every project with containers or volumes whose name starts with the prefix, as `discover` finds
  // each. The fake keeps no networks, so `networks` is empty.
  async listProjects(prefix: string, options?: CallOptions): Promise<DiscoveredProject[]> {
    this.#record("listProjects", prefix, null);
    checkSignal(options);
    const projects = new Set([...[...this.#containers.values()].map((container) => container.project), ...this.#volumes.keys()]);
    return [...projects]
      .filter((project) => project.startsWith(prefix))
      .sort()
      .map((project) => ({ project, ...this.discover(project), networks: [] }))
      .filter((found) => found.containers.length + found.volumes.length > 0);
  }

  // -------------------------------------------------------------------------------------------

  #record(method: keyof RuntimeDriver, target: string | null, args: unknown): void {
    this.calls.push({ method, target, args, at: this.#clock.now().toISOString() });
  }

  #effect(kind: DriverEffect["kind"], project: string, name: string): void {
    const effect: DriverEffect = { kind, project, name, at: this.#clock.now().toISOString() };
    this.effects.push(effect);
    for (const listener of this.#effectListeners) listener(effect);
  }

  // A container by name or by id, as `docker exec` takes either.
  #find(nameOrId: string): FakeContainer | undefined {
    return this.#containers.get(nameOrId) ?? [...this.#containers.values()].find((container) => container.run.id === nameOrId);
  }

  #require(name: string): FakeContainer {
    const found = this.#containers.get(name);
    if (!found) throw new Error(`no container ${name}`);
    return found;
  }

  #configOf(project: ComposeProject): unknown {
    const source = this.#configs.get(project.project);
    return typeof source === "function" ? (source as (project: ComposeProject) => unknown)(project) : source;
  }

  #servicesOf(project: ComposeProject): FakeService[] {
    const defined = this.#services.get(project.project);
    if (defined) return defined;
    const services = configServices(this.#configOf(project));
    if (!services) throw new Error(`no services for project ${project.project}: call defineServices or setMergedConfig`);
    return Object.entries(services).map(([name, value]) => {
      const service = (value ?? {}) as { container_name?: unknown; profiles?: unknown };
      const def: FakeService = { name, config: value };
      if (typeof service.container_name === "string") def.containerName = service.container_name;
      if (Array.isArray(service.profiles)) def.profiles = service.profiles.filter((profile): profile is string => typeof profile === "string");
      return def;
    });
  }

  #volumeNames(project: ComposeProject): string[] {
    const config = this.#configOf(project);
    const volumes = typeof config === "object" && config !== null ? (config as { volumes?: unknown }).volumes : undefined;
    return typeof volumes === "object" && volumes !== null ? Object.keys(volumes).map((name) => `${project.project}_${name}`) : [];
  }

  #containerName(project: string, service: FakeService): string {
    return service.containerName ?? `${project}-${service.name}-1`;
  }

  #fingerprint(project: ComposeProject, service: FakeService): string {
    if (service.config !== undefined) return canonicalJson(service.config);
    return canonicalJson({ service: service.name, files: project.files, envFiles: project.envFiles, env: project.env });
  }

  #newContainer(project: string, def: FakeService, name: string, fingerprint: string): FakeContainer {
    this.#counter += 1;
    return {
      project,
      def,
      fingerprint,
      run: {
        name,
        service: def.name,
        id: fakeHex(`container:${this.#counter}:${name}`, 64),
        state: "running",
        exitCode: 0,
        startedAt: this.#clock.now().toISOString(),
        health: def.health ?? null,
      },
    };
  }
}

function configServices(config: unknown): Record<string, unknown> | undefined {
  if (typeof config !== "object" || config === null) return undefined;
  const services = (config as { services?: unknown }).services;
  return typeof services === "object" && services !== null ? (services as Record<string, unknown>) : undefined;
}

// Compares dotted version numbers: negative when a is older than b.
export function compareVersions(a: string, b: string): number {
  const parts = (version: string): number[] => version.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function abortable(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (error: unknown) => reject(error),
    );
  });
}

// -------------------------------------------------------------------------------------------
// Postgres, as far as `psql` through `exec` goes

// Answers the psql commands the shared layout runs inside the Postgres container (spike,
// e12-shared.ts): list databases, create one, drop one.
export class FakePostgres {
  readonly #initial: readonly string[];
  readonly databases: Set<string>;
  readonly statements: string[] = [];

  constructor(initial: readonly string[] = ["postgres", "template0", "template1"]) {
    this.#initial = initial;
    this.databases = new Set(initial);
  }

  reset(): void {
    this.databases.clear();
    for (const name of this.#initial) this.databases.add(name);
  }

  exec(argv: readonly string[]): ExecResult | undefined {
    if (argv[0] !== "psql") return undefined;
    const sql = sqlOf(argv);
    if (sql === undefined) return { code: 1, stdout: "", stderr: "FakePostgres: no -c command" };
    this.statements.push(sql);
    let match = /^\s*SELECT\s+datname\s+FROM\s+pg_database\b/i.exec(sql);
    if (match) return { code: 0, stdout: [...this.databases].map((name) => `${name}\n`).join(""), stderr: "" };
    match = /^\s*CREATE\s+DATABASE\s+"?([^"\s;]+)"?/i.exec(sql);
    if (match) {
      const name = match[1]!;
      if (this.databases.has(name)) return { code: 1, stdout: "", stderr: `ERROR:  database "${name}" already exists\n` };
      this.databases.add(name);
      return { code: 0, stdout: "CREATE DATABASE\n", stderr: "" };
    }
    match = /^\s*DROP\s+DATABASE\s+(IF\s+EXISTS\s+)?"?([^"\s;]+)"?/i.exec(sql);
    if (match) {
      const name = match[2]!;
      if (!this.databases.has(name) && !match[1]) return { code: 1, stdout: "", stderr: `ERROR:  database "${name}" does not exist\n` };
      this.databases.delete(name);
      return { code: 0, stdout: "DROP DATABASE\n", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `FakePostgres does not understand: ${sql}\n` };
  }
}

function sqlOf(argv: readonly string[]): string | undefined {
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg.startsWith("--command=")) return arg.slice("--command=".length);
    // -c, and combined short flags ending in c such as -tAc.
    if (/^-[A-Za-z]*c$/.test(arg)) return argv[index + 1];
  }
  return undefined;
}
