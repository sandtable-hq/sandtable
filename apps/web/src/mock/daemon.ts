// A mock of the control API that runs in the page: a `fetch` function that
// answers the core routes and serves an event stream, so the real client,
// event stream reader, and cache are what the shell runs on.
//
// Used by `npm run dev` when no daemon is configured. Approving the pending
// plan plays it out step by step, faster than a real restart. Reloading the
// page starts over.

import { matchPath } from "../router/match.ts";
import type { FetchLike } from "../data/http.ts";
import type { Approval, NetworkSnapshot, Plan, PlanStepState, UnitSnapshot } from "../provisional-contracts.ts";
import { initialNetwork, initialPlan, participantEndpoints } from "./fixtures.ts";

export const MOCK_TOKEN = "mock-session-token";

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

  let network: NetworkSnapshot = initialNetwork(now());
  let plans: Plan[] = [initialPlan(now())];
  let eventId = 0;
  let closed = false;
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
        write(s, eventText("network", network));
        for (const plan of plans) write(s, eventText("plan", plan));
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
    network = { ...update(network), observedAt: now().toISOString() };
    broadcast("network", network);
  }

  function setPlan(id: string, update: (current: Plan) => Plan): Plan | null {
    let changed: Plan | null = null;
    plans = plans.map((plan) => {
      if (plan.id !== id) return plan;
      changed = update(plan);
      return changed;
    });
    if (changed) broadcast("plan", changed);
    return changed;
  }

  function setStepState(planId: string, stepId: string, state: PlanStepState): void {
    setPlan(planId, (plan) => ({
      ...plan,
      steps: plan.steps.map((step) => (step.id === stepId ? { ...step, state } : step)),
    }));
  }

  function setUnit(id: string, update: (unit: UnitSnapshot) => UnitSnapshot): void {
    setNetwork((n) => ({ ...n, units: n.units.map((u) => (u.id === id ? update(u) : u)) }));
  }

  function setHosts(names: readonly string[], status: UnitSnapshot["status"], addUnit?: string): void {
    setNetwork((n) => ({
      ...n,
      hosts: n.hosts.map((h) =>
        names.includes(h.name) ? { ...h, status, units: addUnit && !h.units.includes(addUnit) ? [...h.units, addUnit] : h.units } : h,
      ),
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

  /** Plays out the add-validator plan. The effects follow PLAN.md section 6.2, "Applying a change". */
  async function run(planId: string): Promise<void> {
    const plan = plans.find((p) => p.id === planId);
    if (!plan) return;
    const added = plan.adds[0] ?? null;
    const restart = plan.restart;
    for (const step of plan.steps) {
      if (closed) return;
      setStepState(planId, step.id, "running");
      if (added && step.id === "s3") {
        setNetwork((n) => ({
          ...n,
          units: [...n.units, newValidator(added, 20500)],
          links: [...n.links, { from: added, to: "global", state: "disconnected" }],
          hosts: n.hosts.map((h) => (h.name === "postgres" ? { ...h, units: [...h.units, added] } : h)),
        }));
      }
      if (restart && step.id === restart.stepId) {
        setHosts(restart.hosts, "creating");
        if (added) setUnit(added, (u) => ({ ...u, status: "joining", hosts: ["canton", "splice", "postgres"] }));
      }
      await wait(restart && step.id === restart.stepId ? stepMs * 3 : stepMs);
      if (closed) return;
      if (restart && step.id === restart.stepId) setHosts(restart.hosts, "running", added ?? undefined);
      if (added && step.id === plan.steps[plan.steps.length - 1]?.id) {
        setUnit(added, (u) => ({ ...u, status: "running", statusDetail: null }));
        setNetwork((n) => ({
          ...n,
          links: n.links.map((l) => (l.from === added ? { ...l, state: "connected" } : l)),
        }));
      }
      setStepState(planId, step.id, "done");
    }
    setPlan(planId, (p) => ({ ...p, state: "done" }));
  }

  function newValidator(id: string, portBase: number): UnitSnapshot {
    return {
      id,
      instanceId: `ui-${id}-${portBase.toString(16)}`,
      kind: "validator",
      status: "creating",
      statusDetail: null,
      intent: "running",
      inSpec: true,
      hosts: ["postgres"],
      portBase,
      endpoints: participantEndpoints(portBase),
    };
  }

  // --- routes -------------------------------------------------------------

  function approve(id: string, body: unknown): Response {
    const plan = plans.find((p) => p.id === id);
    if (!plan) return error(404, "no-plan", `No plan ${id}.`);
    if (plan.state !== "awaiting-approval") return error(409, "not-awaiting-approval", `Plan ${id} is ${plan.state}.`);
    if (!isApproval(body)) return error(400, "bad-approval", "An approval names the spec revision and the steps.");
    if (body.specRevision !== plan.specRevision) {
      return error(409, "stale-revision", "The spec changed since this plan was made. Review the new plan.");
    }
    const waiting = plan.steps.filter((s) => s.state === "awaiting-approval").map((s) => s.id);
    const unknown = body.steps.filter((s) => !waiting.includes(s));
    const missing = waiting.filter((s) => !body.steps.includes(s));
    if (unknown.length > 0 || missing.length > 0) {
      return error(400, "bad-approval", `Approve exactly the steps that wait for approval: ${waiting.join(", ")}.`);
    }
    const started = setPlan(id, (p) => ({
      ...p,
      state: "running",
      steps: p.steps.map((s) => (s.state === "awaiting-approval" ? { ...s, state: "pending" } : s)),
    }));
    running = running.then(() => run(id));
    return json(started);
  }

  function cancel(id: string): Response {
    const plan = plans.find((p) => p.id === id);
    if (!plan) return error(404, "no-plan", `No plan ${id}.`);
    if (plan.state !== "awaiting-approval") return error(409, "not-cancellable", `Plan ${id} is ${plan.state}.`);
    const cancelled = setPlan(id, (p) => ({
      ...p,
      state: "cancelled",
      steps: p.steps.map((s) => ({ ...s, state: s.state === "done" ? "done" : "cancelled" })),
    }));
    return json(cancelled);
  }

  async function fetch(input: string, init?: RequestInit): Promise<Response> {
    const signal = init?.signal ?? null;
    if (latencyMs > 0) await abortableDelay(latencyMs, signal);
    signal?.throwIfAborted();
    const url = new URL(input, "http://mock.invalid");
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    if (headers.get("Authorization") !== `Bearer ${token}`) {
      return error(401, "unauthorized", "The session token is missing or not accepted.");
    }
    const path = url.pathname;
    if (method === "GET" && path === "/api/network") return json(network);
    if (method === "GET" && path === "/api/plans") return json(plans);
    if (method === "GET" && path === "/api/events") return openStream(signal);
    const approveMatch = matchPath("/api/plans/:id/approve", path);
    if (method === "POST" && approveMatch) return approve(approveMatch.params.id ?? "", parseBody(init?.body));
    const cancelMatch = matchPath("/api/plans/:id/cancel", path);
    if (method === "POST" && cancelMatch) return cancel(cancelMatch.params.id ?? "");
    return error(404, "not-found", `${method} ${path} is not a route of the mock daemon.`);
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

function isApproval(value: unknown): value is Approval {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { specRevision?: unknown; steps?: unknown };
  return typeof v.specRevision === "string" && Array.isArray(v.steps) && v.steps.every((s) => typeof s === "string");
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

function error(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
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
