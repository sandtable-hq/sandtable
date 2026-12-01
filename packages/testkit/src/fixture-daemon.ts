// A fixture daemon: the core control API exactly as packages/model/src/api.ts declares it, served by
// `node:http` from in-memory fixture data. The web app develops against it and UI tests use it.
//
// - Every core route in `coreRoutes`, and the event stream at EVENTS_PATH with the `network` and
//   `plan` topics, each message a full snapshot. A client that connects gets the current network and
//   every plan first.
// - The session token in `Authorization: Bearer <token>`, the Host and Origin checks of PLAN.md
//   section 12, and error bodies `{ error: { code, message, details? } }` with API_ERROR_CODES.
// - Changes become plans with the steps of the shared layout (`planForChanges`). A new spec revision
//   cancels plans still waiting for approval. Approving runs the plan step by step and plays its
//   effects on the network snapshot: units created, the shared hosts restarting, units joining,
//   parked, or departing. Cancelling stops it after the running step.
//
// It is not the daemon: it keeps no spec file, runs nothing, and its plans are fixtures.

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  API_ERROR_STATUS as MODEL_API_ERROR_STATUS,
  API_ERROR_CODES,
  ApprovalSchema,
  CORE_TOPICS,
  ChangeRequestSchema,
  EVENTS_PATH,
  PARTY_HINT,
  PORT_BLOCK_SIZE,
  RESERVED_VALIDATOR_IDS,
  TOKEN_HEADER,
  TokenRequestSchema,
  canonicalJson,
  coreRoutes,
  hostsLedgerApi,
  partyHint,
  type ApiErrorBody,
  type ApiErrorCode,
  type Env,
  type HttpMethod,
  type LedgerToken,
  type LogLine,
  type NetworkChange,
  type NetworkSnapshot,
  type Plan,
  type PlanStep,
  type Problem,
  type RunIntent,
  type UnitSnapshot,
} from "@sandtable/model";
import {
  SHARED_HOSTS,
  buildEnv,
  buildUnitSnapshot,
  endpointsFor,
  instanceIdOf,
  memoryEstimateMiB,
  operatorPartyOf,
  participantIdOf,
  planForChanges,
} from "./builders.ts";
import { IdSequence, systemClock, type Clock } from "./clock.ts";
import { defaultFixture } from "./default-fixture.ts";
import { formatSse } from "./sse.ts";

// The HTTP status each error code is sent with: the model's table.
export const API_ERROR_STATUS: Readonly<Record<ApiErrorCode, number>> = MODEL_API_ERROR_STATUS;

export class FixtureApiError extends Error {
  readonly code: ApiErrorCode;
  readonly details: unknown;

  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "FixtureApiError";
    this.code = code;
    this.details = details;
  }
}

export interface FixtureData {
  network: NetworkSnapshot;
  plans?: Plan[];
  // Defaults to one derived from the network.
  env?: Env;
  // Log lines per unit id.
  logs?: Record<string, LogLine[]>;
  // What POST /api/plans/from-spec returns, made for the current revision. Defaults to an empty plan:
  // the network matches the spec.
  fromSpec?: Plan;
}

// A route a test adds, such as a feature's.
export interface FixtureRoute {
  method: HttpMethod;
  path: string;
  handle(request: { params: Record<string, string>; query: Record<string, string>; body: unknown }): unknown;
}

export interface StepFailure {
  planId?: string;
  stepId?: string;
  // Matched against the step title.
  title?: RegExp;
  detail?: string;
}

export interface FixtureDaemonOptions {
  // 0, the default, picks a free port.
  port?: number;
  host?: string;
  token: string;
  fixtures?: FixtureData;
  clock?: Clock;
  // How long each step of an approved plan takes. Defaults to 0.
  stepMs?: number;
  heartbeatMs?: number;
  // Origins allowed besides the daemon's own, such as the web dev server's.
  allowedOrigins?: readonly string[];
  routes?: readonly FixtureRoute[];
  failSteps?: readonly StepFailure[];
}

