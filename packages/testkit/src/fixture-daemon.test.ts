import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { test, type TestContext } from "node:test";
import { API_ERROR_CODES, EVENTS_PATH, coreRoutes, type NetworkSnapshot, type Plan } from "@sandtable/model";
import { buildLogLines, buildNetworkSnapshot, buildSpec, buildState } from "./builders.ts";
import { FakeClock } from "./clock.ts";
import { ControlApiError, EventLog, createControlClient, type ControlClient } from "./control-client.ts";
import { API_ERROR_STATUS, matchPath, startFixtureDaemon, type FixtureDaemon, type FixtureDaemonOptions } from "./fixture-daemon.ts";
import { SseParser, formatSse } from "./sse.ts";

const TOKEN = "test-token";

async function daemon(t: TestContext, options: Partial<FixtureDaemonOptions> = {}): Promise<{ daemon: FixtureDaemon; client: ControlClient }> {
  const started = await startFixtureDaemon({ token: TOKEN, clock: new FakeClock(), ...options });
  t.after(() => started.close());
  return { daemon: started, client: createControlClient({ baseUrl: started.url, token: TOKEN }) };
}

async function rejectsWithCode(promise: Promise<unknown>, code: string, status: number): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ControlApiError, String(error));
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    return true;
  });
}

// A raw request with a chosen Host header, which fetch does not allow setting.
function rawRequest(port: number, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: "/api/network", headers }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("every error code has a status", () => {
  for (const code of API_ERROR_CODES) assert.ok(API_ERROR_STATUS[code] >= 400);
});

test("the default fixture is served on every core read route", async (t) => {
  const { client } = await daemon(t);
  const network = await client.call(coreRoutes.network);
  assert.deepEqual(
    network.units.map((unit) => `${unit.id} ${unit.status}`),
    ["global running", "bank-a running", "bank-b degraded", "issuer stopped", "market failed"],
  );
  assert.deepEqual(
    network.departed.map((unit) => unit.id),
    ["old-bank"],
  );
  const plans = await client.call(coreRoutes.plans);
  assert.equal(plans[0]?.state, "awaiting-approval");
  assert.equal((await client.call(coreRoutes.plan, { params: { id: plans[0]!.id } })).id, plans[0]!.id);
  assert.equal((await client.call(coreRoutes.env)).units.length, 5);
  assert.equal((await client.call(coreRoutes.unitLogs, { params: { id: "bank-a" }, query: { tail: "2" } })).length, 2);
  assert.deepEqual(await client.call(coreRoutes.unitLogs, { params: { id: "old-bank" } }), []);
  await rejectsWithCode(client.call(coreRoutes.unitLogs, { params: { id: "nope" } }), "not-found", 404);
  await rejectsWithCode(client.call(coreRoutes.plan, { params: { id: "nope" } }), "not-found", 404);
  await rejectsWithCode(client.call({ method: "GET", path: "/api/nothing" }), "not-found", 404);
});

test("the token, the Host header, and the Origin header are checked", async (t) => {
  const { daemon: server } = await daemon(t, { allowedOrigins: ["http://127.0.0.1:5173"] });
  await rejectsWithCode(createControlClient({ baseUrl: server.url, token: null }).call(coreRoutes.network), "unauthorized", 401);
  await rejectsWithCode(createControlClient({ baseUrl: server.url, token: "wrong" }).call(coreRoutes.network), "unauthorized", 401);
  await rejectsWithCode(
    createControlClient({ baseUrl: server.url, token: TOKEN, origin: "http://evil.example" }).call(coreRoutes.network),
    "forbidden-origin",
    403,
  );
  assert.ok(await createControlClient({ baseUrl: server.url, token: TOKEN, origin: "http://127.0.0.1:5173" }).call(coreRoutes.network));
  assert.ok(await createControlClient({ baseUrl: server.url, token: TOKEN, origin: server.url }).call(coreRoutes.network));
  const rebinding = await rawRequest(server.port, { Host: `attacker.example:${server.port}`, Authorization: `Bearer ${TOKEN}` });
  assert.equal(rebinding.status, 403);
  assert.equal((JSON.parse(rebinding.body) as { error: { code: string } }).error.code, "forbidden-origin");
  const events = await createControlClient({ baseUrl: server.url, token: "wrong" }).request("GET", EVENTS_PATH);
  assert.equal(events.status, 401);
  await events.body?.cancel();
});

