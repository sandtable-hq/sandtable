// The web app's TypeScript program checks this file, and its types have no Node built-ins. Tests run
// under Node, so they name Node's types themselves.

import assert from "node:assert/strict";
import { test } from "node:test";
import { coreRoutes, type ApiClient, type CallInput, type LogLine, type RouteDef } from "@sandtable/model";
import { sampleAddPlan, sampleNetwork } from "../shared/fixtures.ts";
import { describeFailure, failureTitle, isNetworkSnapshot, isPlan, loadEnv, loadLogs, loadNetwork, loadPlans, NETWORK_QUERY_KEYS } from "./api.ts";
import { filterLines, levelTone, logHosts, logText, logTime, maskToken, tailOf, unitToken } from "./logs.ts";

function line(at: string, text: string, fields: Partial<LogLine> = {}): LogLine {
  return { at, host: "canton", unit: "bank-a", level: "INFO", text, ...fields };
}

test("the tail keeps the newest lines, oldest first, and keeps the daemon's order for equal times", () => {
  const lines = [line("2026-11-30T12:00:02Z", "c"), line("2026-11-30T12:00:01Z", "a"), line("2026-11-30T12:00:01Z", "b"), line("2026-11-30T12:00:03Z", "d")];
  assert.deepEqual(
    tailOf(lines).map((l) => l.text),
    ["a", "b", "c", "d"],
  );
  assert.deepEqual(
    tailOf(lines, 2).map((l) => l.text),
    ["c", "d"],
  );
});

test("the problems filter keeps warnings and errors, and text matches the line or its host", () => {
  const lines = [
    line("t1", "ready"),
    line("t2", "slow", { level: "WARN" }),
    line("t3", "boom", { level: "error", host: "splice" }),
    line("t4", "x", { level: null }),
  ];
  assert.deepEqual(
    filterLines(lines, "problems", "").map((l) => l.text),
    ["slow", "boom"],
  );
  assert.deepEqual(
    filterLines(lines, "all", "SPLICE").map((l) => l.text),
    ["boom"],
  );
  assert.deepEqual([levelTone("ERROR"), levelTone("warning"), levelTone("DEBUG"), levelTone(null)], ["danger", "warn", "neutral", "neutral"]);
  assert.deepEqual(logHosts(lines), ["canton", "splice"]);
  assert.equal(logText([line("2026-11-30T12:00:01Z", "a")]), "2026-11-30T12:00:01Z canton INFO a");
});

test("log times are read from the ISO time, without the local zone", () => {
  assert.equal(logTime("2026-11-30T12:00:01.250Z"), "12:00:01.250");
  assert.equal(logTime("2026-11-30T12:00:01Z"), "12:00:01");
  assert.equal(logTime("yesterday"), "yesterday");
});

test("a unit's token comes from env, and is masked until asked for", () => {
  const env = {
    version: 1 as const,
    network: "demo",
    audience: "https://canton.network.global",
    units: [{ id: "bank-a", kind: "validator" as const, endpoints: [], parties: {}, users: [], adminToken: "eyJhbGciOiJIUzI1NiJ9.abc.def123x9Qk" }],
    apps: [],
  };
  assert.deepEqual(unitToken(env, "bank-a"), { audience: "https://canton.network.global", token: "eyJhbGciOiJIUzI1NiJ9.abc.def123x9Qk" });
  assert.equal(unitToken(env, "bank-b"), null);
  assert.equal(unitToken(undefined, "bank-a"), null);
  assert.equal(maskToken("eyJhbGciOiJIUzI1NiJ9.abc.def123x9Qk"), "eyJhbG…x9Qk");
  assert.equal(maskToken("short"), "•••••");
});

// An API client that answers from a table of routes.
function client(answers: Record<string, unknown>): ApiClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, input: CallInput<Params, Body>): Promise<Response> {
      const params = (input as { params?: Record<string, string> }).params ?? {};
      const key = `${route.method} ${route.path}${params.id ? ` ${params.id}` : ""}`;
      calls.push(key);
      if (!(key in answers)) throw Object.assign(new Error(`no answer for ${key}`), { code: "not-found" });
      return answers[key] as Response;
    },
  };
}

test("the loaders call the core routes and refuse answers of the wrong shape", async () => {
  const network = sampleNetwork();
  const signal = new AbortController().signal;
  const good = client({
    [`GET ${coreRoutes.network.path}`]: network,
    [`GET ${coreRoutes.plans.path}`]: [sampleAddPlan()],
    [`GET ${coreRoutes.env.path}`]: { version: 1, network: "demo", audience: "a", units: [] },
    [`GET ${coreRoutes.unitLogs.path} bank-a`]: [line("t", "x")],
  });
  assert.equal((await loadNetwork(good, signal)).name, "demo");
  assert.equal((await loadPlans(good, signal)).length, 1);
  assert.equal((await loadEnv(good, signal)).audience, "a");
  assert.equal((await loadLogs(good, "bank-a", signal)).length, 1);
  assert.deepEqual(good.calls, ["GET /api/network", "GET /api/plans", "GET /api/env", "GET /api/units/:id/logs bank-a"]);

  const bad = client({ [`GET ${coreRoutes.network.path}`]: { name: "demo" }, [`GET ${coreRoutes.plans.path}`]: [{ id: "p" }] });
  await assert.rejects(loadNetwork(bad, signal), /network snapshot does not have the expected shape/);
  await assert.rejects(loadPlans(bad, signal), /plan list does not have the expected shape/);
  assert.equal(isNetworkSnapshot(null), false);
  assert.equal(isNetworkSnapshot({ ...network, units: [{ ...network.units[0], status: "sleeping" }] }), false, "checked in full, statuses included");
  assert.equal(isPlan(sampleAddPlan()), true);
  assert.equal(NETWORK_QUERY_KEYS.logs("bank-a"), "network/logs/bank-a");
});

test("a failed call is read for its code and its problems, by spec path or by schema path", () => {
  const invalid = Object.assign(new Error("The change would make the spec invalid."), {
    code: "invalid-spec",
    details: [{ path: "units.5.id", message: "unit id taken" }, { path: ["changes", 0, "id"], message: "bad id" }, { message: "whole spec" }, "junk"],
  });
  assert.deepEqual(describeFailure(invalid), {
    code: "invalid-spec",
    message: "The change would make the spec invalid.",
    problems: ["units.5.id: unit id taken", "changes.0.id: bad id", "whole spec"],
  });
  assert.deepEqual(describeFailure("plain"), { code: null, message: "plain", problems: [] });
  assert.match(failureTitle({ code: "stale-revision", message: "", problems: [] }, "the change"), /^The spec changed since this view was loaded/);
  assert.match(failureTitle({ code: "busy", message: "", problems: [] }, "the change"), /^Another operation holds the network/);
  assert.equal(failureTitle({ code: null, message: "", problems: [] }, "the approval"), "The daemon refused the approval.");
});
