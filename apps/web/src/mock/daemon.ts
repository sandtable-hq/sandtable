// A mock of the control API that runs in the page: a `fetch` function that answers every core route
// of @sandtable/model (`coreRoutes`) and serves the event stream, so the real client, event
// stream reader, and cache are what the shell runs on.
//
// Used by `npm run dev` when no daemon is configured. Request bodies are checked with the model's
// own schemas, and failures use the model's error body and codes. Approving a plan plays it out step
// by step, faster than a real restart. Reloading the page starts over.

import {
  API_ERROR_STATUS,
  ApprovalSchema,
  ChangeRequestSchema,
  coreRoutes,
  CORE_TOPICS,
  ENV_VERSION,
  envAppsOf,
  EVENTS_PATH,
  hostsLedgerApi,
  publicEnv,
  revisionOf,
  TokenRequestSchema,
  TOKEN_HEADER,
  tokenHeaderValue,
  type ApiErrorBody,
  type ApiErrorCode,
  type Env,
  type LedgerToken,
  type NetworkChange,
  type NetworkSnapshot,
  type Plan,
  type PlanStepState,
} from "@sandtable/model";
import type { FetchLike } from "../data/http.ts";
import { matchPath } from "../router/match.ts";
import { applyEffect, checkChanges, mergeChanges, planChanges, type PlannedChange, type StepEffects } from "./changes.ts";
import { fingerprint, withMemory } from "./fixtures.ts";
// The workflows feature's fixtures, for its screen: the mock has no workflow spec files to read.
import { dvpWorkflow, tokenWorkflows } from "../../../../features/workflows/shared/fixtures.ts";
import { mockLogLines } from "./logs.ts";
import { initialScenario } from "./scenario.ts";

export const MOCK_TOKEN = "mock-session-token";

/** The workflows the mock's apps list: the token registry's, then the DEX's. */
const MOCK_WORKFLOWS = [...tokenWorkflows("registry"), dvpWorkflow("dex")];

/** Parties by alias and seeded users per unit, for the env the mock serves. */
const MOCK_SEED: Readonly<Record<string, { parties: readonly string[]; users: readonly string[] }>> = {
  "bank-a": { parties: ["alice"], users: ["alice-app", "ops-dashboard"] },
  "bank-b": { parties: ["bob"], users: ["bob-app"] },
  issuer: { parties: ["carol"], users: ["issuer-app"] },
  market: { parties: ["dex-operator"], users: ["dex-app"] },
};

/** HTTP status the mock answers each error code with: the daemon's, from the model. */
export const ERROR_STATUS = API_ERROR_STATUS;

export interface MockDaemonOptions {
  token?: string | undefined;
  /** Delay before every answer, so loading states show. */
  latencyMs?: number | undefined;
  /** Time per plan step. The restart step takes three. */
  stepMs?: number | undefined;
  heartbeatMs?: number | undefined;
  now?: (() => Date) | undefined;
}

export interface MockDaemon {
  fetch: FetchLike;
  /** Resolves when no plan is running. */
  whenIdle(): Promise<void>;
  /** Stops timers and closes open streams. */
  close(): void;
}

interface OpenStream {
  controller: ReadableStreamDefaultController<Uint8Array>;
  heartbeat: ReturnType<typeof setInterval>;
}

