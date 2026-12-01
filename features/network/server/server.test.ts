import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChangeRequest, NetworkService, NetworkSnapshot, Plan, RegisteredRoute, ServerContext } from "@sandtable/model";
import { sampleAddPlan, sampleNetwork, sampleUnit, SAMPLE_REVISION } from "../shared/fixtures.ts";
import { networkRoutes, type ConnectivityAnswer } from "../shared/routes.ts";
import { RouteError } from "./errors.ts";
import networkModule from "./index.ts";

// A context with only the network service. Anything else a handler touched would throw.
function context(snapshot: NetworkSnapshot = sampleNetwork()): { ctx: ServerContext; requests: ChangeRequest[] } {
  const requests: ChangeRequest[] = [];
  const network: NetworkService = {
    snapshot: async () => snapshot,
    subscribe: () => () => undefined,
    lock: async () => null,
    spec: async () => {
      throw new Error("not used");
    },
    state: async () => {
      throw new Error("not used");
    },
    env: async () => {
      throw new Error("not used");
    },
    token: () => Promise.reject(new Error("not used")),
    change: async (request) => {
      requests.push(request);
      return sampleAddPlan(["bank-c"], { title: `plan for ${request.changes.length} changes` });
    },
  };
  const unused: never = new Proxy(
    {},
    {
      get() {
        throw new Error("not used");
      },
    },
  ) as never;
  // The model is gaining `paths` on the context. Spread in, it type-checks with and without it.
  const later = { paths: { specDir: "/nonexistent/spec", stateDir: "/nonexistent/state" } };
  const ctx: ServerContext = { ...later, network, nodes: unused, collectors: unused, events: unused, log: () => {} };
  return { ctx, requests };
}

function routeOf(path: string, method = "POST"): RegisteredRoute {
  const found = networkModule.routes.find((r) => r.path === path && r.method === method);
  assert.ok(found, `${method} ${path} is registered`);
  return found;
}

async function call(
  route: RegisteredRoute,
  ctx: ServerContext,
  input: { params?: Record<string, string>; body?: unknown; query?: Record<string, string> } = {},
) {
  return route.handle({ params: input.params ?? {}, body: input.body, query: input.query ?? {}, signal: new AbortController().signal }, ctx);
}

test("the module is named after its folder and registers exactly the feature's routes", () => {
  assert.equal(networkModule.name, "network");
  assert.deepEqual(
    networkModule.routes.map((r) => `${r.method} ${r.path}`).sort(),
    Object.values(networkRoutes)
      .map((r) => `${r.method} ${r.path}`)
      .sort(),
  );
  assert.ok(routeOf(networkRoutes.addValidators.path).body, "the add route validates its body");
  assert.equal(routeOf(networkRoutes.parkUnit.path).body, undefined);
});

test("the estimate defaults to the network as it runs, and takes a number of validators", async () => {
  const { ctx, requests } = context();
  const route = routeOf(networkRoutes.estimate.path, "GET");
  const now = (await call(route, ctx)) as { validators: number; estimateMiB: number; verdict: string };
  assert.deepEqual([now.validators, now.estimateMiB, now.verdict], [3, 5100, "fits"]);
  const ten = (await call(route, ctx, { query: { validators: "10" } })) as { estimateMiB: number; verdict: string };
  assert.deepEqual([ten.estimateMiB, ten.verdict], [7200, "tight"]);
  for (const bad of ["-1", "2.5", "many", "201"]) {
    await assert.rejects(call(route, ctx, { query: { validators: bad } }), (error: unknown) => error instanceof RouteError && error.code === "invalid-request");
  }
  assert.deepEqual(requests, [], "an estimate changes nothing");
});

