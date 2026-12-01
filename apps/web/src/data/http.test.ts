import assert from "node:assert/strict";
import { test } from "node:test";
import { coreRoutes } from "@sandtable/model";
import { ApiError, createApiClient, type FetchLike } from "./http.ts";

interface Seen {
  url: string;
  init: RequestInit | undefined;
}

function recordingFetch(respond: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url, init });
    return respond(url, init);
  };
  return { fetch, seen };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("calls carry the token in a header and never in the URL", async () => {
  const { fetch, seen } = recordingFetch(() => json({ name: "demo" }));
  const api = createApiClient({ baseUrl: "", getToken: () => "tok-1", fetch });
  const network = await api.call(coreRoutes.network, {});
  assert.equal(network.name, "demo");
  const [call] = seen;
  assert.ok(call);
  assert.equal(call.url, "/api/network");
  assert.ok(!call.url.includes("tok-1"));
  const headers = call.init?.headers as Record<string, string>;
  assert.equal(headers.Authorization, "Bearer tok-1");
  assert.equal(call.init?.method, "GET");
  assert.equal(call.init?.body, null);
});

test("path parameters are filled and bodies sent as JSON", async () => {
  const { fetch, seen } = recordingFetch(() => json({ id: "p/1", state: "running" }));
  const api = createApiClient({ baseUrl: "http://127.0.0.1:7000", getToken: () => "t", fetch });
  await api.call(coreRoutes.approvePlan, { params: { id: "p/1" }, body: { specRevision: "r1", steps: ["s4"] } });
  const [call] = seen;
  assert.ok(call);
  assert.equal(call.url, "http://127.0.0.1:7000/api/plans/p%2F1/approve");
  assert.equal(call.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(call.init?.body)), { specRevision: "r1", steps: ["s4"] });
  const headers = call.init?.headers as Record<string, string> | undefined;
  assert.equal(headers?.["Content-Type"], "application/json");
});

test("a query is sent as the URL's query string, and none is added without one", async () => {
  const { fetch, seen } = recordingFetch(() => json([]));
  const api = createApiClient({ baseUrl: "", getToken: () => "tok-1", fetch });
  await api.call(coreRoutes.unitLogs, { params: { id: "bank-a" }, query: { tail: "50", since: "2026-11-30T20:00:00Z" } });
  await api.call(coreRoutes.unitLogs, { params: { id: "bank-a" } });
  assert.equal(seen[0]?.url, "/api/units/bank-a/logs?tail=50&since=2026-11-30T20%3A00%3A00Z");
  assert.equal(seen[1]?.url, "/api/units/bank-a/logs");
});

test("error bodies become ApiErrors with their code and details", async () => {
  const { fetch } = recordingFetch(() => json({ error: { code: "stale-revision", message: "The spec changed." } }, 409));
  const api = createApiClient({ baseUrl: "", getToken: () => "t", fetch });
  await assert.rejects(api.call(coreRoutes.plans, {}), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 409);
    assert.equal(error.code, "stale-revision");
    assert.equal(error.message, "The spec changed.");
    assert.equal(error.details, undefined);
    return true;
  });

  const problems = [{ path: "units.1.id", message: "taken" }];
  const invalid = createApiClient({
    baseUrl: "",
    getToken: () => "t",
    fetch: async () => json({ error: { code: "invalid-spec", message: "The change makes the spec invalid.", details: problems } }, 422),
  });
  await assert.rejects(invalid.call(coreRoutes.planFromSpec, {}), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "invalid-spec");
    assert.deepEqual(error.details, problems);
    return true;
  });
});

test("a failure without the model's error body is an http-error that keeps what it said", async () => {
  const unlisted = createApiClient({
    baseUrl: "",
    getToken: () => "t",
    fetch: async () => json({ error: { code: "teapot", message: "Short and stout." } }, 418),
  });
  await assert.rejects(unlisted.call(coreRoutes.network, {}), { code: "http-error", status: 418, message: 'Short and stout. (code "teapot")' });

  const proxy = createApiClient({ baseUrl: "", getToken: () => "t", fetch: async () => new Response("Bad gateway", { status: 502 }) });
  await assert.rejects(proxy.call(coreRoutes.network, {}), { code: "http-error", status: 502, message: "Bad gateway" });
});

test("a refused origin counts as unauthorized: retrying will not help", async () => {
  const api = createApiClient({
    baseUrl: "",
    getToken: () => "t",
    fetch: async () => json({ error: { code: "forbidden-origin", message: "Origin http://127.0.0.1:5173 is not allowed." } }, 403),
  });
  await assert.rejects(api.call(coreRoutes.network, {}), (error: unknown) => {
    assert.ok(error instanceof ApiError && error.unauthorized && !error.unreachable);
    assert.equal(error.code, "forbidden-origin");
    return true;
  });
});

test("a missing or rejected token is reported as unauthorized", async () => {
  const { fetch, seen } = recordingFetch(() => new Response("no", { status: 401 }));
  const api = createApiClient({ baseUrl: "", getToken: () => null, fetch });
  await assert.rejects(api.call(coreRoutes.network, {}), (error: unknown) => {
    assert.ok(error instanceof ApiError && error.unauthorized);
    return true;
  });
  const headers = seen[0]?.init?.headers as Record<string, string> | undefined;
  assert.equal(headers?.Authorization, undefined);
});

test("an unreachable daemon is status 0, and an abort stays an abort", async () => {
  const api = createApiClient({
    baseUrl: "",
    getToken: () => "t",
    fetch: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  await assert.rejects(api.call(coreRoutes.network, {}), (error: unknown) => {
    assert.ok(error instanceof ApiError && error.unreachable);
    assert.equal(error.status, 0);
    return true;
  });

  const controller = new AbortController();
  const aborting = createApiClient({
    baseUrl: "",
    getToken: () => "t",
    fetch: async (_url, init) => {
      controller.abort();
      init?.signal?.throwIfAborted();
      return json({});
    },
  });
  await assert.rejects(aborting.call(coreRoutes.network, { signal: controller.signal }), { name: "AbortError" });
});

test("a body that is not JSON is a bad response, not a crash", async () => {
  const { fetch } = recordingFetch(() => new Response("<html>", { status: 200 }));
  const api = createApiClient({ baseUrl: "", getToken: () => "t", fetch });
  await assert.rejects(api.call(coreRoutes.network, {}), { code: "bad-response" });
});
