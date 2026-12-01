// The web app's TypeScript program skips this file, and its types have no Node built-ins. Tests run
// under Node, so they name Node's types themselves.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApiClient, CallInput, RouteDef } from "@sandtable/model";
import { topologyRoutes } from "../shared/index.ts";
import { isAdminView, loadView, message, time, TOPOLOGY_KEYS, viewOf, VIEWS, type View } from "./views.ts";

test("every address below /topology names a view, and anything else is the parties view", () => {
  assert.equal(viewOf("/"), "parties");
  assert.equal(viewOf(""), "parties");
  assert.equal(viewOf("/parties"), "parties");
  assert.equal(viewOf("/vetting"), "vetting");
  assert.equal(viewOf("/members"), "members");
  assert.equal(viewOf("/transactions"), "transactions");
  // A deeper address keeps its view, such as a selected entry.
  assert.equal(viewOf("/transactions/abc"), "transactions");
  assert.equal(viewOf("/members/global"), "members");
  // Only whole segments count: a view's name as a prefix is not that view.
  assert.equal(viewOf("/vettings"), "parties");
  assert.equal(viewOf("/transactions-old"), "parties");
  assert.equal(viewOf("/unknown"), "parties");
});

test("the Admin API views are members and transactions, and every view has its own cache key", () => {
  assert.deepEqual(
    VIEWS.filter((view) => isAdminView(view)),
    ["members", "transactions"],
  );
  const keys = VIEWS.map((view) => TOPOLOGY_KEYS[view]);
  assert.equal(new Set(keys).size, VIEWS.length);
  assert.ok(keys.every((key) => key.startsWith("topology/")));
});

// An ApiClient that records the routes it is asked for and answers with the route's path.
function recordingApi(): { api: ApiClient; calls: Array<{ method: string; path: string; signal: AbortSignal | undefined }> } {
  const calls: Array<{ method: string; path: string; signal: AbortSignal | undefined }> = [];
  const api: ApiClient = {
    call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, input: CallInput<Params, Body>): Promise<Response> {
      calls.push({ method: route.method, path: route.path, signal: input.signal });
      return Promise.resolve({ from: route.path } as Response);
    },
  };
  return { api, calls };
}

test("each view is loaded from its own route, with the caller's signal", async () => {
  const routes: Record<View, { method: string; path: string }> = {
    parties: topologyRoutes.parties,
    vetting: topologyRoutes.vetting,
    members: topologyRoutes.members,
    transactions: topologyRoutes.transactions,
  };
  for (const view of VIEWS) {
    const { api, calls } = recordingApi();
    const controller = new AbortController();
    const answer = await loadView(api, view, controller.signal);
    assert.deepEqual(answer, { from: routes[view].path }, view);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.method, "GET");
    assert.equal(calls[0]?.path, routes[view].path);
    assert.equal(calls[0]?.signal, controller.signal);
  }
});

test("a failed load passes the daemon's error through, and messages read from any thrown value", async () => {
  const api: ApiClient = { call: () => Promise.reject(new Error("daemon down")) };
  await assert.rejects(loadView(api, "vetting", new AbortController().signal), /daemon down/);
  assert.equal(message(new Error("boom")), "boom");
  assert.equal(message("plain"), "plain");
  assert.equal(time(null), "an unknown time");
  assert.equal(time("not a time"), "not a time");
  assert.equal(time(0), new Date(0).toLocaleTimeString());
});
