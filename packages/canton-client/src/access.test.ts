import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError, type Endpoint } from "@sandtable/model";
import { createNodeAccess } from "./access.ts";
import { withPrefix } from "./endpoints.ts";
import { accessWith, claimsOf, fixture, hangingFetch, refusingFetch, replay } from "./test-support.ts";

const actor = { userId: "ledger-api-user" };

test("a unit that publishes no json-api endpoint fails as unreachable with code NO_ENDPOINT, without a request", async () => {
  const fake = replay(fixture("ledger/participant-id"));
  await assert.rejects(accessWith(fake.fetch).ledger("bank-z", actor).participantId(), (error: unknown) => {
    assert.ok(error instanceof NodeError);
    assert.equal(error.reason, "unreachable");
    assert.equal(error.code, "NO_ENDPOINT");
    assert.match(error.message, /"bank-z" publishes no json-api endpoint/);
    return true;
  });
  assert.equal(fake.seen.length, 0);
});

test("an endpoints function that throws for a unit is NO_ENDPOINT too", async () => {
  const access = createNodeAccess({
    endpoints: () => {
      throw new Error("unknown unit");
    },
    svUnit: "global",
    fetch: refusingFetch,
  });
  await assert.rejects(access.scan().validatorLicenses(), { reason: "unreachable", code: "NO_ENDPOINT" });
});

test("an endpoint whose address is not an HTTP URL is a protocol error with code BAD_ENDPOINT", async () => {
  const endpoints: Endpoint[] = [{ name: "json-api", address: "127.0.0.1:21175", protocol: "grpc", auth: "token" }];
  const access = createNodeAccess({ endpoints: () => endpoints, svUnit: "global", fetch: refusingFetch });
  await assert.rejects(access.ledger("bank-a", actor).participantId(), { reason: "protocol", code: "BAD_ENDPOINT" });
});

test("endpoints are looked up on every request, so a moved unit is followed", async () => {
  let port = 21175;
  const fake = replay(fixture("ledger/participant-id"), fixture("ledger/participant-id"));
  const access = createNodeAccess({
    endpoints: () => [{ name: "json-api", address: `http://127.0.0.1:${port}`, protocol: "http", auth: "token" }],
    svUnit: "global",
    fetch: fake.fetch,
  });
  const ledger = access.ledger("bank-a", actor);
  await ledger.participantId();
  port = 21275;
  await ledger.participantId();
  assert.deepEqual(
    fake.seen.map((seen) => seen.url.port),
    ["21175", "21275"],
  );
});

test("svApp() and scan() follow an sv unit given as a function", async () => {
  let sv = "global";
  const fake = replay(fixture("splice/sv-readyz"), fixture("splice/sv-readyz"));
  const endpoints: Record<string, Endpoint[]> = {
    global: [{ name: "sv-api", address: "http://127.0.0.1:21014", protocol: "http", auth: "none" }],
    other: [{ name: "sv-api", address: "http://127.0.0.1:22014", protocol: "http", auth: "none" }],
  };
  const access = createNodeAccess({ endpoints: (unit) => endpoints[unit] ?? [], svUnit: () => sv, fetch: fake.fetch });
  await access.svApp().ready();
  sv = "other";
  await access.svApp().ready();
  assert.deepEqual(
    fake.seen.map((seen) => seen.url.port),
    ["21014", "22014"],
  );
});

test("an address that already carries the API prefix is used as it is", () => {
  assert.equal(withPrefix("http://127.0.0.1:21103", "/api/validator"), "http://127.0.0.1:21103/api/validator");
  assert.equal(withPrefix("http://127.0.0.1:21103/api/validator/", "/api/validator"), "http://127.0.0.1:21103/api/validator");
});

test("each ledger(unit, actor) signs as its own actor, with the configured audience and secret", async () => {
  const fake = replay(fixture("ledger/participant-id"), fixture("ledger/participant-id"));
  const access = accessWith(fake.fetch, { audience: "https://example.test" });
  await access.ledger("bank-a", { userId: "alice-app" }).participantId();
  await access.ledger("bank-a", { userId: "bob-app" }).participantId();
  assert.deepEqual(
    fake.seen.map((seen) => claimsOf(seen.headers.get("authorization"))),
    [
      { sub: "alice-app", aud: "https://example.test" },
      { sub: "bob-app", aud: "https://example.test" },
    ],
  );
});

test("the actor is copied: changing the caller's object later does not change who signs", async () => {
  const fake = replay(fixture("ledger/participant-id"));
  const who = { userId: "alice-app" };
  const ledger = accessWith(fake.fetch).ledger("bank-a", who);
  who.userId = "mallory";
  await ledger.participantId();
  assert.equal(claimsOf(fake.seen[0]?.headers.get("authorization") ?? null).sub, "alice-app");
});

test("cancelling the access's signal rejects calls in flight with the signal's reason", async () => {
  const controller = new AbortController();
  const access = accessWith(hangingFetch, { signal: controller.signal, timeoutMs: 60_000 });
  const pending = access.ledger("bank-a", actor).parties();
  const reason = new Error("operation cancelled");
  controller.abort(reason);
  await assert.rejects(pending, (error: unknown) => error === reason);
  // A cancelled readiness probe is not "not ready": the reason comes through.
  await assert.rejects(access.validatorApp("bank-a").ready(), (error: unknown) => error === reason);
});

test("the global fetch is used when none is given", () => {
  const access = createNodeAccess({ endpoints: () => [], svUnit: "global" });
  assert.equal(typeof access.ledger("bank-a", actor).ready, "function");
});
