import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerRight } from "@sandtable/model";
import { accessWith, bodyOf, claimsOf, fixture, replay } from "../test-support.ts";
import { rightFromWire, rightToWire } from "./users.ts";

const admin = { userId: "ledger-api-user" };

test("parties() reads every page, following nextPageToken", async () => {
  const fake = replay(fixture("ledger/parties-page-1"), fixture("ledger/parties-page-2"));
  const parties = await accessWith(fake.fetch).ledger("bank-a", admin).parties();
  const expected = [
    ...bodyOf<{ partyDetails: { party: string; isLocal: boolean }[] }>("ledger/parties-page-1").partyDetails,
    ...bodyOf<{ partyDetails: { party: string; isLocal: boolean }[] }>("ledger/parties-page-2").partyDetails,
  ];
  assert.deepEqual(
    parties,
    expected.map((details) => ({ party: details.party, local: details.isLocal })),
  );
  assert.equal(fake.seen[0]?.url.searchParams.get("pageToken"), null);
  assert.equal(fake.seen[1]?.url.searchParams.get("pageToken"), "cGFnZS0y");
});

test("parties() stops on a page token that repeats, instead of looping", async () => {
  const page = fixture("ledger/parties-page-1");
  const fake = replay(page, page);
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", admin).parties(), { reason: "protocol" });
});

test("allocateParty() sends the hint, synchronizer, and user, and returns the allocated id", async () => {
  const exchange = fixture("ledger/allocate-party");
  const fake = replay(exchange);
  const sync = (exchange.request.body as { synchronizerId: string }).synchronizerId;
  const party = await accessWith(fake.fetch).ledger("bank-a", admin).allocateParty({ hint: "alice", synchronizerId: sync, grantActAsTo: "alice-app" });
  assert.equal(party, bodyOf<{ partyDetails: { party: string } }>("ledger/allocate-party").partyDetails.party);
  assert.deepEqual(fake.seen[0]?.body, exchange.request.body);
});

test("allocateParty() leaves out what is not given", async () => {
  const fake = replay(fixture("ledger/allocate-party"));
  await accessWith(fake.fetch).ledger("bank-a", admin).allocateParty({ hint: "alice" });
  assert.deepEqual(fake.seen[0]?.body, { partyIdHint: "alice", identityProviderId: "" });
});

test("users() returns ids and primary parties, with an empty primary party as null", async () => {
  const fake = replay(fixture("ledger/users"));
  const users = await accessWith(fake.fetch).ledger("bank-a", admin).users();
  const bankA = bodyOf<{ users: { id: string; primaryParty: string }[] }>("ledger/users").users[1];
  assert.deepEqual(users, [
    { id: "ledger-api-user", primaryParty: null },
    { id: "bank-a", primaryParty: bankA?.primaryParty },
    { id: "st-reader", primaryParty: null },
  ]);
});

test("createUser() sends the user and its rights in the wire shape the spike used", async () => {
  const exchange = fixture("ledger/create-user");
  const fake = replay(exchange);
  assert.deepEqual(
    await accessWith(fake.fetch)
      .ledger("bank-a", admin)
      .createUser({ id: "st-reader", rights: [{ kind: "readAsAnyParty" }] }),
    { created: true },
  );
  assert.deepEqual(fake.seen[0]?.body, exchange.request.body);
});

test("createUser() for a user that exists reports created: false", async () => {
  const fake = replay(fixture("ledger/create-user-exists"));
  assert.deepEqual(
    await accessWith(fake.fetch)
      .ledger("bank-a", admin)
      .createUser({ id: "st-reader", rights: [{ kind: "readAsAnyParty" }] }),
    { created: false },
  );
});

test("createUser() sends a primary party when given", async () => {
  const fake = replay(fixture("ledger/create-user"));
  await accessWith(fake.fetch)
    .ledger("bank-a", admin)
    .createUser({ id: "alice-app", primaryParty: "alice::1220ab", rights: [{ kind: "actAs", party: "alice::1220ab" }] });
  assert.deepEqual(fake.seen[0]?.body, {
    user: { id: "alice-app", identityProviderId: "", primaryParty: "alice::1220ab" },
    rights: [{ kind: { CanActAs: { value: { party: "alice::1220ab" } } } }],
  });
});

test("rights() decodes every right kind and leaves out Empty", async () => {
  const fake = replay(fixture("ledger/rights"));
  const rights = await accessWith(fake.fetch).ledger("bank-a", admin).rights("bank-a");
  assert.equal(fake.seen[0]?.url.pathname, "/v2/users/bank-a/rights");
  assert.deepEqual(
    rights.map((right) => right.kind),
    ["actAs", "readAs", "executeAs", "readAsAnyParty", "actAsAnyParty", "executeAsAnyParty", "participantAdmin", "identityProviderAdmin"],
  );
  assert.ok(rights[0] && "party" in rights[0] && rights[0].party.startsWith("st-banka-1::"));
});