export interface FixtureDaemon {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  // Every request answered, in order.
  readonly requests: { method: string; path: string; status: number }[];
  network(): NetworkSnapshot;
  plans(): Plan[];
  // Replaces the network snapshot and publishes it.
  setNetwork(next: NetworkSnapshot | ((current: NetworkSnapshot) => NetworkSnapshot)): void;
  // Adds or replaces a plan and publishes it.
  putPlan(plan: Plan): void;
  // Sends an event, such as a feature topic "<feature>/<name>".
  publish(topic: string, data: unknown): void;
  failNextStep(failure: StepFailure): void;
  // Resolves when no plan is running.
  whenIdle(): Promise<void>;
  close(): Promise<void>;
}

interface PlanMeta {
  intents: Record<string, RunIntent>;
  connects: Record<string, string[]>;
}

const MAX_BODY_BYTES = 1_000_000;

export async function startFixtureDaemon(options: FixtureDaemonOptions): Promise<FixtureDaemon> {
  const clock = options.clock ?? systemClock;
  const stepMs = options.stepMs ?? 0;
  const fixtures = options.fixtures ?? defaultFixture(clock);
  let network: NetworkSnapshot = structuredClone(fixtures.network);
  const plans = new Map<string, Plan>((fixtures.plans ?? []).map((plan) => [plan.id, structuredClone(plan)]));
  const meta = new Map<string, PlanMeta>();
  const failures: StepFailure[] = [...(options.failSteps ?? [])];
  const requests: FixtureDaemon["requests"] = [];
  const streams = new Set<ServerResponse>();
  const planIds = new IdSequence("plan");
  let eventId = 0;
  let running: string | null = null;
  let idle: Promise<void> = Promise.resolve();
  let closed = false;

  // --- events ---------------------------------------------------------------------------------

  const send = (stream: ServerResponse, topic: string, data: unknown): void => {
    eventId += 1;
    stream.write(formatSse({ id: eventId, event: topic, data: JSON.stringify(data) }));
  };
  const publish = (topic: string, data: unknown): void => {
    for (const stream of streams) send(stream, topic, data);
  };

  const setNetwork = (next: NetworkSnapshot | ((current: NetworkSnapshot) => NetworkSnapshot)): void => {
    const updated = typeof next === "function" ? next(network) : next;
    const runningValidators = updated.units.filter((unit) => unit.kind === "validator" && unit.hosts.includes("canton")).length;
    network = {
      ...updated,
      observedAt: clock.now().toISOString(),
      memory: updated.memory ? { ...updated.memory, usedMiB: memoryEstimateMiB(runningValidators) } : null,
    };
    publish(CORE_TOPICS.network, network);
  };
  const putPlan = (plan: Plan): void => {
    plans.set(plan.id, plan);
    publish(CORE_TOPICS.plan, plan);
  };
  const updatePlan = (id: string, update: (plan: Plan) => Plan): Plan => {
    const next = update(plans.get(id)!);
    putPlan(next);
    return next;
  };
  const setStep = (planId: string, stepId: string, fields: Partial<PlanStep>): void => {
    updatePlan(planId, (plan) => ({ ...plan, steps: plan.steps.map((step) => (step.id === stepId ? { ...step, ...fields } : step)) }));
  };

  // --- plans ----------------------------------------------------------------------------------

  const nextPlanId = (): string => {
    let id = planIds.next();
    while (plans.has(id)) id = planIds.next();
    return id;
  };

  // A unit id added again after removal is a new instance, with a new participant id.
  const instanceOf = (id: string): number => 1 + network.departed.filter((unit) => unit.id === id).length;
  const runningUnits = (): string[] => network.units.filter((unit) => unit.hosts.includes("canton")).map((unit) => unit.id);
  const svId = (): string => network.units.find((unit) => unit.kind === "sv")?.id ?? "global";

  const nextPortBase = (): number => {
    const used = network.units.flatMap((unit) => (unit.portBase === null ? [] : [unit.portBase]));
    const base = Math.min(...used, 20000);
    let candidate = base;
    while (used.includes(candidate)) candidate += PORT_BLOCK_SIZE;
    return candidate;
  };

  const problemsOf = (changes: readonly NetworkChange[]): Problem[] => {
    const problems: Problem[] = [];
    const ids = new Set(network.units.filter((unit) => unit.inSpec).map((unit) => unit.id));
    const hints = new Map(network.units.filter((unit) => unit.kind === "validator" && unit.inSpec).map((unit) => [partyHint(unit.id), unit.id]));
    const validators = new Set(network.units.filter((unit) => unit.kind === "validator" && unit.inSpec).map((unit) => unit.id));
    changes.forEach((change, index) => {
      const path = (field: string): string => `changes.${index}.${field}`;
      if (change.op === "add-validator") {
        if (ids.has(change.id)) problems.push({ path: path("id"), message: `unit id "${change.id}" is already used` });
        if (RESERVED_VALIDATOR_IDS.includes(change.id))
          problems.push({ path: path("id"), message: `"${change.id}" is a name upstream uses for its own nodes` });
        const hint = partyHint(change.id);
        if (!PARTY_HINT.test(hint)) problems.push({ path: path("id"), message: `"${change.id}" gives the invalid party hint ${hint}` });
        const clash = hints.get(hint);
        if (clash !== undefined && clash !== change.id) problems.push({ path: path("id"), message: `"${change.id}" and "${clash}" give the same party hint` });
        for (const target of change.connects ?? [])
          if (target !== svId()) problems.push({ path: path("connects"), message: `"${target}" is not a synchronizer in this spec` });
        ids.add(change.id);
        hints.set(hint, change.id);
        validators.add(change.id);
      } else if (change.op === "remove-unit" || change.op === "set-intent") {
        if (!ids.has(change.id)) problems.push({ path: path("id"), message: `no unit "${change.id}" in the spec` });
        else if (change.op === "remove-unit" && change.id === svId())
          problems.push({ path: path("id"), message: "the sv unit cannot be removed: a spec has exactly one" });
        if (change.op === "remove-unit") {
          ids.delete(change.id);
          validators.delete(change.id);
        }
      } else {
        const on = change.op === "adopt-party" ? change.party.on : change.op === "adopt-user" ? change.user.on : undefined;
        const targets = on !== undefined ? [on] : change.op === "adopt-dar" ? change.dar.on : [];
        for (const target of targets) if (!validators.has(target)) problems.push({ path: path("on"), message: `"${target}" is not a validator in this spec` });
      }
    });
    return problems;
  };

  const change = (body: unknown): Plan => {
    const parsed = ChangeRequestSchema.safeParse(body);
    if (!parsed.success) throw new FixtureApiError("invalid-request", "the body is not a change request", parsed.error.issues);
    const request = parsed.data;
    if (request.baseRevision !== network.specRevision)
      throw new FixtureApiError("stale-revision", "The spec changed since the request was made. Load the network again.", { current: network.specRevision });
    const problems = problemsOf(request.changes);
    if (problems.length > 0) throw new FixtureApiError("invalid-spec", "The change would make the spec invalid.", problems);

    const revision = createHash("sha256")
      .update(`${network.specRevision}\n${canonicalJson(request.changes)}`)
      .digest("hex");
    for (const plan of plans.values()) {
      if (plan.state !== "awaiting-approval") continue;
      putPlan({ ...plan, state: "cancelled", steps: plan.steps.map((step) => (step.state === "done" ? step : { ...step, state: "cancelled" })) });
    }
    const plan = planForChanges(request.changes, {
      id: nextPlanId(),
      specRevision: revision,
      createdAt: clock.now().toISOString(),
      running: runningUnits(),
      sv: svId(),
      offline: network.units.filter((unit) => unit.intent === "offline").map((unit) => unit.id),
    });
    const planMeta: PlanMeta = { intents: {}, connects: {} };
    for (const item of request.changes) {
      if (item.op === "set-intent") planMeta.intents[item.id] = item.intent;
      if (item.op === "add-validator") planMeta.connects[item.id] = item.connects ?? [svId()];
    }
    meta.set(plan.id, planMeta);

    // The spec on disk now has the change: added units exist in it, removed ones are orphaned.
    setNetwork((current) => {
      let portBase = nextPortBase();
      const added = plan.adds.map((id) => {
        const unit = buildUnitSnapshot({
          id,
          kind: "validator",
          instanceId: null,
          status: "absent",
          hosts: [],
          portBase,
          participantId: null,
          operatorParty: null,
          endpoints: endpointsFor("validator", portBase),
        });
        portBase += PORT_BLOCK_SIZE;
        return unit;
      });
      return {
        ...current,
        specRevision: revision,
        units: [
          ...current.units.map((unit) =>
            plan.removes.includes(unit.id)
              ? { ...unit, inSpec: false, status: "orphaned" as const, statusDetail: "No longer in the spec. Kept until its removal is approved." }
              : unit,
          ),
          ...added,
        ],
        links: [...current.links, ...plan.adds.flatMap((id) => (planMeta.connects[id] ?? []).map((to) => ({ from: id, to, state: "disconnected" as const })))],
      };
    });
    putPlan(plan);
    if (plan.state === "running") startRun(plan.id);
    return plan;
  };

  const approve = (id: string, body: unknown): Plan => {
    const plan = plans.get(id);
    if (!plan) throw new FixtureApiError("not-found", `no plan ${id}`);
    const parsed = ApprovalSchema.safeParse(body);
    if (!parsed.success) throw new FixtureApiError("invalid-request", "the body is not an approval", parsed.error.issues);
    if (plan.state !== "awaiting-approval") throw new FixtureApiError("invalid-request", `plan ${id} is ${plan.state}, not awaiting approval`);
    if (parsed.data.specRevision !== plan.specRevision || plan.specRevision !== network.specRevision)
      throw new FixtureApiError("stale-revision", "The spec changed since this plan was made. Review the new plan.");
    const waiting = new Set(plan.steps.filter((step) => step.state === "awaiting-approval").map((step) => step.id));
    const unknown = parsed.data.steps.filter((step) => !waiting.has(step));
    if (unknown.length > 0) throw new FixtureApiError("invalid-request", `steps not awaiting approval: ${unknown.join(", ")}`, { awaiting: [...waiting] });
    const stillWaiting = [...waiting].some((step) => !parsed.data.steps.includes(step));
    if (!stillWaiting && running !== null && running !== id) throw new FixtureApiError("busy", `plan ${running} is running`);
    const approved = updatePlan(id, (current) => ({
      ...current,
      state: stillWaiting ? "awaiting-approval" : "running",
      steps: current.steps.map((step) => (parsed.data.steps.includes(step.id) ? { ...step, state: "pending" } : step)),
    }));
    if (!stillWaiting) startRun(id);
    return approved;
  };

  const cancel = (id: string): Plan => {
    const plan = plans.get(id);
    if (!plan) throw new FixtureApiError("not-found", `no plan ${id}`);
    if (plan.state !== "awaiting-approval" && plan.state !== "running") throw new FixtureApiError("invalid-request", `plan ${id} is ${plan.state}`);
    // A running step is carried to completion; everything after it is cancelled.
    return updatePlan(id, (current) => ({
      ...current,
      state: "cancelled",
      steps: current.steps.map((step) => (step.state === "pending" || step.state === "awaiting-approval" ? { ...step, state: "cancelled" } : step)),
    }));
  };

  const failureFor = (planId: string, step: PlanStep): StepFailure | undefined => {
    const index = failures.findIndex(
      (failure) =>
        (failure.planId === undefined || failure.planId === planId) &&
        (failure.stepId === undefined || failure.stepId === step.id) &&
        (failure.title === undefined || failure.title.test(step.title)),
    );
    return index >= 0 ? failures.splice(index, 1)[0] : undefined;
  };

  const startRun = (id: string): void => {
    running = id;
    idle = idle
      .then(() => run(id))
      .finally(() => {
        if (running === id) running = null;
      });
  };

  const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  const run = async (id: string): Promise<void> => {
    const plan = plans.get(id)!;
    const planMeta = meta.get(id) ?? { intents: {}, connects: {} };
    const restartStep = plan.restart?.stepId;
    const restartHosts = plan.restart?.hosts ?? [];
    setNetwork((current) => ({
      ...current,
      units: current.units.map((unit) => {
        if (plan.adds.includes(unit.id))
          return { ...unit, status: "creating", instanceId: unit.instanceId ?? instanceIdOf(unit.id, instanceOf(unit.id)), hosts: ["postgres"] };
        if (plan.removes.includes(unit.id)) return { ...unit, status: "removing" };
        const intent = planMeta.intents[unit.id];
        return intent ? { ...unit, intent } : unit;
      }),
    }));

    for (const step of plans.get(id)!.steps) {
      if (closed || plans.get(id)!.state !== "running") return;
      if (step.state !== "pending") continue;
      setStep(id, step.id, { state: "running" });
      if (step.id === restartStep) {
        setNetwork((current) => ({
          ...current,
          hosts: current.hosts.map((host) => (restartHosts.includes(host.name) ? { ...host, status: "creating" } : host)),
          units: current.units.map((unit) => (unit.hosts.some((host) => restartHosts.includes(host)) ? { ...unit, activity: "restarting" } : unit)),
        }));
      }
      await wait(step.id === restartStep ? stepMs * 3 : stepMs);
      if (closed) return;
      const failure = failureFor(id, step);
      if (failure) {
        setStep(id, step.id, { state: "failed", detail: failure.detail ?? "The step failed. The last configuration that became ready was restored." });
        updatePlan(id, (current) => ({
          ...current,
          state: "failed",
          steps: current.steps.map((item) => (item.state === "pending" ? { ...item, state: "cancelled" } : item)),
        }));
        setNetwork((current) => ({
          ...current,
          hosts: current.hosts.map((host) => (restartHosts.includes(host.name) ? { ...host, status: "running" } : host)),
          units: current.units.map((unit) => {
            const restored = { ...unit, activity: null };
            if (plan.adds.includes(unit.id))
              return { ...restored, status: "failed", statusDetail: failure.detail ?? `Adding ${unit.id} failed and was rolled back.`, hosts: ["postgres"] };
            if (plan.removes.includes(unit.id)) return { ...restored, status: "orphaned" };
            return restored;
          }),
        }));
        return;
      }
      setStep(id, step.id, { state: "done" });
      if (step.id === restartStep) applyRestart(plan, planMeta);
    }
    if (plans.get(id)!.state !== "running") return;
    finish(plan, planMeta);
    updatePlan(id, (current) => ({ ...current, state: "done" }));
  };

  // After the shared hosts restart with the new configuration: added and resumed units run in them,
  // parked and removed ones do not.
  const applyRestart = (plan: Plan, planMeta: PlanMeta): void => {
    setNetwork((current) => {
      const units = current.units.map((unit): UnitSnapshot => {
        const base = { ...unit, activity: null };
        if (plan.adds.includes(unit.id)) return { ...base, status: "joining", hosts: [...SHARED_HOSTS] };
        if (plan.removes.includes(unit.id)) return { ...base, hosts: ["postgres"] };
        if (planMeta.intents[unit.id] === "stopped") return { ...base, hosts: [] };
        if (planMeta.intents[unit.id] === "running") return { ...base, hosts: [...SHARED_HOSTS] };
        return base;
      });
      const inHosts = units.filter((unit) => unit.hosts.includes("canton")).map((unit) => unit.id);
      return {
        ...current,
        units,
        hosts: current.hosts.map((host) => {
          if (host.name === "postgres")
            return { ...host, units: units.filter((unit) => unit.hosts.length > 0 || unit.intent === "stopped").map((unit) => unit.id) };
          return { ...host, status: "running", units: SHARED_HOSTS.includes(host.name) ? inHosts : host.units };
        }),
      };
    });
  };

  const finish = (plan: Plan, planMeta: PlanMeta): void => {
    const removedAt = clock.now().toISOString();
    setNetwork((current) => {
      const departed = current.units
        .filter((unit) => plan.removes.includes(unit.id))
        .map((unit) => ({ id: unit.id, instanceId: unit.instanceId ?? instanceIdOf(unit.id), participantId: unit.participantId, removedAt }));
      return {
        ...current,
        appliedSpecRevision: plan.specRevision,
        units: current.units
          .filter((unit) => !plan.removes.includes(unit.id))
          .map((unit): UnitSnapshot => {
            if (plan.adds.includes(unit.id))
              return {
                ...unit,
                status: "running",
                statusDetail: null,
                participantId: participantIdOf(unit.id, instanceOf(unit.id)),
                operatorParty: operatorPartyOf(unit.id, instanceOf(unit.id)),
              };
            const intent = planMeta.intents[unit.id];
            if (intent === "stopped")
              return { ...unit, status: "stopped", statusDetail: "Parked: left out of the running configuration. Its databases are kept.", hosts: [] };
            if (intent === "running") return { ...unit, status: "running", statusDetail: null };
            if (intent === "offline")
              return {
                ...unit,
                status: "stopped",
                statusDetail: "offline: its participant is disconnected from its synchronizers. Its processes run, and its data is kept",
              };
            return unit;
          }),
        links: current.links
          .filter((link) => !plan.removes.includes(link.from))
          .map((link) => {
            if (plan.adds.includes(link.from) || planMeta.intents[link.from] === "running") return { ...link, state: "connected" as const };
            if (planMeta.intents[link.from] === "stopped" || planMeta.intents[link.from] === "offline") return { ...link, state: "disconnected" as const };
            return link;
          }),
        departed: [...current.departed, ...departed],
        hosts: current.hosts.map((host) => ({ ...host, units: host.units.filter((unit) => !plan.removes.includes(unit)) })),
      };
    });
  };

  const fromSpec = (): Plan => {
    const plan: Plan = fixtures.fromSpec
      ? { ...structuredClone(fixtures.fromSpec), id: nextPlanId(), specRevision: network.specRevision, createdAt: clock.now().toISOString() }
      : {
          id: nextPlanId(),
          title: "The network matches the spec",
          specRevision: network.specRevision,
          createdAt: clock.now().toISOString(),
          state: "done",
          steps: [],
          restart: null,
          memory: null,
          adds: [],
          removes: [],
        };
    putPlan(plan);
    if (plan.state === "running") startRun(plan.id);
    return plan;
  };

  const logsOf = (id: string, query: Record<string, string>): LogLine[] => {
    if (!network.units.some((unit) => unit.id === id) && !network.departed.some((unit) => unit.id === id))
      throw new FixtureApiError("not-found", `no unit ${id}`);
    const lines = fixtures.logs?.[id] ?? [];
    const tail = query.tail === undefined ? undefined : Number.parseInt(query.tail, 10);
    return tail === undefined || Number.isNaN(tail) ? lines : lines.slice(Math.max(0, lines.length - tail));
  };

  // A made-up token for a user on a unit the env lists, as `POST /api/tokens` answers.
  const tokenFor = (body: unknown): LedgerToken => {
    const parsed = TokenRequestSchema.safeParse(body);
    if (!parsed.success) throw new FixtureApiError("invalid-request", "the body is not a token request", parsed.error.issues);
    const env = fixtures.env ?? buildEnv(network);
    const unit = env.units.find((candidate) => candidate.id === parsed.data.unit);
    if (!unit) throw new FixtureApiError("not-found", `network ${env.network} has no unit ${parsed.data.unit}`);
    if (!hostsLedgerApi(unit)) throw new FixtureApiError("invalid-request", `unit ${unit.id} hosts no participant`);
    return { unit: unit.id, user: parsed.data.user, audience: env.audience, token: `test-token-${unit.id}-${parsed.data.user}` };
  };

  // --- HTTP -----------------------------------------------------------------------------------

  type Handler = (params: Record<string, string>, query: Record<string, string>, body: unknown) => unknown;
  const routes: { method: string; path: string; handle: Handler }[] = [
    { ...coreRoutes.network, handle: () => network },
    { ...coreRoutes.env, handle: () => fixtures.env ?? buildEnv(network) },
    { ...coreRoutes.token, handle: (_params, _query, body) => tokenFor(body) },
    { ...coreRoutes.changeNetwork, handle: (_params, _query, body) => change(body) },
    { ...coreRoutes.planFromSpec, handle: () => fromSpec() },
    { ...coreRoutes.plans, handle: () => [...plans.values()] },
    {
      ...coreRoutes.plan,
      handle: (params) => {
        const plan = plans.get(params.id ?? "");
        if (!plan) throw new FixtureApiError("not-found", `no plan ${params.id ?? ""}`);
        return plan;
      },
    },
    { ...coreRoutes.approvePlan, handle: (params, _query, body) => approve(params.id ?? "", body) },
    { ...coreRoutes.cancelPlan, handle: (params) => cancel(params.id ?? "") },
    { ...coreRoutes.unitLogs, handle: (params, query) => logsOf(params.id ?? "", query) },
    ...(options.routes ?? []).map((route) => ({
      method: route.method,
      path: route.path,
      handle: (params: Record<string, string>, query: Record<string, string>, body: unknown) => route.handle({ params, query, body }),
    })),
  ];

  let port = 0;
  const server = createServer((request, response) => {
    void handle(request, response);
  });

  const reply = (request: IncomingMessage, response: ServerResponse, status: number, body: unknown): void => {
    requests.push({ method: request.method ?? "GET", path: (request.url ?? "/").split("?")[0]!, status });
    const text = JSON.stringify(body);
    response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(text) });
    response.end(text);
  };
  const fail = (request: IncomingMessage, response: ServerResponse, error: FixtureApiError): void => {
    const body: ApiErrorBody = { error: { code: error.code, message: error.message, ...(error.details !== undefined ? { details: error.details } : {}) } };
    reply(request, response, API_ERROR_STATUS[error.code], body);
  };

  const ownOrigins = (): string[] => [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`];

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      const url = new URL(request.url ?? "/", "http://fixture.invalid");
      const method = (request.method ?? "GET").toUpperCase();
      // The Host check blocks DNS rebinding, the Origin check cross-site requests (PLAN.md section 12).
      const host = request.headers.host ?? "";
      if (!ownOrigins().some((origin) => origin === `http://${host}`)) throw new FixtureApiError("forbidden-origin", `host ${host} is not this daemon`);
      const origin = request.headers.origin;
      if (origin !== undefined && !ownOrigins().includes(origin) && !(options.allowedOrigins ?? []).includes(origin))
        throw new FixtureApiError("forbidden-origin", `origin ${origin} is not allowed`);
      const authorization = request.headers[TOKEN_HEADER.toLowerCase()];
      if (authorization !== `Bearer ${options.token}`) throw new FixtureApiError("unauthorized", "The session token is missing or not accepted.");

      if (method === "GET" && url.pathname === EVENTS_PATH) return openStream(request, response);
      const query = Object.fromEntries(url.searchParams);
      for (const route of routes) {
        if (route.method !== method) continue;
        const params = matchPath(route.path, url.pathname);
        if (!params) continue;
        const body = method === "GET" || method === "DELETE" ? undefined : await readJson(request);
        return reply(request, response, 200, await route.handle(params, query, body));
      }
      throw new FixtureApiError("not-found", `${method} ${url.pathname} is not a route of the fixture daemon`);
    } catch (error) {
      if (error instanceof FixtureApiError) return fail(request, response, error);
      // The model's RouteError, or any error carrying an API error code, as a route handler throws it.
      const coded = error as { code?: unknown; message?: unknown; details?: unknown };
      if (typeof coded.code === "string" && (API_ERROR_CODES as readonly string[]).includes(coded.code) && typeof coded.message === "string")
        return fail(request, response, new FixtureApiError(coded.code as ApiErrorCode, coded.message, coded.details));
      return fail(request, response, new FixtureApiError("internal", error instanceof Error ? error.message : String(error)));
    }
  };

  const openStream = (request: IncomingMessage, response: ServerResponse): void => {
    requests.push({ method: "GET", path: EVENTS_PATH, status: 200 });
    response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
    response.write("retry: 3000\n: connected to the fixture daemon\n\n");
    streams.add(response);
    // The current state first, so a client that reconnects is in sync.
    send(response, CORE_TOPICS.network, network);
    for (const plan of plans.values()) send(response, CORE_TOPICS.plan, plan);
    const heartbeat = setInterval(() => response.write(": ping\n\n"), options.heartbeatMs ?? 15_000);
    heartbeat.unref();
    request.on("close", () => {
      clearInterval(heartbeat);
      streams.delete(response);
    });
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    token: options.token,
    requests,
    network: () => network,
    plans: () => [...plans.values()],
    setNetwork,
    putPlan,
    publish,
    failNextStep: (failure) => {
      failures.push(failure);
    },
    whenIdle: async () => {
      // A run can start another, so wait until the chain settles.
      for (;;) {
        const current = idle;
        await current;
        if (current === idle) return;
      }
    },
    close: async () => {
      closed = true;
      for (const stream of streams) stream.end();
      streams.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await idle.catch(() => undefined);
    },
  };
}

// Matches a route path with `:name` parameters against a request path.
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const patternParts = pattern.split("/");
  const pathParts = path.split("/");
  if (patternParts.length !== pathParts.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < patternParts.length; index++) {
    const expected = patternParts[index]!;
    const actual = pathParts[index]!;
    if (expected.startsWith(":")) {
      if (actual === "") return null;
      try {
        params[expected.slice(1)] = decodeURIComponent(actual);
      } catch {
        return null;
      }
    } else if (expected !== actual) return null;
  }
  return params;
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new FixtureApiError("invalid-request", "the body is too large");
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new FixtureApiError("invalid-request", "the body is not JSON");
  }
}