test("adding validators asks for one change with every id, against the current revision", async () => {
  const { ctx, requests } = context();
  const plan = (await call(routeOf(networkRoutes.addValidators.path), ctx, { body: { ids: "bank-c, bank-d bank-e" } })) as Plan;
  assert.equal(plan.title, "plan for 3 changes");
  assert.deepEqual(requests, [
    {
      baseRevision: SAMPLE_REVISION,
      changes: [
        { op: "add-validator", id: "bank-c" },
        { op: "add-validator", id: "bank-d" },
        { op: "add-validator", id: "bank-e" },
      ],
    },
  ]);
});

test("invalid ids are refused with every problem, and nothing is changed", async () => {
  const { ctx, requests } = context();
  await assert.rejects(call(routeOf(networkRoutes.addValidators.path), ctx, { body: { ids: ["bank-a", "Bad"] } }), (error: unknown) => {
    assert.ok(error instanceof RouteError);
    assert.equal(error.code, "invalid-request");
    assert.match(error.message, /A unit named bank-a exists already\. "Bad" is not a valid id/);
    assert.equal((error.details as unknown[]).length, 2);
    return true;
  });
  assert.deepEqual(requests, []);
});

test("park and resume set the run intent, and remove removes the unit", async () => {
  const { ctx, requests } = context();
  await call(routeOf(networkRoutes.parkUnit.path), ctx, { params: { id: "bank-a" } });
  await call(routeOf(networkRoutes.resumeUnit.path), ctx, { params: { id: "issuer" } });
  await call(routeOf(networkRoutes.removeUnit.path), ctx, { params: { id: "market" } });
  assert.deepEqual(
    requests.map((r) => [r.baseRevision, r.changes]),
    [
      [SAMPLE_REVISION, [{ op: "set-intent", id: "bank-a", intent: "stopped" }]],
      [SAMPLE_REVISION, [{ op: "set-intent", id: "issuer", intent: "running" }]],
      [SAMPLE_REVISION, [{ op: "remove-unit", id: "market" }]],
    ],
  );
});

test("only validators in the spec are parked, brought back, or removed", async () => {
  const network = sampleNetwork();
  const { ctx, requests } = context({ ...network, units: [...network.units, sampleUnit("old", 20600, { inSpec: false, status: "orphaned" })] });
  const expect = async (path: string, id: string, code: string, message: RegExp) => {
    await assert.rejects(call(routeOf(path), ctx, { params: { id } }), (error: unknown) => {
      assert.ok(error instanceof RouteError);
      assert.equal(error.code, code);
      assert.match(error.message, message);
      return true;
    });
  };
  await expect(networkRoutes.parkUnit.path, "nobody", "not-found", /no unit named nobody/);
  await expect(networkRoutes.removeUnit.path, "global", "invalid-request", /global is the sv/);
  await expect(networkRoutes.removeUnit.path, "old", "invalid-request", /not in the spec any more\. A plan from the spec removes it/);
  await expect(networkRoutes.parkUnit.path, "issuer", "invalid-request", /issuer is parked already/);
  await expect(networkRoutes.resumeUnit.path, "bank-a", "invalid-request", /bank-a is not parked/);
  assert.deepEqual(requests, []);
});

test("offline without confirm says what it interrupts and changes nothing; with confirm it asks for the offline intent", async () => {
  const { ctx, requests } = context();
  const route = routeOf(networkRoutes.offlineUnit.path);
  assert.ok(route.body, "the offline route validates its body");
  const preview = (await call(route, ctx, { params: { id: "bank-a" } })) as ConnectivityAnswer;
  assert.deepEqual([preview.unit, preview.action, preview.plan], ["bank-a", "offline", null]);
  assert.match(preview.statement.join(" "), /bank-a stops seeing and confirming transactions, and its apps get errors/);
  assert.match(preview.statement.at(-1) ?? "", /Nothing was changed\. Confirm to take it offline: the plan runs at once/);
  assert.equal(requests.length, 0, "nothing was asked for");

  const taken = (await call(route, ctx, { params: { id: "bank-a" }, body: { confirm: "true" } })) as ConnectivityAnswer;
  assert.equal(taken.plan?.title, "plan for 1 changes");
  assert.ok(!taken.statement.some((line) => line.startsWith("Nothing was changed")));
  assert.deepEqual(
    requests.map((r) => [r.baseRevision, r.changes]),
    [[SAMPLE_REVISION, [{ op: "set-intent", id: "bank-a", intent: "offline" }]]],
  );
});

