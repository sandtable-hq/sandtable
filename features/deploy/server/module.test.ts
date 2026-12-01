import assert from "node:assert/strict";
import { test } from "node:test";
import { callerMay, routeAccess } from "@sandtable/model";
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