test("rights() of a user that does not exist is not-found", async () => {
  const fake = replay(fixture("ledger/user-not-found"));
  await assert.rejects(accessWith(fake.fetch).ledger("bank-a", admin).rights("nobody"), { reason: "not-found", code: "USER_NOT_FOUND" });
});

test("deleteUser() sends DELETE /v2/users/<id>; a user that does not exist is not-found", async () => {
  const fake = replay(fixture("ledger/delete-user"), fixture("ledger/delete-user-not-found"));
  const ledger = accessWith(fake.fetch).ledger("bank-a", admin);
  await ledger.deleteUser("alice-app");
  await assert.rejects(ledger.deleteUser("nobody"), { reason: "not-found", code: "USER_NOT_FOUND" });
  assert.deepEqual(
    fake.seen.map((seen) => [seen.method, seen.url.pathname, seen.body]),
    [
      ["DELETE", "/v2/users/alice-app", null],
      ["DELETE", "/v2/users/nobody", null],
    ],
  );
});

test("deleteUser() accepts an empty body as well as the documented empty object", async () => {
  const fake = replay({ request: { method: "DELETE", path: "/v2/users/a%7Cb" }, response: { status: 200, body: "" } });
  await accessWith(fake.fetch).ledger("bank-a", admin).deleteUser("a|b");
  assert.equal(fake.seen[0]?.url.pathname, "/v2/users/a%7Cb");
});

test("setPrimaryParty() patches the user with an update mask naming primary_party", async () => {
  const exchange = fixture("ledger/set-primary-party");
  const fake = replay(exchange);
  const party = (exchange.request.body as { user: { primaryParty: string } }).user.primaryParty;
  await accessWith(fake.fetch).ledger("bank-a", admin).setPrimaryParty("alice-app", party);
  assert.deepEqual(
    fake.seen.map((seen) => [seen.method, seen.url.pathname, seen.body]),
    [["PATCH", "/v2/users/alice-app", exchange.request.body]],
  );
});

test("a user id is escaped in the path", async () => {
  const fake = replay({ request: { method: "GET", path: "/v2/users/a%7Cb/rights" }, response: { status: 200, body: { rights: [] } } });
  assert.deepEqual(await accessWith(fake.fetch).ledger("bank-a", admin).rights("a|b"), []);
});

test("grantRights() posts and revokeRights() patches the same body", async () => {
  const grant = fixture("ledger/grant-rights");
  const revoke = fixture("ledger/revoke-rights");
  const fake = replay(grant, revoke);
  const ledger = accessWith(fake.fetch).ledger("bank-a", admin);
  const party = ((grant.request.body as { rights: { kind: { CanActAs: { value: { party: string } } } }[] }).rights[0]?.kind.CanActAs.value.party ??
    "") as string;
  await ledger.grantRights("alice-app", [{ kind: "actAs", party }]);
  await ledger.revokeRights("alice-app", [{ kind: "actAs", party }]);
  assert.deepEqual(
    fake.seen.map((seen) => [seen.method, seen.url.pathname, seen.body]),
    [
      ["POST", "/v2/users/alice-app/rights", grant.request.body],
      ["PATCH", "/v2/users/alice-app/rights", revoke.request.body],
    ],
  );
});

test("every right survives the trip to the wire and back", () => {
  const all: LedgerRight[] = [
    { kind: "actAs", party: "p::1" },
    { kind: "readAs", party: "p::1" },
    { kind: "executeAs", party: "p::1" },
    { kind: "actAsAnyParty" },
    { kind: "readAsAnyParty" },
    { kind: "executeAsAnyParty" },
    { kind: "participantAdmin" },
    { kind: "identityProviderAdmin" },
  ];
  for (const right of all) assert.deepEqual(rightFromWire(rightToWire(right), "test"), right);
  assert.deepEqual(rightToWire({ kind: "readAsAnyParty" }), { kind: { CanReadAsAnyParty: { value: {} } } });
});

test("an unknown right kind is a protocol error, not left out", () => {
  assert.throws(() => rightFromWire({ kind: { CanDoAnything: { value: {} } } }, "GET /v2/users/x/rights"), { reason: "protocol" });
});

test("every request carries the actor's token: the user the caller named, not a default", async () => {
  const fake = replay(fixture("ledger/users"));
  await accessWith(fake.fetch).ledger("bank-a", { userId: "alice-app" }).users();
  assert.equal(claimsOf(fake.seen[0]?.headers.get("authorization") ?? null).sub, "alice-app");
});