test("a change becomes a plan, and approving it plays the plan out on the network", async (t) => {
  const network = buildNetworkSnapshot({ spec: buildSpec({ validators: ["bank-a"] }) });
  const { daemon: server, client } = await daemon(t, { fixtures: { network, plans: [] } });
  const log = await EventLog.open(client);
  t.after(() => log.close());
  assert.equal(log.events.length, 0);
  await log.waitFor<NetworkSnapshot>("network", () => true);

  const plan = await client.call(coreRoutes.changeNetwork, {
    body: { baseRevision: network.specRevision, changes: [{ op: "add-validator", id: "bank-b" }] },
  });
  assert.equal(plan.state, "awaiting-approval");
  assert.deepEqual(plan.adds, ["bank-b"]);
  const changed = await client.call(coreRoutes.network);
  assert.notEqual(changed.specRevision, network.specRevision);
  assert.equal(changed.units.find((unit) => unit.id === "bank-b")?.status, "absent");

  const restartStep = plan.restart!.stepId;
  const approved = await client.call(coreRoutes.approvePlan, { params: { id: plan.id }, body: { specRevision: plan.specRevision, steps: [restartStep] } });
  assert.equal(approved.state, "running");
  await server.whenIdle();
  const done = await log.waitFor<Plan>("plan", (event) => event.id === plan.id && event.state === "done");
  assert.ok(done.steps.every((step) => step.state === "done"));
  const after = await client.call(coreRoutes.network);
  const bankB = after.units.find((unit) => unit.id === "bank-b");
  assert.equal(bankB?.status, "running");
  assert.ok(bankB?.participantId);
  assert.equal(after.appliedSpecRevision, plan.specRevision);
  assert.deepEqual(after.hosts.find((host) => host.name === "canton")?.units, ["global", "bank-a", "bank-b"]);
  assert.equal(after.links.find((link) => link.from === "bank-b")?.state, "connected");

  // The stream showed the restart: hosts creating, units restarting, then back.
  const snapshots = log.all<NetworkSnapshot>("network");
  assert.ok(snapshots.some((snapshot) => snapshot.units.some((unit) => unit.activity === "restarting")));
  assert.ok(snapshots.some((snapshot) => snapshot.units.find((unit) => unit.id === "bank-b")?.status === "joining"));
  const states = log
    .all<Plan>("plan")
    .filter((event) => event.id === plan.id)
    .map((event) => event.state);
  assert.deepEqual([...new Set(states)], ["awaiting-approval", "running", "done"]);
});

