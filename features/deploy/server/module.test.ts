import assert from "node:assert/strict";
import { test } from "node:test";
import { callerMay, routeAccess, type NetworkSnapshot } from "@sandtable/model";
import type { DarListResponse, PartyListResponse, UserListResponse } from "../shared/types.ts";
import deploy, { createDeployModule } from "./index.ts";
import { deployRoutes } from "../shared/routes.ts";
import { harness, memoryDeps } from "./testing.ts";

test("the default export is the deploy module with one handler per route", () => {
  assert.equal(deploy.name, "deploy");
  const registered = deploy.routes.map((route) => `${route.method} ${route.path}`).sort();
  const declared = Object.values(deployRoutes)
    .map((route) => `${route.method} ${route.path}`)
    .sort();
  assert.deepEqual(registered, declared);
  for (const route of deploy.routes) {
    assert.equal(route.body === undefined, route.method === "GET", `${route.method} ${route.path} validates a body exactly when it takes one`);
  }
});

test("a handler runs with the body the daemon validated", async () => {
  const h = harness();
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true });
  const module = createDeployModule({ store: () => memoryDeps().store({ specDir: "/p", stateDir: "/p/.sandtable/demo" }) });
  const route = module.routes.find((candidate) => candidate.path === deployRoutes.submit.path);
  assert.ok(route?.body);
  const body = route.body.parse({ on: "bank-a", actAs: "alice", templateId: "#app:Main:Iou", arguments: "{}" });
  const result = (await route.handle({ params: {}, body, query: {}, signal: new AbortController().signal }, h.ctx)) as { outcome: string };
  assert.equal(result.outcome, "committed");
});

test("watch mode: any agent reads its status, and only the person's own session turns it on, builds, or edits daml.yaml", () => {
  const operate = { kind: "agent", name: "helper", access: "operate" } as const;
  const read = { kind: "agent", name: "viewer", access: "read" } as const;
  const session = { kind: "session" } as const;
  assert.equal(routeAccess(deployRoutes.watch), "read");
  assert.ok(callerMay(read, routeAccess(deployRoutes.watch)));
  for (const route of [deployRoutes.watchStart, deployRoutes.watchStop, deployRoutes.watchBuild, deployRoutes.watchBump]) {
    assert.equal(routeAccess(route), "session", route.path);
    assert.equal(callerMay(operate, routeAccess(route)), false, route.path);
    assert.equal(callerMay(session, routeAccess(route)), true, route.path);
  }
  // The registered handlers carry the same access, which is what the daemon checks.
  for (const route of deploy.routes.filter((candidate) => candidate.path.startsWith("/api/deploy/watch/")))
    assert.equal(route.access, "session", `${route.method} ${route.path}`);
});

test("watch mode runs as the module's service, and its routes answer through the module", async () => {
  assert.deepEqual(
    deploy.services?.map((service) => service.name),
    ["watch"],
  );
  const h = harness();
  const module = createDeployModule({
    paths: async () => ({ specDir: "/nowhere", stateDir: "/nowhere/.sandtable/demo" }),
    watch: { findDpm: async () => null },
  });
  const status = module.routes.find((candidate) => candidate.method === "GET" && candidate.path === deployRoutes.watch.path);
  const answer = (await status?.handle({ params: {}, body: undefined, query: {}, signal: new AbortController().signal }, h.ctx)) as {
    on: boolean;
    dpm: { found: boolean };
  };
  assert.equal(answer.on, false);
  assert.equal(answer.dpm.found, false);
  const start = module.routes.find((candidate) => candidate.path === deployRoutes.watchStart.path);
  assert.ok(start?.body);
  assert.equal(start.body.safeParse(undefined).success, true);
  assert.equal(start.body.safeParse({}).success, true);
  assert.equal(start.body.safeParse({ force: true }).success, false);
  await assert.rejects(start.handle({ params: {}, body: undefined, query: {}, signal: new AbortController().signal }, h.ctx), /dpm was not found/);
});

test("party list, user list, and deploy dars take app: that app's validators, and an app the network lacks is refused", async () => {
  const h = harness();
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true });
  h.nodes["bank-b"]!.parties.push({ party: "dex::1220", local: true });
  // A DEX on bank-b.
  h.ctx.network.snapshot = async () =>
    ({
      specRevision: "rev-on-disk",
      apps: [{ id: "dex", title: "DEX", source: { kind: "path", path: "d.json" }, validators: ["bank-b"], parties: [], users: [], dars: [] }],
    }) as unknown as NetworkSnapshot;
  h.ctx.network.env = async () => Promise.reject(new Error("not read"));
  const module = createDeployModule({ store: () => memoryDeps().store({ specDir: "/p", stateDir: "/p/.sandtable/demo" }) });
  const call = async (path: string, app: string) => {
    const route = module.routes.find((candidate) => candidate.path === path && candidate.method === "GET");
    assert.ok(route);
    return route.handle({ params: {}, body: undefined, query: { app }, signal: new AbortController().signal }, h.ctx);
  };
  const parties = (await call(deployRoutes.parties.path, "dex")) as PartyListResponse;
  assert.deepEqual(
    parties.units.map((unit) => unit.unit),
    ["bank-b"],
  );
  const users = (await call(deployRoutes.users.path, "dex")) as UserListResponse;
  assert.deepEqual(
    users.units.map((unit) => unit.unit),
    ["bank-b"],
  );
  const dars = (await call(deployRoutes.dars.path, "dex")) as DarListResponse;
  assert.deepEqual(dars.validators, ["bank-b"]);
  await assert.rejects(call(deployRoutes.parties.path, "registry"), /no app registry: its apps are dex/);
});
