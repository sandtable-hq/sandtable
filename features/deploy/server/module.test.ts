import assert from "node:assert/strict";
import { test } from "node:test";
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