test("park, bring back, and remove: removed units are departed, parked ones keep their place", async (t) => {
  const spec = buildSpec({ validators: ["bank-a", "bank-b"] });
  const network = buildNetworkSnapshot({ spec, state: buildState(spec) });
  const { daemon: server, client } = await daemon(t, { fixtures: { network, plans: [] } });
  const approveAll = async (plan: Plan): Promise<void> => {
    await client.call(coreRoutes.approvePlan, {
      params: { id: plan.id },
      body: { specRevision: plan.specRevision, steps: plan.steps.filter((step) => step.state === "awaiting-approval").map((step) => step.id) },
    });
    await server.whenIdle();
  };
  const revision = async (): Promise<string> => (await client.call(coreRoutes.network)).specRevision;

  await approveAll(
    await client.call(coreRoutes.changeNetwork, { body: { baseRevision: await revision(), changes: [{ op: "set-intent", id: "bank-a", intent: "stopped" }] } }),
  );
  let current = await client.call(coreRoutes.network);
  assert.deepEqual(
    current.units.find((unit) => unit.id === "bank-a") && [
      current.units.find((unit) => unit.id === "bank-a")!.status,
      current.units.find((unit) => unit.id === "bank-a")!.intent,
    ],
    ["stopped", "stopped"],
  );
  assert.deepEqual(current.hosts.find((host) => host.name === "splice")?.units, ["global", "bank-b"]);
  const participant = current.units.find((unit) => unit.id === "bank-a")?.participantId;

  await approveAll(
    await client.call(coreRoutes.changeNetwork, { body: { baseRevision: await revision(), changes: [{ op: "set-intent", id: "bank-a", intent: "running" }] } }),
  );
  current = await client.call(coreRoutes.network);
  assert.equal(current.units.find((unit) => unit.id === "bank-a")?.status, "running");
  assert.equal(current.units.find((unit) => unit.id === "bank-a")?.participantId, participant);

  const removal = await client.call(coreRoutes.changeNetwork, { body: { baseRevision: await revision(), changes: [{ op: "remove-unit", id: "bank-b" }] } });
  assert.ok(removal.steps.some((step) => step.class === "destructive" && step.state === "awaiting-approval"));
  current = await client.call(coreRoutes.network);
  assert.equal(current.units.find((unit) => unit.id === "bank-b")?.status, "orphaned");
  // Approving only the restart leaves the plan waiting for the destructive step.
  const partly = await client.call(coreRoutes.approvePlan, {
    params: { id: removal.id },
    body: { specRevision: removal.specRevision, steps: [removal.restart!.stepId] },
  });
  assert.equal(partly.state, "awaiting-approval");
  await approveAll(partly);
  current = await client.call(coreRoutes.network);
  assert.equal(
    current.units.some((unit) => unit.id === "bank-b"),
    false,
  );
  assert.deepEqual(
    current.departed.map((unit) => unit.id),
    ["bank-b"],
  );

  // The same id comes back as a new instance with a new participant id.
  const departedId = current.departed[0]?.participantId;
  await approveAll(await client.call(coreRoutes.changeNetwork, { body: { baseRevision: await revision(), changes: [{ op: "add-validator", id: "bank-b" }] } }));
  current = await client.call(coreRoutes.network);
  const again = current.units.find((unit) => unit.id === "bank-b");
  assert.equal(again?.status, "running");
  assert.notEqual(again?.participantId, departedId);
  assert.equal(current.departed.length, 1);
});

test("a validator taken offline runs at once, reads stopped with its link down, and comes back online without a restart", async (t) => {
  const spec = buildSpec({ validators: ["bank-a", "bank-b"] });
  const network = buildNetworkSnapshot({ spec, state: buildState(spec) });
  const { daemon: server, client } = await daemon(t, { fixtures: { network, plans: [] } });
  const revision = async (): Promise<string> => (await client.call(coreRoutes.network)).specRevision;

  const offline = await client.call(coreRoutes.changeNetwork, {
    body: { baseRevision: await revision(), changes: [{ op: "set-intent", id: "bank-a", intent: "offline" }] },
  });
  assert.deepEqual([offline.title, offline.state, offline.restart], ["Take bank-a offline", "running", null]);
  await server.whenIdle();
  let current = await client.call(coreRoutes.network);
  const bankA = current.units.find((unit) => unit.id === "bank-a");
  assert.deepEqual([bankA?.status, bankA?.intent], ["stopped", "offline"]);
  assert.match(bankA?.statusDetail ?? "", /^offline: /);
  assert.ok(bankA?.hosts.includes("canton"), "it keeps its place in the shared processes");
  assert.equal(current.links.find((link) => link.from === "bank-a")?.state, "disconnected");

  const online = await client.call(coreRoutes.changeNetwork, {
    body: { baseRevision: await revision(), changes: [{ op: "set-intent", id: "bank-a", intent: "running" }] },
  });
  assert.deepEqual([online.title, online.restart], ["Bring bank-a online", null]);
  await server.whenIdle();
  current = await client.call(coreRoutes.network);
  assert.deepEqual(
    [current.units.find((unit) => unit.id === "bank-a")?.status, current.links.find((link) => link.from === "bank-a")?.state],
    ["running", "connected"],
  );
});