test("online asks for the running intent of an offline validator, and needs no confirmation", async () => {
  const network = sampleNetwork();
  const quiet = sampleUnit("quiet", 20600, { intent: "offline", status: "stopped", statusDetail: "offline: its participant is disconnected" });
  const { ctx, requests } = context({ ...network, units: [...network.units, quiet] });
  const answer = (await call(routeOf(networkRoutes.onlineUnit.path), ctx, { params: { id: "quiet" } })) as ConnectivityAnswer;
  assert.equal(answer.action, "online");
  assert.match(answer.statement.join(" "), /Connects quiet's participant to its synchronizers again/);
  assert.ok(answer.plan);
  assert.deepEqual(
    requests.map((r) => r.changes),
    [[{ op: "set-intent", id: "quiet", intent: "running" }]],
  );
});

test("offline and online refuse what they cannot do, and an offline validator is parked but not brought back", async () => {
  const network = sampleNetwork();
  const units = [
    ...network.units,
    sampleUnit("quiet", 20600, { intent: "offline", status: "stopped" }),
    sampleUnit("noisy", 20700, {
      intent: "offline",
      status: "running",
      statusDetail: "it should be offline, but its participant is connected to global again",
    }),
    sampleUnit("fresh", 20800, { instanceId: null, status: "absent" }),
  ];
  const { ctx, requests } = context({ ...network, units });
  const refuses = async (path: string, id: string, message: RegExp, body?: unknown) => {
    await assert.rejects(call(routeOf(path), ctx, { params: { id }, body }), (error: unknown) => {
      assert.ok(error instanceof RouteError);
      assert.equal(error.code, "invalid-request");
      assert.match(error.message, message);
      return true;
    });
  };
  const confirm = { confirm: true };
  await refuses(
    networkRoutes.offlineUnit.path,
    "global",
    /global is the sv\. Only validators are taken offline: the sv unit's participant, sequencer, and mediator/,
    confirm,
  );
  await refuses(networkRoutes.onlineUnit.path, "global", /global is the sv/);
  await refuses(networkRoutes.offlineUnit.path, "issuer", /issuer is parked: its participant is not running/, confirm);
  await refuses(networkRoutes.offlineUnit.path, "quiet", /quiet is offline already/, confirm);
  await refuses(networkRoutes.offlineUnit.path, "fresh", /fresh has not been created yet/, confirm);
  await refuses(networkRoutes.onlineUnit.path, "bank-a", /bank-a is not offline/);
  await refuses(networkRoutes.onlineUnit.path, "issuer", /issuer is parked, not offline: bring it back instead/);
  await refuses(networkRoutes.resumeUnit.path, "quiet", /quiet is offline, not parked: bring it online instead/);
  assert.equal(requests.length, 0);

  // Connected again while it should be offline: it may be taken offline again, and the answer says why.
  const again = (await call(routeOf(networkRoutes.offlineUnit.path), ctx, { params: { id: "noisy" }, body: confirm })) as ConnectivityAnswer;
  assert.match(again.statement[0] ?? "", /noisy should be offline, but its status is running: this disconnects it again/);
  // An offline validator can be parked.
  await call(routeOf(networkRoutes.parkUnit.path), ctx, { params: { id: "quiet" } });
  assert.deepEqual(
    requests.map((r) => r.changes[0]),
    [
      { op: "set-intent", id: "noisy", intent: "offline" },
      { op: "set-intent", id: "quiet", intent: "stopped" },
    ],
  );
});
