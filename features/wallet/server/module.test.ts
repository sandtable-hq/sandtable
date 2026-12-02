import assert from "node:assert/strict";
import { after, test } from "node:test";
import { RouteError, routeAccess, type RegisteredRoute, type RouteAccess } from "@sandtable/model";
import { walletRoutes, WALLET_FEATURE } from "../shared/routes.ts";
import type { WalletStatus } from "../shared/types.ts";
import { createWalletModule } from "./module.ts";
import { world } from "./testing/world.ts";

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

function find(routes: RegisteredRoute[], route: { method: string; path: string }): RegisteredRoute {
  const found = routes.find((candidate) => candidate.method === route.method && candidate.path === route.path);
  assert.ok(found !== undefined, `${route.method} ${route.path}`);
  return found;
}

test("every route is under /api/wallet; reading is for any reader, and every decision is the person's session only", () => {
  const module = createWalletModule();
  assert.equal(module.name, WALLET_FEATURE);
  const expected: Record<string, RouteAccess> = {
    "GET /api/wallet": "read",
    "POST /api/wallet/requests/:id/approve": "session",
    "POST /api/wallet/requests/:id/reject": "session",
    "POST /api/wallet/dapps/:id/settings": "session",
    "POST /api/wallet/dapps/:id/disconnect": "session",
  };
  assert.deepEqual(Object.fromEntries(module.routes.map((route) => [`${route.method} ${route.path}`, routeAccess(route)])), expected);
  assert.deepEqual(Object.fromEntries(Object.values(walletRoutes).map((route) => [`${route.method} ${route.path}`, routeAccess(route)])), expected);
});

test("the routes answer the status, and refuse what they cannot decide with the API's codes", async () => {
  const w = await world();
  cleanups.push(w.cleanup);
  const module = createWalletModule({ ledger: w.ledger, serve: { retryMs: 60_000 } });
  await module.init?.(w.ctx);
  const controller = new AbortController();
  const started = await module.services?.[0]?.start(w.ctx, controller.signal);
  cleanups.push(async () => {
    controller.abort();
    await (started as { stopped: Promise<void> } | undefined)?.stopped;
  });
  const request = (params: Record<string, string>, body: unknown = undefined) => ({ params, body, query: {}, signal: new AbortController().signal });
  const status = (await find(module.routes, walletRoutes.status).handle(request({}), w.ctx)) as WalletStatus;
  assert.equal(status.network, "demo");
  // `app` names an app the network must have; this one has none.
  await assert.rejects(
    find(module.routes, walletRoutes.status).handle({ ...request({}), query: { app: "dex" } }, w.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "invalid-request" && /no app dex: it is composed of no app/.test(error.message),
  );
  assert.equal(status.endpoint.state, "listening");
  assert.equal(status.accounts.length, 3);
  await assert.rejects(
    find(module.routes, walletRoutes.approve).handle(request({ id: "nope" }, {}), w.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "not-found",
  );
  await assert.rejects(
    find(module.routes, walletRoutes.reject).handle(request({ id: "nope" }), w.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "not-found",
  );
  await assert.rejects(
    find(module.routes, walletRoutes.disconnect).handle(request({ id: "nope" }), w.ctx),
    (error: unknown) => error instanceof RouteError && error.code === "not-found",
  );
});