export function createMockDaemon(options: MockDaemonOptions = {}): MockDaemon {
  const token = options.token ?? MOCK_TOKEN;
  const latencyMs = options.latencyMs ?? 120;
  const stepMs = options.stepMs ?? 1400;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const now = options.now ?? (() => new Date());
  const encoder = new TextEncoder();

  const scenario = initialScenario(now());
  let network: NetworkSnapshot = scenario.network;
  let plans: Plan[] = scenario.plans.map((p) => p.plan);
  // Changes written into the spec that have not run. Every plan is made from all of them.
  let unapplied: NetworkChange[] = scenario.unapplied;
  // Running plans asked to stop. They stop before their next step.
  const cancelRequested = new Set<string>();
  const effects = new Map<string, Record<string, StepEffects>>(scenario.plans.map((p) => [p.plan.id, p.effects]));
  let planCounter = 7;
  let eventId = 0;
  let closed = false;
  let runningPlan: string | null = null;
  let running: Promise<void> = Promise.resolve();
  const streams = new Set<OpenStream>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  // --- event stream -------------------------------------------------------

  function write(stream: OpenStream, text: string): void {
    // Split every write in two, so the reader sees messages cut across chunks.
    const middle = Math.floor(text.length / 2);
    try {
      stream.controller.enqueue(encoder.encode(text.slice(0, middle)));
      stream.controller.enqueue(encoder.encode(text.slice(middle)));
    } catch {
      dropStream(stream);
    }
  }

  function eventText(topic: string, data: unknown): string {
    eventId += 1;
    return `id: ${eventId}\nevent: ${topic}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  function broadcast(topic: string, data: unknown): void {
    const text = eventText(topic, data);
    for (const stream of [...streams]) write(stream, text);
  }

  function dropStream(stream: OpenStream, error?: unknown): void {
    if (!streams.delete(stream)) return;
    clearInterval(stream.heartbeat);
    try {
      if (error === undefined) stream.controller.close();
      else stream.controller.error(error);
    } catch {
      // Already closed.
    }
  }

  function openStream(signal: AbortSignal | null | undefined): Response {
    let stream: OpenStream | null = null;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const s: OpenStream = { controller, heartbeat: setInterval(() => write(s, ": ping\n\n"), heartbeatMs) };
        stream = s;
        streams.add(s);
        write(s, "retry: 3000\n: connected to the mock daemon\n\n");
        // Send the current state, so a client that reconnects is in sync.
        write(s, eventText(CORE_TOPICS.network, network));
        for (const plan of plans) write(s, eventText(CORE_TOPICS.plan, plan));
        signal?.addEventListener("abort", () => dropStream(s, new DOMException("The event stream was aborted.", "AbortError")), { once: true });
      },
      cancel() {
        if (stream) dropStream(stream);
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
    });
  }

  // --- state changes ------------------------------------------------------

  function setNetwork(update: (current: NetworkSnapshot) => NetworkSnapshot): void {
    network = withMemory({ ...update(network), observedAt: now().toISOString() });
    broadcast(CORE_TOPICS.network, network);
  }

  function setPlan(id: string, update: (current: Plan) => Plan): Plan | null {
    let changed: Plan | null = null;
    plans = plans.map((plan) => {
      if (plan.id !== id) return plan;
      changed = update(plan);
      return changed;
    });
    if (changed) broadcast(CORE_TOPICS.plan, changed);
    return changed;
  }

  function setStepState(planId: string, stepId: string, state: PlanStepState): void {
    setPlan(planId, (plan) => ({
      ...plan,
      steps: plan.steps.map((step) => (step.id === stepId ? { ...step, state } : step)),
    }));
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        resolve();
      }, ms);
      timers.add(timer);
    });
  }

  /** Plays a plan out: each step runs its start effects, takes its time, and runs its end effects. */
  async function run(planId: string): Promise<void> {
    const plan = plans.find((p) => p.id === planId);
    if (!plan) return;
    const planEffects = effects.get(planId) ?? {};
    runningPlan = planId;
    try {
      for (const step of plan.steps) {
        if (closed) return;
        if (cancelRequested.has(planId)) return stopCancelled(planId);
        const stepEffects = planEffects[step.id] ?? { start: [], end: [] };
        setStepState(planId, step.id, "running");
        for (const effect of stepEffects.start) setNetwork((n) => applyEffect(n, effect, now()));
        await wait(step.id === plan.restart?.stepId ? stepMs * 3 : stepMs);
        if (closed) return;
        for (const effect of stepEffects.end) setNetwork((n) => applyEffect(n, effect, now()));
        setStepState(planId, step.id, "done");
      }
      setPlan(planId, (p) => ({ ...p, state: "done" }));
      unapplied = [];
      setNetwork((n) => ({ ...n, appliedSpecRevision: plan.specRevision }));
    } finally {
      runningPlan = null;
    }
  }

  /**
   * Ends a running plan that was asked to stop, before its restart. The change stays in the spec, so
   * it is still unapplied. A unit it had started to create is left out again: it exists in the spec only.
   */
  function stopCancelled(planId: string): void {
    cancelRequested.delete(planId);
    const plan = setPlan(planId, (p) => ({
      ...p,
      state: "cancelled",
      steps: p.steps.map((s) => (s.state === "done" ? s : { ...s, state: "cancelled" })),
    }));
    const adds = plan?.adds ?? [];
    setNetwork((n) => ({
      ...n,
      units: n.units.filter((u) => !(adds.includes(u.id) && u.status === "creating")),
      links: n.links.filter((l) => !(adds.includes(l.from) && n.units.some((u) => u.id === l.from && u.status === "creating"))),
    }));
  }

  function startRun(planId: string): void {
    running = running.then(() => run(planId));
  }

  // --- routes -------------------------------------------------------------

  function approve(id: string, body: unknown): Response {
    const plan = plans.find((p) => p.id === id);
    if (!plan) return error("not-found", `No plan ${id}.`);
    if (plan.state !== "awaiting-approval") return error("invalid-request", `Plan ${id} is ${plan.state}. Only a plan that awaits approval can be approved.`);
    const parsed = ApprovalSchema.safeParse(body);
    if (!parsed.success) return error("invalid-request", "An approval names the spec revision and the steps.", parsed.error.issues);
    const approval = parsed.data;
    if (approval.specRevision !== plan.specRevision || approval.specRevision !== network.specRevision) {
      return error("stale-revision", "The spec changed since this plan was made. Review the new plan.");
    }
    if (runningPlan !== null) return error("busy", `Plan ${runningPlan} is running. Approve this one when it is done.`);
    const waiting = plan.steps.filter((s) => s.state === "awaiting-approval").map((s) => s.id);
    const unknown = approval.steps.filter((s) => !waiting.includes(s));
    const missing = waiting.filter((s) => !approval.steps.includes(s));
    if (unknown.length > 0 || missing.length > 0) {
      return error("invalid-request", `Approve exactly the steps that wait for approval: ${waiting.join(", ")}.`, { unknown, missing });
    }
    const started = setPlan(id, (p) => ({
      ...p,
      state: "running",
      steps: p.steps.map((s) => (s.state === "awaiting-approval" ? { ...s, state: "pending" } : s)),
    }));
    startRun(id);
    return json(started);
  }

  function cancel(id: string): Response {
    const plan = plans.find((p) => p.id === id);
    if (!plan) return error("not-found", `No plan ${id}.`);
    if (plan.state === "running") {
      const restart = plan.steps.find((s) => s.id === plan.restart?.stepId);
      if (restart && restart.state !== "pending") {
        return error("invalid-request", `Plan ${id} has started to restart the shared processes. The mock carries it to the end.`);
      }
      // Stops before the next step. The step that runs now finishes.
      cancelRequested.add(id);
      return json(setPlan(id, (p) => ({ ...p, steps: p.steps.map((s) => (s.state === "pending" ? { ...s, state: "cancelled" } : s)) })));
    }
    if (plan.state !== "awaiting-approval") return error("invalid-request", `Plan ${id} is ${plan.state}. Only a plan that waits or runs can be cancelled.`);
    return json(cancelPlan(id));
  }

  function cancelPlan(id: string): Plan | null {
    return setPlan(id, (p) => ({
      ...p,
      state: "cancelled",
      steps: p.steps.map((s) => ({ ...s, state: s.state === "done" ? "done" : "cancelled" })),
    }));
  }

  async function change(body: unknown): Promise<Response> {
    const parsed = ChangeRequestSchema.safeParse(body);
    if (!parsed.success) return error("invalid-request", "A change request names its base revision and at least one change.", parsed.error.issues);
    const request = parsed.data;
    if (request.baseRevision !== network.specRevision) return error("stale-revision", "The spec changed since this view was loaded. Reload and try again.");
    if (runningPlan !== null) return error("busy", `Plan ${runningPlan} is running. Change the network when it is done.`);
    // The new changes are checked after the ones the spec already has, and their problems named by
    // their place in this request.
    const offset = unapplied.length;
    const problems = checkChanges(network, [...unapplied, ...request.changes]).flatMap((problem) => {
      const match = /^changes\.(\d+)(.*)$/.exec(problem.path);
      if (!match) return [problem];
      const index = Number(match[1]) - offset;
      return index < 0 ? [] : [{ ...problem, path: `changes.${index}${match[2] ?? ""}` }];
    });
    if (problems.length > 0) return error("invalid-spec", "The change would make the spec invalid.", problems);

    const specRevision = await revisionOf({ base: network.specRevision, changes: request.changes });
    // A new spec revision cancels approvals that have not started (PLAN.md section 7.4).
    for (const plan of plans) if (plan.state === "awaiting-approval") cancelPlan(plan.id);
    unapplied = mergeChanges(unapplied, request.changes);
    setNetwork((n) => ({ ...n, specRevision }));
    return json(addPlan(planChanges(network, unapplied, nextPlanOptions(specRevision))));
  }

  function nextPlanOptions(specRevision: string) {
    planCounter += 1;
    return { id: `plan-${String(planCounter).padStart(4, "0")}`, specRevision, createdAt: now().toISOString() };
  }

  function addPlan(planned: PlannedChange): Plan {
    plans = [...plans, planned.plan];
    effects.set(planned.plan.id, planned.effects);
    broadcast(CORE_TOPICS.plan, planned.plan);
    if (planned.plan.state === "running") startRun(planned.plan.id);
    return planned.plan;
  }

  /** The mock has no spec file: the plan for the current revision, or a new one for the changes that have not run. */
  function planFromSpec(): Response {
    const current = plans.find((p) => p.specRevision === network.specRevision && (p.state === "awaiting-approval" || p.state === "running"));
    if (current) return json(current);
    if (runningPlan !== null) return error("busy", `Plan ${runningPlan} is running. Ask when it is done.`);
    return json(addPlan(planChanges(network, unapplied, nextPlanOptions(network.specRevision))));
  }

  function env(): Env {
    const units: Env["units"] = network.units.map((u) => ({
      id: u.id,
      kind: u.kind,
      endpoints: u.endpoints,
      parties: Object.fromEntries((MOCK_SEED[u.id]?.parties ?? []).map((alias) => [alias, `${alias}::${fingerprint(`${u.id}/${alias}`)}`])),
      users: [...(MOCK_SEED[u.id]?.users ?? [])],
      adminToken: `mock-admin-token-${u.id}`,
    }));
    return { version: ENV_VERSION, network: network.name, audience: "https://canton.network.global", units, apps: envAppsOf(network.apps, units) };
  }

  // Any user on a unit with a Ledger API gets a made-up token, as POST /api/tokens answers.
  function mintToken(body: unknown): Response {
    const parsed = TokenRequestSchema.safeParse(body);
    if (!parsed.success) return error("invalid-request", "The body is not a token request.", parsed.error.issues);
    const unit = env().units.find((u) => u.id === parsed.data.unit);
    if (!unit) return error("not-found", `Network ${network.name} has no unit ${parsed.data.unit}.`);
    if (!hostsLedgerApi(unit)) return error("invalid-request", `Unit ${unit.id} hosts no participant.`);
    const answer: LedgerToken = {
      unit: unit.id,
      user: parsed.data.user,
      audience: "https://canton.network.global",
      token: `mock-token-${unit.id}-${parsed.data.user}`,
    };
    return json(answer);
  }

  function logs(id: string): Response {
    const unit = network.units.find((u) => u.id === id);
    if (!unit) return error("not-found", `No unit ${id}.`);
    return json(mockLogLines(unit, now()));
  }

  async function fetch(input: string, init?: RequestInit): Promise<Response> {
    const signal = init?.signal ?? null;
    if (latencyMs > 0) await abortableDelay(latencyMs, signal);
    signal?.throwIfAborted();
    const url = new URL(input, "http://mock.invalid");
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    if (headers.get(TOKEN_HEADER) !== tokenHeaderValue(token)) {
      return error("unauthorized", "The session token is missing or not accepted.");
    }
    const path = url.pathname;
    const is = (route: { method: string; path: string }) => method === route.method && matchPath(route.path, path) !== null;
    const param = (route: { path: string }) => matchPath(route.path, path)?.params.id ?? "";

    if (method === "GET" && path === EVENTS_PATH) return openStream(signal);
    if (is(coreRoutes.network)) return json(network);
    if (is(coreRoutes.env)) return json(env());
    if (is(coreRoutes.publicEnv)) return json(publicEnv(env()));
    if (is(coreRoutes.token)) return mintToken(parseBody(init?.body));
    if (is(coreRoutes.changeNetwork)) return change(parseBody(init?.body));
    if (is(coreRoutes.planFromSpec)) return planFromSpec();
    if (is(coreRoutes.plans)) return json(plans);
    if (is(coreRoutes.plan)) {
      const plan = plans.find((p) => p.id === param(coreRoutes.plan));
      return plan ? json(plan) : error("not-found", `No plan ${param(coreRoutes.plan)}.`);
    }
    if (is(coreRoutes.approvePlan)) return approve(param(coreRoutes.approvePlan), parseBody(init?.body));
    if (is(coreRoutes.cancelPlan)) return cancel(param(coreRoutes.cancelPlan));
    if (is(coreRoutes.unitLogs)) return logs(param(coreRoutes.unitLogs));
    // The page holds the session token, so the mock's caller is always the person's session.
    if (is(coreRoutes.access)) return json({ kind: "session" });
    // The one feature route the mock answers: the Workflows screen, which draws from files alone.
    if (method === "GET" && path === "/api/workflows") return json({ workflows: MOCK_WORKFLOWS, problems: [], names: { checked: true, dars: 2 } });
    const workflow = matchPath("/api/workflows/:app/:id", path);
    if (method === "GET" && workflow !== null) {
      const { app, id } = workflow.params;
      const found = MOCK_WORKFLOWS.find((item) => item.app === app && item.id === id);
      return found ? json({ workflow: found, problems: [], names: { checked: true, dars: 2 } }) : error("not-found", `No workflow ${app}/${id}.`);
    }
    return error("not-found", `${method} ${path} is not a route of the mock daemon.`);
  }

  return {
    fetch,
    whenIdle: () => running,
    close() {
      closed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const stream of [...streams]) dropStream(stream);
    },
  };
}

function parseBody(body: RequestInit["body"]): unknown {
  if (typeof body !== "string") return null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

function error(code: ApiErrorCode, message: string, details?: unknown): Response {
  const body: ApiErrorBody = { error: details === undefined ? { code, message } : { code, message, details } };
  return json(body, ERROR_STATUS[code]);
}

function abortableDelay(ms: number, signal: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
