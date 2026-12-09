// The network service: the model's NetworkService, which features receive, plus what the core
// control API needs (plans, approvals, cancel, logs). It reads the spec from disk each time, so a
// hand edit is seen, and it never acts on an edit by itself: only a change or a plan request makes a
// plan (PLAN.md section 7.4).

import {
  type AppDef,
  CORE_TOPICS,
  ENV_VERSION,
  envAppsOf,
  canonicalJson,
  darFieldOf,
  darKeyOf,
  hostsLedgerApi,
  type Approval,
  type ChangeRequest,
  type Decision,
  type Endpoint,
  type Env,
  type LedgerToken,
  type Lock,
  type LogLine,
  type NetworkService,
  type NetworkSnapshot,
  type NetworkSpec,
  type NetworkState,
  type Plan,
  type RunIntent,
  type TokenRequest,
} from "@sandtable/model";
import { dirname } from "node:path";
import { readFile } from "node:fs/promises";
import {
  PRIVATE_FILE_MODE,
  checkFiles,
  ensurePrivateDir,
  lockFile,
  readSpec,
  sha256OfText,
  toJsonText,
  writeFileAtomic,
  writeSpec,
  type SpecFile,
} from "@sandtable/store";
import { applyChangesToFiles, isFilesBefore, restoreRemovedInFiles } from "./changes.ts";
import { ADMIN_USER, type NetworkContext } from "./context.ts";
import { OperationEngine, type EngineOptions } from "./engine.ts";
import { STATUS_CALL } from "./driver.ts";
import { ServiceError, messageOf } from "./errors.ts";
import type { EventBus } from "./events.ts";
import { linesFor, parseLogLine } from "./logs.ts";
import { updateLock } from "./lock.ts";
import { ownershipProblems } from "./ownership.ts";
import { makeDestroyPlan, makePlan, makeRecoveryPlan } from "./planner.ts";
import { isFinal, type PlanRecord } from "./plan-record.ts";
import { seedInputs } from "./seed.ts";
import { contributionOf, endpointOf, refOf, runningConfiguration } from "./render.ts";
import { deriveSnapshot } from "./snapshot.ts";

// How often the daemon starts crashed hosts again by itself: at most this many times within the
// window, after which status shows them interrupted until someone acts (PLAN.md section 7.8).
export const RECOVERY_LIMIT = { restarts: 3, windowMs: 30 * 60_000 };

export interface NetworkOptions {
  recovery?: { restarts: number; windowMs: number };
  // Refuse a plan whose inputs differ from the lock, instead of updating it (PLAN.md section 15).
  frozen?: boolean;
  engine?: EngineOptions;
  // How long one node probe may take while deriving status. Default 5 seconds.
  probeTimeoutMs?: number;
  // How soon after a change the network snapshot is published. Default 250 milliseconds.
  publishDelayMs?: number;
  // How often status is derived while a feature follows the network with `subscribe`, so crashes
  // and outside changes reach it. Default 5 seconds.
  followIntervalMs?: number;
}

interface HostsRunning {
  // Every host of the running configuration runs. False before anything became ready.
  all: boolean;
  // Some container of the network's Compose projects runs.
  any: boolean;
}

interface Follower {
  listener: (snapshot: NetworkSnapshot) => void;
  // What it was last given, compared without observedAt.
  last: string | null;
}

interface CurrentSpec {
  spec: NetworkSpec;
  // The apps of a v2 network, each with what its spec declared. None for v1.
  apps: AppDef[];
  raw: unknown;
  // Every file the network was read from, the network spec first.
  files: SpecFile[];
  revision: string;
}

export class NetworkController implements NetworkService {
  readonly #ctx: NetworkContext;
  readonly #bus: EventBus;
  readonly #options: NetworkOptions;
  #engine!: OperationEngine;
  // Changes, approvals, and cancels run one at a time.
  #serial: Promise<unknown> = Promise.resolve();
  #lastPublished: string | null = null;
  #publishTimer: ReturnType<typeof setTimeout> | null = null;
  // Snapshots are derived and delivered one at a time, in order. A publish asked for while one is
  // waiting to start joins that one.
  #publishing: Promise<void> = Promise.resolve();
  #publishQueued: Promise<void> | null = null;
  #followers = new Set<Follower>();
  // The poll interval each watcher asked for. Status is polled at the shortest.
  #watchIntervals: number[] = [];
  #pollEvery: number | null = null;
  #pollTimer: ReturnType<typeof setInterval> | null = null;
  #closed = false;
  // The spec as last read from disk, for lookups that cannot wait for a read.
  #lastSpec: NetworkSpec | null = null;
  // Docker's memory, asked for once when no pre-flight has said it yet.
  #dockerMiB: number | null = null;
  #endpoints = new Map<string, Endpoint[]>();
  // When crashed hosts were started again by supervision, for its limit.
  #recoveries: number[] = [];
  #gaveUp = false;
  // The env last written to env.json and published, as its file text, and why it last could not be,
  // so a lasting problem is logged once.
  #envWritten: string | null = null;
  #envProblem: string | null = null;
  #envTimer: ReturnType<typeof setTimeout> | null = null;
  #envSyncing: Promise<void> = Promise.resolve();

