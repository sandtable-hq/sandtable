import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { FakeClock } from "./clock.ts";
import type { FetchLike } from "./control-client.ts";
import { FIXTURE_APIS, FixtureRecorder, REDACTED, fixturesDir, loadRecordings, redact, redactPath, replayFetch } from "./recorder.ts";

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJsZWRnZXItYXBpLXVzZXIifQ.c2lnbmF0dXJlLXNpZ25hdHVyZQ";

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "testkit-recorder-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// A node answering two Ledger API paths, as a real one would through the adapter's fetch.
const fakeNode: FetchLike = async (input, init) => {
  const url = new URL(input);
  const seen = (init?.headers as Record<string, string> | undefined)?.Authorization;
  assert.equal(seen, `Bearer ${JWT}`, "the recorder passes the request through unchanged");
  if (url.pathname === "/v2/state/ledger-end") return Response.json({ offset: 42 });
  if (url.pathname === "/v2/users")
    return Response.json(
      { user: { id: "st-reader", metadata: { annotations: {} } }, token: JWT, nested: { accessToken: "abc", list: [JWT, "plain"] } },
      { status: 200 },
    );
  return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
};

test("the recorder passes requests through and keeps redacted JSON fixtures", async (t) => {
  const recorder = new FixtureRecorder({ fetch: fakeNode, clock: new FakeClock() });
  const fetch = recorder.fetchFor("ledger-api");
  const headers = { Authorization: `Bearer ${JWT}`, "Content-Type": "application/json" };
  const end = await fetch("http://127.0.0.1:20175/v2/state/ledger-end?synchronizer_id=global", { headers });
  assert.deepEqual(await end.json(), { offset: 42 }, "the caller still reads the body");
  await recorder.name("create-reader").fetchFor("ledger-api")("http://127.0.0.1:20175/v2/users", {
    method: "POST",
    headers,
    body: JSON.stringify({ user: { id: "st-reader" }, rights: [], password: "hunter2" }),
  });
  await fetch("http://127.0.0.1:20175/v2/state/ledger-end?synchronizer_id=global", { headers });
  await fetch("http://127.0.0.1:20175/v2/missing?access_token=secret", { headers });

  assert.deepEqual(
    recorder.recordings.map((recording) => recording.name),
    ["get-v2-state-ledger-end", "create-reader", "get-v2-state-ledger-end-2", "get-v2-missing"],
  );
  const created = recorder.recordings[1]!;
  assert.deepEqual(created.request, { method: "POST", path: "/v2/users", body: { user: { id: "st-reader" }, rights: [], password: REDACTED } });
  assert.deepEqual(created.response.body, {
    user: { id: "st-reader", metadata: { annotations: {} } },
    token: REDACTED,
    nested: { accessToken: REDACTED, list: [REDACTED, "plain"] },
  });
  assert.equal(recorder.recordings[0]!.request.path, "/v2/state/ledger-end?synchronizer_id=global");
  assert.equal(recorder.recordings[3]!.request.path, `/v2/missing?access_token=${encodeURIComponent(REDACTED)}`);
  assert.deepEqual(recorder.recordings[3]!.response, { status: 404, contentType: "text/plain", body: "not found" });
  assert.equal(JSON.stringify(recorder.recordings).includes(JWT), false);

  const dir = await tempDir(t);
  const written = await recorder.save(dir);
  assert.deepEqual(
    written.map((path) => path.slice(dir.length + 1)),
    ["ledger-api/get-v2-state-ledger-end.json", "ledger-api/create-reader.json", "ledger-api/get-v2-state-ledger-end-2.json", "ledger-api/get-v2-missing.json"],
  );
  const text = await readFile(written[1]!, "utf8");
  assert.ok(text.endsWith("}\n"));
  assert.equal(text.includes("Authorization"), false);

  // Recordings serve adapter tests back.
  const loaded = await loadRecordings(dir);
  assert.equal(loaded.length, 4);
  const replay = replayFetch(loaded);
  assert.deepEqual(await (await replay("http://127.0.0.1:1/v2/state/ledger-end?synchronizer_id=global")).json(), { offset: 42 });
  const users = await replay("http://127.0.0.1:1/v2/users", {
    method: "POST",
    body: JSON.stringify({ user: { id: "st-reader" }, rights: [], password: "other" }),
  });
  assert.equal(users.status, 200);
  await assert.rejects(replay("http://127.0.0.1:1/v2/parties"), /no recording for GET \/v2\/parties/);
  assert.deepEqual(await loadRecordings(dir, "splice"), []);
});

test("save refuses a recording that still holds a credential", async (t) => {
  const recorder = new FixtureRecorder({
    fetch: async () => new Response(JSON.stringify({ note: `Bearer ${JWT}` }), { headers: { "content-type": "application/json" } }),
  });
  await recorder.fetchFor("splice")("http://127.0.0.1:1/api/validator/v0/wallet/user-status");
  await assert.rejects(recorder.save(await tempDir(t)), /still looks like it holds a credential/);
});

test("redaction covers keys, JWT-shaped strings, and query parameters", () => {
  assert.deepEqual(redact({ onboardingSecret: "s", secret: "", api_key: "k", value: JWT, list: [{ privateKey: "p" }], n: 1 }), {
    onboardingSecret: REDACTED,
    secret: "",
    api_key: REDACTED,
    value: REDACTED,
    list: [{ privateKey: REDACTED }],
    n: 1,
  });
  assert.equal(redactPath("http://x/v2/a?token=t&b=1"), `/v2/a?token=${encodeURIComponent(REDACTED)}&b=1`);
});

test("a stack's fixtures are in fixtures/<stack-id>, and every committed recording loads without credentials", async () => {
  assert.match(fixturesDir("some-stack"), /\/fixtures\/some-stack$/);
  assert.throws(() => fixturesDir("../x"), /not a stack id/);
  const root = join(fixturesDir("x"), "..");
  const stacks = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.ok(stacks.length > 0);
  for (const stack of stacks) {
    for (const recording of await loadRecordings(fixturesDir(stack))) {
      assert.ok(FIXTURE_APIS.includes(recording.api), `${stack}/${recording.name}: unknown api ${recording.api}`);
      assert.equal(typeof recording.request.path, "string");
      assert.doesNotMatch(JSON.stringify(recording), /Bearer |eyJ[\w-]{8,}\./, `${stack}/${recording.api}/${recording.name} holds a credential`);
    }
  }
});