test("changes and approvals are checked: body, revision, spec, and steps", async (t) => {
  const { daemon: server, client } = await daemon(t);
  const network = server.network();
  const pending = server.plans()[0]!;
  await rejectsWithCode(client.call(coreRoutes.changeNetwork, { body: { baseRevision: network.specRevision, changes: [] } }), "invalid-request", 400);
  const raw = await client.request("POST", coreRoutes.changeNetwork.path, { body: "{not json", headers: { "Content-Type": "application/json" } });
  assert.equal(raw.status, 400);
  await raw.body?.cancel();
  await rejectsWithCode(
    client.call(coreRoutes.changeNetwork, { body: { baseRevision: "old", changes: [{ op: "add-validator", id: "x" }] } }),
    "stale-revision",
    409,
  );
  await assert.rejects(
    client.call(coreRoutes.changeNetwork, {
      body: {
        baseRevision: network.specRevision,
        changes: [
          { op: "add-validator", id: "bank-a" },
          { op: "add-validator", id: "participant" },
          { op: "remove-unit", id: "global" },
          { op: "set-intent", id: "ghost", intent: "stopped" },
          { op: "adopt-party", party: { alias: "carol", on: "global" } },
        ],
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof ControlApiError);
      assert.equal(error.code, "invalid-spec");
      assert.equal(error.status, 422);
      assert.deepEqual(
        (error.details as { path: string }[]).map((problem) => problem.path),
        ["changes.0.id", "changes.1.id", "changes.2.id", "changes.3.id", "changes.4.on"],
      );
      return true;
    },
  );
  await rejectsWithCode(
    client.call(coreRoutes.approvePlan, { params: { id: pending.id }, body: { specRevision: "other", steps: ["s1"] } }),
    "stale-revision",
    409,
  );
  await rejectsWithCode(
    client.call(coreRoutes.approvePlan, { params: { id: pending.id }, body: { specRevision: pending.specRevision, steps: ["s1"] } }),
    "invalid-request",
    400,
  );
  await rejectsWithCode(client.call(coreRoutes.approvePlan, { params: { id: pending.id }, body: { steps: [] } as never }), "invalid-request", 400);

  // A new revision cancels the plan that was waiting.
  const next = await client.call(coreRoutes.changeNetwork, { body: { baseRevision: network.specRevision, changes: [{ op: "add-validator", id: "bank-d" }] } });
  assert.equal((await client.call(coreRoutes.plan, { params: { id: pending.id } })).state, "cancelled");
  await rejectsWithCode(
    client.call(coreRoutes.approvePlan, { params: { id: pending.id }, body: { specRevision: pending.specRevision, steps: [pending.restart!.stepId] } }),
    "invalid-request",
    400,
  );
  const cancelled = await client.call(coreRoutes.cancelPlan, { params: { id: next.id } });
  assert.equal(cancelled.state, "cancelled");
  assert.ok(cancelled.steps.every((step) => step.state === "cancelled"));
  await rejectsWithCode(client.call(coreRoutes.cancelPlan, { params: { id: next.id } }), "invalid-request", 400);
});

test("a running plan can be cancelled after its running step, and another plan is refused while it runs", async (t) => {
  const { daemon: server, client } = await daemon(t, { stepMs: 20 });
  const pending = server.plans()[0]!;
  await client.call(coreRoutes.approvePlan, { params: { id: pending.id }, body: { specRevision: pending.specRevision, steps: [pending.restart!.stepId] } });
  const second = await client.call(coreRoutes.changeNetwork, {
    body: { baseRevision: server.network().specRevision, changes: [{ op: "set-intent", id: "bank-a", intent: "stopped" }] },
  });
  await rejectsWithCode(
    client.call(coreRoutes.approvePlan, { params: { id: second.id }, body: { specRevision: second.specRevision, steps: [second.restart!.stepId] } }),
    "busy",
    409,
  );
  const cancelled = await client.call(coreRoutes.cancelPlan, { params: { id: pending.id } });
  assert.equal(cancelled.state, "cancelled");
  await server.whenIdle();
  const final = await client.call(coreRoutes.plan, { params: { id: pending.id } });
  assert.equal(final.state, "cancelled");
  assert.ok(
    final.steps.some((step) => step.state === "done"),
    "the step that was running finished",
  );
  assert.ok(final.steps.some((step) => step.state === "cancelled"));
});

test("a scripted step failure fails the plan and rolls the network back", async (t) => {
  const network = buildNetworkSnapshot({ spec: buildSpec({ validators: ["bank-a"] }) });
  const { daemon: server, client } = await daemon(t, {
    fixtures: { network, plans: [] },
    failSteps: [{ title: /^Wait until/, detail: "bank-z did not become ready; rolled back" }],
  });
  const plan = await client.call(coreRoutes.changeNetwork, { body: { baseRevision: network.specRevision, changes: [{ op: "add-validator", id: "bank-z" }] } });
  await client.call(coreRoutes.approvePlan, { params: { id: plan.id }, body: { specRevision: plan.specRevision, steps: [plan.restart!.stepId] } });
  await server.whenIdle();
  const failed = await client.call(coreRoutes.plan, { params: { id: plan.id } });
  assert.equal(failed.state, "failed");
  assert.equal(failed.steps.find((step) => step.state === "failed")?.detail, "bank-z did not become ready; rolled back");
  const after = await client.call(coreRoutes.network);
  assert.equal(after.units.find((unit) => unit.id === "bank-z")?.status, "failed");
  assert.ok(after.hosts.every((host) => host.status === "running"));
  assert.ok(after.units.every((unit) => unit.activity === null));
});

test("plans from the spec, feature routes, and published events", async (t) => {
  const { daemon: server, client } = await daemon(t, {
    routes: [
      { method: "GET", path: "/api/ledger/updates/:unit", handle: ({ params, query }) => ({ unit: params.unit, limit: query.limit }) },
      {
        method: "POST",
        path: "/api/ledger/fail",
        handle: () => {
          throw Object.assign(new Error("bank-a cannot be reached"), { code: "node-unreachable", details: { unit: "bank-a" } });
        },
      },
    ],
  });
  const fromSpec = await client.call(coreRoutes.planFromSpec);
  assert.equal(fromSpec.state, "done");
  assert.equal(fromSpec.specRevision, server.network().specRevision);
  assert.deepEqual(await client.call({ method: "GET", path: "/api/ledger/updates/:unit" }, { params: { unit: "bank-a" }, query: { limit: "5" } }), {
    unit: "bank-a",
    limit: "5",
  });
  await assert.rejects(client.call({ method: "POST", path: "/api/ledger/fail" }, { body: {} }), (error: unknown) => {
    assert.ok(error instanceof ControlApiError);
    assert.deepEqual([error.status, error.code, error.details], [502, "node-unreachable", { unit: "bank-a" }]);
    return true;
  });
  const log = await EventLog.open(client);
  t.after(() => log.close());
  server.publish("ledger/updates", { unit: "bank-a" });
  assert.deepEqual(await log.waitFor("ledger/updates", () => true), { unit: "bank-a" });
  server.setNetwork((current) => ({ ...current, name: "renamed" }));
  assert.equal((await log.waitFor<NetworkSnapshot>("network", (snapshot) => snapshot.name === "renamed")).name, "renamed");
  await assert.rejects(
    log.waitFor("never", () => true, { timeoutMs: 20 }),
    /no "never" event/,
  );
  assert.ok(server.requests.some((request) => request.path === EVENTS_PATH));
});

test("logs and env come from the fixture when given", async (t) => {
  const network = buildNetworkSnapshot();
  const { client } = await daemon(t, {
    fixtures: {
      network,
      logs: { "bank-a": buildLogLines("canton", "bank-a", ["one", "two"]) },
      env: { version: 1, network: "x", audience: "a", units: [], apps: [] },
    },
  });
  assert.deepEqual(
    (await client.call(coreRoutes.unitLogs, { params: { id: "bank-a" } })).map((line) => line.text),
    ["one", "two"],
  );
  assert.equal((await client.call(coreRoutes.env)).network, "x");
});

test("paths match with parameters", () => {
  assert.deepEqual(matchPath("/api/plans/:id/approve", "/api/plans/plan%201/approve"), { id: "plan 1" });
  assert.equal(matchPath("/api/plans/:id", "/api/plans/"), null);
  assert.equal(matchPath("/api/network", "/api/network/changes"), null);
});

test("Server-Sent Events are written and parsed, across chunks and line endings", () => {
  const text = formatSse({ id: 3, event: "plan", data: '{"a":1}\n{"b":2}', retry: 1000 });
  const parser = new SseParser();
  const messages = [...text].flatMap((character) => parser.push(character));
  assert.deepEqual(messages, [{ event: "plan", data: '{"a":1}\n{"b":2}', id: "3" }]);
  assert.equal(parser.retry, 1000);
  const crlf = new SseParser();
  assert.deepEqual(crlf.push(": comment\r\ndata: x\r"), []);
  assert.deepEqual(crlf.push("\n\r\n"), [{ event: "message", data: "x", id: "" }]);
});