  private constructor(ctx: NetworkContext, bus: EventBus, options: NetworkOptions) {
    this.#ctx = ctx;
    this.#bus = bus;
    this.#options = options;
  }

  static async open(ctx: NetworkContext, bus: EventBus, options: NetworkOptions = {}): Promise<NetworkController> {
    const controller = new NetworkController(ctx, bus, options);
    const read = await readSpec(ctx.project.spec);
    if (read.ok) controller.#lastSpec = read.spec;
    controller.#engine = await OperationEngine.open(
      ctx,
      {
        plan: (plan) => {
          bus.publish(CORE_TOPICS.plan, plan);
          if (isFinal(plan)) void controller.syncEnv();
        },
        changed: () => {
          controller.schedulePublish();
          controller.#scheduleEnvSync();
        },
      },
      { ...options.engine, specRevision: read.ok ? read.revision : null },
    );
    // A network that exists has its env.json from the start.
    await controller.syncEnv();
    return controller;
  }

  get engine(): OperationEngine {
    return this.#engine;
  }

  // ---------------------------------------------------------------------------------------------
  // NetworkService

  async spec(): Promise<NetworkSpec> {
    return (await this.#currentSpec()).spec;
  }

  async state(): Promise<Readonly<NetworkState>> {
    const state = this.#engine.state;
    if (state === null) throw new ServiceError("not-found", "the network has not been created yet");
    return state;
  }

  async snapshot(): Promise<NetworkSnapshot> {
    const current = await this.#currentSpec();
    return deriveSnapshot(this.#ctx, {
      spec: current.spec,
      apps: current.apps,
      specRevision: current.revision,
      state: this.#engine.state,
      activity: this.#engine.activity(),
      dockerMiB: this.#engine.dockerMiB ?? this.#dockerMiB,
      ...(this.#options.probeTimeoutMs !== undefined ? { probeTimeoutMs: this.#options.probeTimeoutMs } : {}),
    });
  }

  // The lock as on disk, read each time: the planner rewrites it. Null when there is none yet.
  async lock(): Promise<Lock | null> {
    try {
      return await lockFile(this.#ctx.project.lock).read();
    } catch (error) {
      throw new ServiceError("internal", `${this.#ctx.project.lock} cannot be read: ${messageOf(error)}`);
    }
  }

  // The connection contract (model env.ts): every unit state knows, in spec order, with its kind, its
  // endpoints, its parties by alias, the users the spec seeds on it, and an admin token.
  async env(): Promise<Env> {
    const { spec, apps: appDefs } = await this.#currentSpec();
    const state = this.#engine.state;
    const units: Env["units"] = [];
    for (const unit of spec.units) {
      const known = state?.units[unit.id];
      const ref = state === null ? null : refOf(state, unit.id);
      if (known === undefined || ref === null) continue;
      let endpoints: Env["units"][number]["endpoints"] = [];
      try {
        endpoints = contributionOf(this.#ctx, spec, ref).ports.map(endpointOf);
      } catch (error) {
        this.#ctx.log(`no endpoints for ${unit.id}: ${messageOf(error)}`);
      }
      units.push({
        id: unit.id,
        kind: unit.kind,
        endpoints,
        parties: { ...known.parties },
        users: spec.seed.users.filter((user) => user.on === unit.id).map((user) => user.id),
        adminToken: this.#ctx.tokens.token(ADMIN_USER),
      });
    }
    // Each app with what the network resolved for it: its created validators and allocated parties.
    return { version: ENV_VERSION, network: spec.name, audience: this.#ctx.tokens.audience, units, apps: envAppsOf(appDefs, units) };
  }

  // A Ledger API token for a user on a unit that hosts a participant. The user need not exist: the
  // node refuses a token for a user it does not know when the token is used.
  async token(request: TokenRequest): Promise<LedgerToken> {
    const env = await this.env();
    const unit = env.units.find((candidate) => candidate.id === request.unit);
    if (unit === undefined) {
      const inSpec = (await this.#currentSpec()).spec.units.some((candidate) => candidate.id === request.unit);
      throw new ServiceError("not-found", inSpec ? `unit ${request.unit} has not been created yet` : `network ${env.network} has no unit ${request.unit}`);
    }
    if (!hostsLedgerApi(unit)) throw new ServiceError("invalid-request", `unit ${unit.id} hosts no participant, so it has no Ledger API to use a token on`);
    return { unit: unit.id, user: request.user, audience: env.audience, token: this.#ctx.tokens.token(request.user) };
  }

  // Writes the env to .sandtable/<network>/env.json, owner-only and atomically, and publishes it on
  // the `env` topic, when it differs from what was written last. Runs at start, after every plan
  // that finishes, soon after every step, and with every status poll, so a hand edit of the spec's
  // seed users is seen too. Before the network exists, nothing is written. Never throws: a problem is
  // logged once.
  syncEnv(): Promise<void> {
    const next = this.#envSyncing.then(() => this.#syncEnvNow());
    this.#envSyncing = next.catch(() => undefined);
    return next;
  }

  #scheduleEnvSync(): void {
    if (this.#closed || this.#envTimer !== null) return;
    this.#envTimer = setTimeout(() => {
      this.#envTimer = null;
      void this.syncEnv();
    }, this.#options.publishDelayMs ?? 250);
  }

  async #syncEnvNow(): Promise<void> {
    if (this.#closed || this.#engine.state === null) return;
    const file = this.#ctx.network.env;
    try {
      const env = await this.env();
      const text = toJsonText(env);
      if (text === this.#envWritten || this.#closed) return;
      await ensurePrivateDir(dirname(file));
      await writeFileAtomic(file, text, PRIVATE_FILE_MODE);
      this.#envWritten = text;
      this.#envProblem = null;
      this.#bus.publish(CORE_TOPICS.env, env);
    } catch (error) {
      const problem = messageOf(error);
      if (problem !== this.#envProblem) this.#ctx.log(`${file} not written: ${problem}`);
      this.#envProblem = problem;
    }
  }

  // Writes the changes into the spec and returns the plan for the new revision. Run intents go into
  // the plan, not the spec. An open plan that has not committed to a disruptive or destructive step
  // is replaced by the new one, which carries its requested intents along.
  change(request: ChangeRequest): Promise<Plan> {
    return this.#serialize(async () => {
      const current = await this.#currentSpec();
      if (request.baseRevision !== current.revision) {
        throw new ServiceError(
          "stale-revision",
          `the spec changed: it is at revision ${current.revision}, the change was made against ${request.baseRevision}`,
        );
      }
      // Stopping the network goes ahead of a plan in progress (PLAN.md section 7.4): that plan is
      // cancelled first, after a start or restart of the hosts it is running finishes, whether or not
      // it has committed to anything, as a first start has not. A removal that has started is still
      // carried to completion.
      const sv = current.spec.units.find((unit) => unit.kind === "sv")?.id;
      const stops = request.changes.some((change) => change.op === "set-intent" && change.id === sv && change.intent === "stopped");
      const open = this.#engine.open();
      if (stops && open !== null && !this.#engine.replaceable({ wait: true })) await this.#engine.cancel(open.plan.id, { wait: true });
      this.#assertReplaceable({ wait: stops });
      await this.#requireHosts(current.spec);
      // Each change goes to the file that declares what it changes (changes.ts applyChangesToFiles).
      const applied = applyChangesToFiles(current, request.changes);
      const checked = await checkFiles(applied.files, dirname(this.#ctx.project.spec));
      if (!checked.ok) throw new ServiceError("invalid-spec", "the change would make the spec invalid", checked.problems);
      await this.#writeFiles(applied.files, applied.changed);
      const removed = request.changes.flatMap((change) => (change.op === "remove-unit" ? [change.id] : []));
      const restore = removed.length > 0 ? { before: { files: current.files.map((file) => ({ name: file.name, raw: file.raw })) }, removed } : undefined;
      return this.#plan(
        { spec: checked.spec, apps: checked.apps, raw: checked.raw, files: checked.files, revision: checked.revision },
        applied.intents,
        restore,
        { waitForOpen: stops },
      );
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Supervision (PLAN.md section 7.8)

  // Containers run with restart "no", so nothing starts by itself, a Docker restart included. When a
  // host crashes while the network should run and no plan is open, Sandtable starts it again
  // itself, as a plan that shows like any other: a container that exited with a code other than 0 or
  // 143 crashed. Hosts stopped from outside, exiting with 0 or 143 as when Docker restarts, are left
  // as they are and show as interrupted. At most `recovery.restarts` such plans within its window.
  // Returns the plan made, or null.
  supervise(): Promise<Plan | null> {
    return this.#serialize(async () => {
      const state = this.#engine.state;
      if (this.#closed || state === null || state.ready === null || this.#engine.open() !== null) return null;
      const sv = Object.entries(state.units).find(([, unit]) => unit.kind === "sv");
      if (sv === undefined || sv[1].intent !== "running") return null;
      // The spec the network runs, not pending edits: those wait for a plan of their own.
      const applied = this.#engine.appliedRecord();
      let spec: NetworkSpec;
      let revision: string;
      if (applied !== null) {
        spec = applied.spec;
        revision = applied.plan.specRevision;
      } else {
        const current = await readSpec(this.#ctx.project.spec);
        if (!current.ok) return null;
        spec = current.spec;
        revision = current.revision;
      }
      const running = runningConfiguration(this.#ctx, spec, state);
      if (running === null) return null;
      let crashed: { service: string; exitCode: number }[];
      try {
        const containers = (await Promise.all(running.layout.projects.map((project) => this.#ctx.driver.snapshot(project.project, STATUS_CALL)))).flat();
        crashed = containers.filter((container) => container.state !== "running" && container.exitCode !== 0 && container.exitCode !== 143);
      } catch {
        return null;
      }
      if (crashed.length === 0) return null;
      const limit = this.#options.recovery ?? RECOVERY_LIMIT;
      const now = this.#ctx.now().getTime();
      this.#recoveries = this.#recoveries.filter((at) => now - at < limit.windowMs);
      const what = crashed.map((container) => `${container.service} exited with code ${container.exitCode}`).join(", ");
      if (this.#recoveries.length >= limit.restarts) {
        if (!this.#gaveUp)
          this.#ctx.log(
            `not starting the hosts again: ${what}, and they were started again ${limit.restarts} times within ${Math.round(limit.windowMs / 60_000)} minutes`,
          );
        this.#gaveUp = true;
        return null;
      }
      this.#recoveries.push(now);
      this.#gaveUp = false;
      const record = makeRecoveryPlan(this.#ctx, { spec, specRevision: revision, state, title: `Start the shared processes again after a crash: ${what}` });
      this.#ctx.log(record.plan.title);
      return this.#engine.submit(record);
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Lookups for node access

  // The endpoints a unit publishes: its kind's port bindings for its port block, on 127.0.0.1.
  // Node access asks on every request, so it is answered from memory. Throws for a unit state does
  // not know, which node access reports as unreachable.
  endpointsOf(unit: string): Endpoint[] {
    const state = this.#engine.state;
    const spec = this.#engine.open()?.spec ?? this.#lastSpec;
    const ref = state === null ? null : refOf(state, unit);
    if (spec === null || ref === null) throw new Error(`the network has no unit ${unit} yet`);
    const key = `${ref.id}|${ref.kind}|${ref.block}|${spec.runtime.portBase}`;
    const known = this.#endpoints.get(key);
    if (known !== undefined) return known;
    const endpoints = contributionOf(this.#ctx, spec, { ...ref, secret: null }).ports.map(endpointOf);
    this.#endpoints.set(key, endpoints);
    return endpoints;
  }

  // The sv unit's id, from the spec as last read. Empty before a valid spec was read.
  svUnit(): string {
    const spec = this.#engine.open()?.spec ?? this.#lastSpec;
    return spec?.units.find((unit) => unit.kind === "sv")?.id ?? "";
  }

  // ---------------------------------------------------------------------------------------------
  // Plans

  // A plan from the spec as it is on disk, after a hand edit.
  planFromSpec(): Promise<Plan> {
    return this.#serialize(async () => {
      const current = await this.#currentSpec();
      this.#assertReplaceable();
      return this.#plan(current, {});
    });
  }

  // A plan that deletes the network (planner.ts makeDestroyPlan). Like a stop, it goes ahead of an
  // open plan, waiting for one that is starting the shared processes. A network that was never
  // created, or was destroyed already, has nothing of its own to delete.
  destroy(): Promise<Plan> {
    return this.#serialize(async () => {
      if (this.#engine.state === null)
        throw new ServiceError(
          "not-found",
          "this network has not been created, or was destroyed already, so Sandtable records nothing of it to delete. sandtable list shows the networks on this machine",
        );
      const current = await this.#currentSpec();
      this.#assertReplaceable({ wait: true });
      await this.#engine.replaceOpen({ wait: true });
      return this.#engine.submit(makeDestroyPlan(this.#ctx, { spec: current.spec, specRevision: current.revision }));
    });
  }

  plans(): Plan[] {
    return this.#engine.plans();
  }

  plan(id: string): Plan {
    const plan = this.#engine.plan(id);
    if (plan === null) throw new ServiceError("not-found", `no plan ${id}`);
    return plan;
  }

  approve(id: string, approval: Approval): Promise<Plan> {
    return this.#serialize(async () => {
      const plan = this.plan(id);
      // A new spec revision cancels approvals that have not started (PLAN.md section 7.4).
      await this.#requireRevision(id, plan.specRevision);
      return this.#engine.approve(id, approval);
    });
  }

  decide(id: string, step: string, decision: Decision): Promise<Plan> {
    return this.#serialize(async () => {
      const plan = this.plan(id);
      await this.#requireRevision(id, plan.specRevision);
      return this.#engine.decide(id, step, decision);
    });
  }

  // A cancelled removal puts its units back into the spec, with their seed entries, when the spec
  // is still the one the plan was made for. Nothing of theirs was deleted: a removal that has
  // started cannot be cancelled.
  // An approval or decision applies to the spec revision its plan was made for. A spec that changed,
  // or that does not parse, so its revision is unknown, refuses it.
  async #requireRevision(id: string, revision: string): Promise<void> {
    const current = await readSpec(this.#ctx.project.spec);
    if (!current.ok)
      throw new ServiceError("invalid-spec", `${this.#ctx.project.spec} does not parse, so plan ${id} cannot be approved until it does`, current.problems);
    if (current.revision !== revision) throw new ServiceError("stale-revision", `the spec changed since plan ${id} was made. Make a new plan`);
  }

  cancel(id: string): Promise<Plan> {
    return this.#serialize(async () => {
      const plan = await this.#engine.cancel(id);
      const restore = this.#engine.record(id)?.restoreOnCancel;
      if (plan.state !== "cancelled" || restore === undefined) return plan;
      const current = await readSpec(this.#ctx.project.spec);
      if (!current.ok || current.revision !== plan.specRevision) {
        this.#ctx.log(`plan ${id} was cancelled, and ${restore.removed.join(", ")} stay out of the spec: it changed since the plan was made`);
        return plan;
      }
      // A plan made before PLAN.md v6 kept a v1 spec, which is no longer read: nothing to put back.
      if (!isFilesBefore(restore.before)) {
        this.#ctx.log(`plan ${id} was cancelled, and ${restore.removed.join(", ")} stay out of the spec: the plan was made for a sandtable/v1 spec`);
        return plan;
      }
      const back = restoreRemovedInFiles(current.files, restore.before, restore.removed);
      const checked = await checkFiles(back.files, dirname(this.#ctx.project.spec));
      if (!checked.ok) {
        this.#ctx.log(
          `plan ${id} was cancelled, but ${restore.removed.join(", ")} cannot be put back: ${checked.problems.map((problem) => problem.message).join("; ")}`,
        );
        return plan;
      }
      await this.#writeFiles(back.files, back.changed);
      this.#ctx.log(`plan ${id} was cancelled: ${restore.removed.join(", ")} are back in the spec`);
      return plan;
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Logs

  async unitLogs(id: string, options: { tail?: number } = {}): Promise<LogLine[]> {
    const { spec } = await this.#currentSpec();
    const state = this.#engine.state;
    const kind = spec.units.find((unit) => unit.id === id)?.kind ?? state?.units[id]?.kind;
    if (kind === undefined) throw new ServiceError("not-found", `no unit ${id}`);
    const hosts = this.#ctx.layout.hostsOf(kind);
    const running = runningConfiguration(this.#ctx, spec, state);
    if (running === null) return [];
    const ids = [...new Set([...spec.units.map((unit) => unit.id), ...Object.keys(state?.units ?? {})])].filter(
      (unit) => (spec.units.find((item) => item.id === unit)?.kind ?? state?.units[unit]?.kind) !== "sv",
    );
    const now = this.#ctx.now().toISOString();
    const lines: LogLine[] = [];
    try {
      for (const project of running.layout.projects) {
        for (const container of await this.#ctx.driver.snapshot(project.project, STATUS_CALL)) {
          if (!hosts.includes(container.service)) continue;
          const text = await this.#ctx.driver.logs(container.name, { tail: options.tail ?? 500, ...STATUS_CALL });
          lines.push(...text.map((line) => parseLogLine(line, container.service, ids, now)));
        }
      }
    } catch (error) {
      throw new ServiceError("node-unreachable", `Docker cannot be asked for logs: ${messageOf(error)}`, { source: "docker" });
    }
    return linesFor(lines, id, kind === "sv").sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }

  // ---------------------------------------------------------------------------------------------
  // Publishing

  // Publishes the network snapshot soon, if it changed. Called after every step.
  schedulePublish(): void {
    if (this.#closed || this.#publishTimer !== null) return;
    this.#publishTimer = setTimeout(() => {
      this.#publishTimer = null;
      void this.publishSnapshot();
    }, this.#options.publishDelayMs ?? 250);
  }

  // Derives the snapshot and publishes it on the `network` topic and to every follower that has not
  // had it yet. Runs one at a time, so snapshots arrive in the order they were derived.
  publishSnapshot(): Promise<void> {
    if (this.#publishQueued !== null) return this.#publishQueued;
    const queued = this.#publishing.then(() => {
      this.#publishQueued = null;
      return this.#publishNow();
    });
    this.#publishQueued = queued;
    this.#publishing = queued.catch(() => undefined);
    return queued;
  }

  async #publishNow(): Promise<void> {
    if (this.#closed || (this.#bus.subscribers === 0 && this.#followers.size === 0)) return;
    let snapshot: NetworkSnapshot;
    try {
      snapshot = await this.snapshot();
    } catch (error) {
      this.#ctx.log(`status not published: ${messageOf(error)}`);
      return;
    }
    if (this.#closed) return;
    void this.syncEnv();
    const comparable = canonicalJson({ ...snapshot, observedAt: null });
    if (comparable !== this.#lastPublished) {
      this.#lastPublished = comparable;
      this.#bus.publish(CORE_TOPICS.network, snapshot);
    }
    for (const follower of [...this.#followers]) {
      if (follower.last === comparable || !this.#followers.has(follower)) continue;
      follower.last = comparable;
      try {
        follower.listener(snapshot);
      } catch (error) {
        this.#ctx.log(`a network subscriber failed: ${messageOf(error)}`);
      }
    }
  }

  // NetworkService.subscribe: the current snapshot soon, then every one that differs. Status is
  // polled while anyone follows.
  subscribe(listener: (snapshot: NetworkSnapshot) => void): () => void {
    if (this.#closed) return () => undefined;
    const follower: Follower = { listener, last: null };
    this.#followers.add(follower);
    const unwatch = this.watch(this.#options.followIntervalMs ?? 5_000);
    this.schedulePublish();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.#followers.delete(follower);
      unwatch();
    };
  }

  // Polls status while someone watches, so crashes and outside changes are seen, at the shortest
  // interval any watcher asked for. Returns the stop.
  watch(intervalMs: number): () => void {
    this.#watchIntervals.push(intervalMs);
    this.#resetPoll();
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      this.#watchIntervals.splice(this.#watchIntervals.indexOf(intervalMs), 1);
      this.#resetPoll();
      if (this.#watchIntervals.length === 0) this.#lastPublished = null;
    };
  }

  #resetPoll(): void {
    const every = this.#closed || this.#watchIntervals.length === 0 ? null : Math.min(...this.#watchIntervals);
    if (every === this.#pollEvery) return;
    if (this.#pollTimer !== null) clearInterval(this.#pollTimer);
    this.#pollTimer = every === null ? null : setInterval(() => void this.publishSnapshot(), every);
    this.#pollEvery = every;
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#followers.clear();
    if (this.#publishTimer !== null) clearTimeout(this.#publishTimer);
    if (this.#envTimer !== null) clearTimeout(this.#envTimer);
    if (this.#pollTimer !== null) clearInterval(this.#pollTimer);
    this.#pollTimer = null;
    this.#pollEvery = null;
    await this.#serial.catch(() => undefined);
    await this.#publishing;
    await this.#envSyncing;
    await this.#engine.close();
  }

  // ---------------------------------------------------------------------------------------------

  async #currentSpec(): Promise<CurrentSpec> {
    const read = await readSpec(this.#ctx.project.spec);
    if (!read.ok) throw new ServiceError("invalid-spec", `${this.#ctx.project.spec} is not a valid spec`, read.problems);
    this.#lastSpec = read.spec;
    return { spec: read.spec, apps: read.apps, raw: read.raw, files: read.files, revision: read.revision };
  }

  // Writes the files a change changed. An app spec named by URL is never among them: the change was
  // refused (changes.ts).
  async #writeFiles(files: readonly SpecFile[], changed: readonly string[]): Promise<void> {
    for (const name of changed) {
      const file = files.find((item) => item.name === name);
      if (file === undefined || !file.writable) throw new ServiceError("internal", `${name} cannot be written`);
      await writeSpec(file.path, file.raw);
    }
  }

  #assertReplaceable(options: { wait?: boolean } = {}): void {
    // Checked before the spec is written, so a refused change leaves the file alone.
    const open = this.#engine.open();
    if (open !== null && !this.#engine.replaceable(options)) {
      const what = this.#engine.replaceable({ wait: true }) ? "is starting the shared processes" : "is in progress";
      throw new ServiceError("busy", `plan ${open.plan.id} ${what}. Wait for it to finish, or cancel it`);
    }
  }

  // `waitForOpen`: an open plan that is starting or restarting the hosts is replaced once that
  // finishes, instead of the change being refused as busy. A stop of the network waits so.
  async #plan(
    current: CurrentSpec,
    intents: Record<string, RunIntent>,
    restore?: PlanRecord["restoreOnCancel"],
    options: { waitForOpen?: boolean } = {},
  ): Promise<Plan> {
    // The seed's files are read before anything changes, so a missing DAR refuses the plan.
    const seed = await seedInputs(current.spec, dirname(this.#ctx.project.spec));
    if (seed.problems.length > 0) throw new ServiceError("invalid-spec", "the seed cannot be applied", seed.problems);
    const appSpecs = await this.#appSpecSums(current);
    if (this.#options.frozen === true) {
      await this.#checkFrozen(current.spec, seed.dars);
      await this.#checkFrozenApps(appSpecs);
    }
    // Asked before anything changes, so a refusal cancels no plan.
    await this.#requireHosts(current.spec);
    await this.#requireOwnProject(current.spec);
    const replaced = await this.#engine.replaceOpen({ wait: options.waitForOpen === true });
    if (this.#options.frozen !== true) {
      await this.#lockDars(seed.dars);
      await this.#lockAppSpecs(appSpecs);
    }
    const requested = { ...(replaced?.requestedIntents ?? {}), ...intents };
    // Intents for units the spec no longer has are dropped with them.
    for (const id of Object.keys(requested)) if (!current.spec.units.some((unit) => unit.id === id)) delete requested[id];
    const state = this.#engine.state;
    let lock = null;
    try {
      lock = await lockFile(this.#ctx.project.lock).read();
    } catch (error) {
      this.#ctx.log(`the lock cannot be read, so port blocks are assigned without it: ${messageOf(error)}`);
    }
    const hosts = await this.#requireHosts(current.spec);
    const record = makePlan(this.#ctx, {
      spec: current.spec,
      specRevision: current.revision,
      state,
      lock,
      intents: requested,
      hostsRunning: hosts.all,
      anyRunning: hosts.any,
      dockerMiB: await this.#dockerMemory(),
      seed: seed.wanted,
    });
    if (restore !== undefined) record.restoreOnCancel = restore;
    return this.#engine.submit(record);
  }

  // Each app spec's source and the sha256 of its file as read now (PLAN.md section 10.2). None for v1.
  async #appSpecSums(current: CurrentSpec): Promise<Record<string, { source: string; sha256: string }>> {
    const sums: Record<string, { source: string; sha256: string }> = {};
    for (const app of current.apps) {
      const source = app.source.kind === "url" ? app.source.url : app.source.path;
      const file = current.files.find((item) => item.name === source);
      if (file === undefined) continue;
      try {
        sums[app.id] = { source, sha256: sha256OfText(await readFile(file.path, "utf8")) };
      } catch (error) {
        throw new ServiceError("invalid-spec", `${source} cannot be read: ${messageOf(error)}`);
      }
    }
    return sums;
  }

  // The lock follows the app specs: each one's source and sha256, and only those the network spec
  // lists. What changed is logged.
  async #lockAppSpecs(sums: Record<string, { source: string; sha256: string }>): Promise<void> {
    const entries = Object.entries(sums);
    const before = await updateLock(this.#ctx, (lock) => {
      const { appSpecs: _old, ...rest } = lock;
      return entries.length === 0 ? rest : { ...rest, appSpecs: sums };
    });
    for (const [id, entry] of entries) {
      const old = before?.appSpecs?.[id];
      if (old === undefined) this.#ctx.log(`the lock now pins app ${id}'s spec, ${entry.source}, at ${entry.sha256}`);
      else if (old.sha256 !== entry.sha256 || old.source !== entry.source)
        this.#ctx.log(`app ${id}'s spec changed: the lock now pins ${entry.source} at ${entry.sha256}, it pinned ${old.source} at ${old.sha256}`);
    }
  }

  // With --frozen, an app spec whose file differs from the lock, or that the lock does not name,
  // refuses the plan.
  async #checkFrozenApps(sums: Record<string, { source: string; sha256: string }>): Promise<void> {
    const entries = Object.entries(sums);
    if (entries.length === 0) return;
    let lock;
    try {
      lock = await lockFile(this.#ctx.project.lock).read();
    } catch (error) {
      throw new ServiceError("invalid-spec", `with --frozen the lock must be readable: ${messageOf(error)}`);
    }
    const problems: { file: string; path: string; message: string }[] = [];
    for (const [id, entry] of entries) {
      const locked = lock?.appSpecs?.[id];
      if (locked === undefined) problems.push({ file: entry.source, path: "", message: `app ${id} is not in the lock` });
      else if (locked.sha256 !== entry.sha256 || locked.source !== entry.source)
        problems.push({
          file: entry.source,
          path: "",
          message: `app ${id}'s spec has sha256 ${entry.sha256}, and the lock pins ${locked.source} at ${locked.sha256}`,
        });
    }
    if (problems.length > 0) throw new ServiceError("invalid-spec", "with --frozen, every app spec must match the lock", problems);
  }

  // In development the lock follows the DARs: each one's checksum and main package, and only those
  // the spec names. What changed is logged.
  async #lockDars(dars: Record<string, { sha256: string; mainPackageId: string }>): Promise<void> {
    const before = await updateLock(this.#ctx, (lock) => ({ ...lock, dars }));
    for (const [path, entry] of Object.entries(dars)) {
      const old = before?.dars[path];
      if (old === undefined) this.#ctx.log(`the lock now pins ${path} at ${entry.sha256}`);
      else if (old.sha256 !== entry.sha256) this.#ctx.log(`${path} changed: the lock now pins ${entry.sha256}, it pinned ${old.sha256}`);
    }
  }

  // With --frozen, a DAR whose bytes differ from the lock, or that the lock does not name, refuses
  // the plan (PLAN.md section 15).
  async #checkFrozen(spec: NetworkSpec, dars: Record<string, { sha256: string; mainPackageId: string }>): Promise<void> {
    let lock;
    try {
      lock = await lockFile(this.#ctx.project.lock).read();
    } catch (error) {
      throw new ServiceError("invalid-spec", `with --frozen the lock must be readable: ${messageOf(error)}`);
    }
    const problems: { path: string; message: string }[] = [];
    spec.seed.dars.forEach((dar, index) => {
      const key = darKeyOf(dar);
      const at = `seed.dars.${index}.${darFieldOf(dar)}`;
      const locked = lock?.dars[key];
      const now = dars[key];
      if (locked === undefined) problems.push({ path: at, message: `${key} is not in the lock` });
      else if (now !== undefined && now.sha256 !== locked.sha256)
        problems.push({ path: at, message: `${key} has sha256 ${now.sha256}, and the lock pins ${locked.sha256}` });
    });
    if (problems.length > 0) throw new ServiceError("invalid-spec", "with --frozen, every DAR must match the lock", problems);
  }

  // Docker's memory, for a plan's estimate: from the last pre-flight, or asked for now. Null when
  // Docker cannot be asked.
  async #dockerMemory(): Promise<number | null> {
    const known = this.#engine.dockerMiB ?? this.#dockerMiB;
    if (known !== null) return known;
    try {
      const result = await this.#ctx.driver.preflight({ neededMiB: 0, ports: [], minCompose: this.#ctx.stack.manifest.minCompose }, STATUS_CALL);
      if (result.dockerMiB > 0) this.#dockerMiB = result.dockerMiB;
    } catch (error) {
      this.#ctx.log(`Docker's memory is not known: ${messageOf(error)}`);
    }
    return this.#dockerMiB;
  }

  // A plan never takes over a Compose project another network created (ownership.ts).
  async #requireOwnProject(spec: NetworkSpec): Promise<void> {
    const state = this.#engine.state;
    const projects = runningConfiguration(this.#ctx, spec, state)?.layout.projects.map((project) => project.project) ?? [];
    const problems = await ownershipProblems(this.#ctx, state, projects);
    if (problems.length > 0) throw new ServiceError("invalid-spec", "the network's Compose project belongs to another network", problems);
  }

  // What a change costs depends on whether the hosts run. When Docker cannot say, no plan is made:
  // taking the hosts for stopped would start or restart them without asking, or leave them running
  // when the network stops.
  async #requireHosts(spec: NetworkSpec): Promise<HostsRunning> {
    const hostsRunning = await this.#hostsRunning(spec, this.#engine.state);
    if (hostsRunning === null) {
      throw new ServiceError("node-unreachable", "Docker cannot be asked whether the network's hosts run, so no plan is made. Start Docker and ask again", {
        source: "docker",
      });
    }
    return hostsRunning;
  }

  // Whether every host of the running configuration runs, and whether any container of the
  // network's Compose projects runs at all. Before anything became ready no host counts as running
  // for a change, yet the hosts a first start began may run, and a stop has to stop them. Null when
  // Docker cannot be asked.
  async #hostsRunning(spec: NetworkSpec, state: NetworkState | null): Promise<HostsRunning | null> {
    if (state === null) return { all: false, any: false };
    const running = runningConfiguration(this.#ctx, spec, state);
    if (running === null) return state.ready === null ? { all: false, any: false } : null;
    let containers;
    try {
      containers = (await Promise.all(running.layout.projects.map((project) => this.#ctx.driver.snapshot(project.project, STATUS_CALL)))).flat();
    } catch {
      return null;
    }
    const any = containers.some((container) => container.state === "running");
    if (state.ready === null) return { all: false, any };
    const hosts = new Set(state.ready.units.flatMap((id) => this.#ctx.layout.hostsOf(state.units[id]?.kind ?? "validator")));
    if (hosts.size === 0) return { all: any, any };
    return { all: [...hosts].every((host) => containers.some((container) => container.service === host && container.state === "running")), any };
  }

  #serialize<T>(work: () => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(new ServiceError("internal", "the daemon is stopping"));
    const next = this.#serial.then(work, work);
    this.#serial = next.catch(() => undefined);
    return next;
  }
}
