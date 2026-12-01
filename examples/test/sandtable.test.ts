// Tests for the client module, examples/template/ui/sandtable.js, against a stub gateway. The JSON
// Ledger API answers are the fixtures packages/canton-client replays in its own tests, and the
// requests are compared with what packages/canton-client sends for the same call, so the module
// speaks the API the way Sandtable does.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { createNodeAccess } from "@sandtable/canton-client";
import { connect, SandtableError, type Sandtable } from "../template/ui/sandtable.js";

const ALICE = "alice::12206bc0f7d3b4779013b9cb9a4ab124650297668ade209437e4881091cf950bdcbf";
const BOB = "bob::1220cb20211c7ce665f5bcd822caaa8bbaca382e04e4ce6259662fae5bc5e3f9e509";
const ISSUER = "issuer::12206bc0f7d3b4779013b9cb9a4ab124650297668ade209437e4881091cf950bdcbf";
const GATEWAY = "http://127.0.0.1:47011";

const APP_JSON = {
  version: 1,
  app: { id: "hello", title: "Hello, Canton" },
  network: "demo",
  units: [
    { id: "bank-a", parties: { alice: ALICE, issuer: ISSUER } },
    { id: "bank-b", parties: { bob: BOB } },
  ],
  users: [
    { id: "alice-app", unit: "bank-a", primaryParty: "alice", actAs: ["alice"], readAs: [] },
    { id: "issuer-app", unit: "bank-a", primaryParty: "issuer", actAs: ["issuer"], readAs: ["alice"] },
    { id: "bob-app", unit: "bank-b", primaryParty: "bob", actAs: ["bob"], readAs: [] },
  ],
};

interface Exchange {
  response: { status: number; contentType?: string | null; body: unknown };
}

// A JSON Ledger API exchange that packages/canton-client replays in its tests.
function fixture(name: string): Exchange {
  return JSON.parse(readFileSync(new URL(`../../packages/canton-client/src/testdata/ledger/${name}.json`, import.meta.url), "utf8")) as Exchange;
}

interface Seen {
  method: string;
  path: string;
  body: unknown;
}

type Answer = { status: number; body: unknown; contentType?: string } | Error;

// The gateway: app.json, and answers for ledger paths in the order given, by method and path.
function gateway(answers: Record<string, Answer[]> = {}, appJson: unknown = APP_JSON) {
  const seen: Seen[] = [];
  const queues = new Map(Object.entries(answers).map(([key, list]) => [key, [...list]]));
  const fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    seen.push({ method, path: `${url.pathname}${url.search}`, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    if (method === "GET" && url.pathname === "/sandtable/app.json") return json(200, appJson);
    const next = queues.get(`${method} ${url.pathname}`)?.shift();
    if (next === undefined) return json(404, { error: { code: "test", message: `the test gives no answer for ${method} ${url.pathname}` } });
    if (next instanceof Error) throw next;
    return respond(next.status, next.body, next.contentType);
  };
  return { fetch, seen, ledger: (path: string) => seen.filter((request) => request.path.startsWith("/sandtable/ledger/") && request.path.endsWith(path)) };
}

function json(status: number, body: unknown): Response {
  return respond(status, body);
}

function respond(status: number, body: unknown, contentType = "application/json"): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": contentType } });
}

const fromFixture = (name: string): Answer => {
  const { status, body, contentType } = fixture(name).response;
  return contentType ? { status, body, contentType } : { status, body };
};

const LEDGER_A = "/sandtable/ledger/bank-a/alice-app";

async function connected(answers: Record<string, Answer[]> = {}): Promise<{ sandtable: Sandtable; stub: ReturnType<typeof gateway> }> {
  const stub = gateway(answers);
  return { sandtable: await connect({ base: GATEWAY, fetch: stub.fetch }), stub };
}

async function rejects(promise: Promise<unknown>, check: { status?: number; code?: string | null; message: RegExp }): Promise<SandtableError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof SandtableError, `a SandtableError, got ${String(error)}`);
    if (check.status !== undefined) assert.equal(error.status, check.status);
    if (check.code !== undefined) assert.equal(error.code, check.code);
    assert.match(error.message, check.message);
    return error;
  }
  assert.fail("expected the call to fail");
}

// What packages/canton-client sends for a call: its NodeAccess, against a fetch that records the
// request and answers with a fixture.
async function cantonClientRequest(answer: Exchange, call: (ledger: ReturnType<ReturnType<typeof createNodeAccess>["ledger"]>) => Promise<unknown>) {
  const sent: Seen[] = [];
  const access = createNodeAccess({
    endpoints: () => [{ name: "json-api", address: "http://127.0.0.1:21175", protocol: "http", auth: "token" }],
    svUnit: "global",
    fetch: async (input, init) => {
      const url = new URL(input);
      sent.push({ method: init.method ?? "GET", path: `${url.pathname}${url.search}`, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
      return respond(answer.response.status, answer.response.body);
    },
  });
  await call(access.ledger("bank-a", { userId: "alice-app" }));
  const [request] = sent;
  assert.ok(request, "canton-client sent a request");
  return request;
}

describe("connect", () => {
  test("reads app.json from the gateway on the page's origin", async () => {
    const { sandtable, stub } = await connected();
    assert.deepEqual(stub.seen[0], { method: "GET", path: "/sandtable/app.json", body: null });
    assert.equal(sandtable.app.id, "hello");
    assert.equal(sandtable.app.title, "Hello, Canton");
    assert.equal(sandtable.network, "demo");
    assert.deepEqual(
      sandtable.units.map((unit) => unit.id),
      ["bank-a", "bank-b"],
    );
    assert.equal(sandtable.users.length, 3);
  });

  test("uses the app's id when it has no title", async () => {
    const stub = gateway({}, { ...APP_JSON, app: { id: "hello" } });
    const sandtable = await connect({ base: GATEWAY, fetch: stub.fetch });
    assert.equal(sandtable.app.title, "hello");
  });

  test("a page not served by the gateway is told where to open it", async () => {
    const fetch = async () => respond(404, "<html>Not found</html>", "text/html");
    await rejects(connect({ base: GATEWAY, fetch }), { status: 404, message: /not served by Sandtable's app gateway.*sandtable open/ });
    const html = async () => respond(200, "<!doctype html><html></html>", "text/html");
    await rejects(connect({ base: GATEWAY, fetch: html }), { status: 200, message: /did not answer JSON.*sandtable open/ });
  });

  test("passes on the gateway's refusal of an example not approved yet", async () => {
    const message = "This example has not been approved yet. Review it in Sandtable's Apps screen, or with `sandtable open`.";
    const fetch = async () => json(403, { error: { code: "not-approved", message } });
    const error = await rejects(connect({ base: GATEWAY, fetch }), { status: 403, code: "not-approved", message: /has not been approved yet/ });
    assert.equal(error.message, `GET /sandtable/app.json: ${message}`);
  });

  test("says when the gateway cannot be reached", async () => {
    const fetch = async () => {
      throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:47011") });
    };
    await rejects(connect({ base: GATEWAY, fetch }), { status: 0, code: "UNREACHABLE", message: /ECONNREFUSED.*sandtable open/ });
  });

  test("refuses an app.json of another version, or of another shape", async () => {
    const newer = gateway({}, { ...APP_JSON, version: 2 });
    await rejects(connect({ base: GATEWAY, fetch: newer.fetch }), { message: /app.json is version 2, and this sandtable.js reads version 1/ });
    const broken = gateway({}, { ...APP_JSON, users: [{ id: "alice-app", primaryParty: null, actAs: [], readAs: [] }] });
    await rejects(connect({ base: GATEWAY, fetch: broken.fetch }), { code: "PROTOCOL", message: /users\[0\]\.unit: expected a string/ });
  });
});

describe("parties and users", () => {
  test("party() finds an alias on whichever unit hosts it, and alias() goes back", async () => {
    const { sandtable } = await connected();
    assert.equal(sandtable.party("alice"), ALICE);
    assert.equal(sandtable.party("bob"), BOB);
    assert.equal(sandtable.party("bob", "bank-b"), BOB);
    assert.equal(sandtable.alias(BOB), "bob");
    assert.equal(sandtable.alias("carol::1220"), null);
    assert.throws(() => sandtable.party("carol"), /No party has the alias "carol".*Known aliases: alice, issuer, bob.*wait for the plan to finish/);
    assert.throws(() => sandtable.party("bob", "bank-a"), /No party has the alias "bob" on bank-a/);
    assert.throws(() => sandtable.party("bob", "bank-z"), /does not reach unit "bank-z". It reaches bank-a, bank-b/);
  });

  test("as() acts as a declared user on its unit, with its rights as party ids", async () => {
    const { sandtable } = await connected();
    const issuer = sandtable.as("issuer-app");
    assert.equal(issuer.user, "issuer-app");
    assert.equal(issuer.unit, "bank-a");
    assert.equal(issuer.party, ISSUER);
    assert.deepEqual(issuer.actAs, [ISSUER]);
    assert.deepEqual(issuer.readAs, [ALICE]);
    assert.throws(() => sandtable.as("carol-app"), /may not act as "carol-app". It may act as alice-app, issuer-app, bob-app/);
    assert.throws(() => sandtable.as("alice-app", "bank-b"), /may not act as "alice-app" on bank-b/);
  });

  test("a user seeded on two units needs the unit named", async () => {
    const twice = {
      ...APP_JSON,
      users: [
        { id: "ops", unit: "bank-a", primaryParty: "alice", actAs: ["alice"], readAs: [] },
        { id: "ops", unit: "bank-b", primaryParty: "bob", actAs: ["bob"], readAs: [] },
      ],
    };
    const stub = gateway({}, twice);
    const sandtable = await connect({ base: GATEWAY, fetch: stub.fetch });
    assert.throws(() => sandtable.as("ops"), /"ops" is seeded on bank-a, bank-b. Name the unit: sandtable.as\("ops", "bank-a"\)/);
    assert.equal(sandtable.as("ops", "bank-b").party, BOB);
  });

  test("a right that names a party not allocated yet says to wait for the seed", async () => {
    const early = { ...APP_JSON, units: [{ id: "bank-a", parties: {} }] };
    const stub = gateway({}, early);
    const sandtable = await connect({ base: GATEWAY, fetch: stub.fetch });
    assert.throws(() => sandtable.as("alice-app"), /No party has the alias "alice" on bank-a. None is allocated yet.*wait for the plan to finish/);
  });
});

describe("ledger calls", () => {
  test("go to the gateway's path for the unit and user", async () => {
    const { sandtable, stub } = await connected({ "GET /sandtable/ledger/bank-a/alice-app/v2/state/ledger-end": [fromFixture("ledger-end")] });
    assert.equal(await sandtable.as("alice-app").ledgerEnd(), 331);
    assert.deepEqual(stub.seen[1], { method: "GET", path: `${LEDGER_A}/v2/state/ledger-end`, body: null });
  });

  test("ledgerEnd is 0 for an empty ledger, which answers no offset", async () => {
    const { sandtable } = await connected({ "GET /sandtable/ledger/bank-a/alice-app/v2/state/ledger-end": [{ status: 200, body: {} }] });
    assert.equal(await sandtable.as("alice-app").ledgerEnd(), 0);
  });

  test("ledgerEnd sends what canton-client sends", async () => {
    const theirs = await cantonClientRequest(fixture("ledger-end"), (ledger) => ledger.ledgerEnd([]));
    const { sandtable, stub } = await connected({ "GET /sandtable/ledger/bank-a/alice-app/v2/state/ledger-end": [fromFixture("ledger-end")] });
    await sandtable.as("alice-app").ledgerEnd();
    assert.deepEqual(stub.ledger("/v2/state/ledger-end")[0], { ...theirs, path: `${LEDGER_A}${theirs.path}` });
  });

  test("get, post, and request take paths of the JSON Ledger API", async () => {
    const rights = { rights: [{ kind: { CanActAs: { value: { party: ALICE } } } }] };
    const { sandtable, stub } = await connected({
      "GET /sandtable/ledger/bank-a/alice-app/v2/users/alice-app/rights": [{ status: 200, body: rights }],
      "POST /sandtable/ledger/bank-a/alice-app/v2/updates/update-by-id": [{ status: 200, body: { update: {} } }],
      "GET /sandtable/ledger/bank-a/alice-app/readyz": [{ status: 200, body: "ok", contentType: "text/plain" }],
      "DELETE /sandtable/ledger/bank-a/alice-app/v2/users/x": [{ status: 200, body: "" }],
    });
    const alice = sandtable.as("alice-app");
    assert.deepEqual(await alice.get("/v2/users/alice-app/rights"), rights);
    assert.deepEqual(await alice.post("v2/updates/update-by-id", { updateId: "u" }), { update: {} });
    assert.equal(await alice.get("/readyz"), "ok");
    assert.equal(await alice.request("DELETE", "/v2/users/x"), null);
    assert.deepEqual(stub.seen[2], { method: "POST", path: `${LEDGER_A}/v2/updates/update-by-id`, body: { updateId: "u" } });
    for (const path of ["http://elsewhere/v2/parties", "//elsewhere/v2/parties", "/v2/../../sandtable/app.json"]) {
      await rejects(alice.get(path), { message: /is not a path of the JSON Ledger API/ });
    }
  });

  test("a query string is kept, and unit and user are encoded", async () => {
    const stub = gateway(
      { "GET /sandtable/ledger/bank-a/ops%20team/v2/parties": [{ status: 200, body: { partyDetails: [] } }] },
      { ...APP_JSON, users: [{ id: "ops team", unit: "bank-a", primaryParty: null, actAs: [], readAs: [] }] },
    );
    const sandtable = await connect({ base: `${GATEWAY}/`, fetch: stub.fetch });
    await sandtable.as("ops team").get("/v2/parties?pageToken=abc");
    assert.equal(stub.seen[1]?.path, "/sandtable/ledger/bank-a/ops%20team/v2/parties?pageToken=abc");
  });
});

describe("active contracts", () => {
  const PAGE = "POST /sandtable/ledger/bank-a/alice-app/v2/state/active-contracts-page";
  const END = "GET /sandtable/ledger/bank-a/alice-app/v2/state/ledger-end";

  test("reads every page at the ledger end and keeps only active contracts", async () => {
    const { sandtable, stub } = await connected({
      [END]: [fromFixture("ledger-end")],
      [PAGE]: [fromFixture("active-contracts-page"), fromFixture("active-contracts-last-page")],
    });
    const contracts = await sandtable.as("alice-app").activeContracts();
    assert.equal(contracts.length, 2);
    const [first, second] = contracts;
    assert.deepEqual(first, {
      contractId: "00b3f2e0ac6d3f9967321866072ce2e3995127b8034f7c9f926366188f87f62f5fca101218eb0fd70833665942d316d0d70d7ae9abd01a43af6d7ccfe73d2238b8c0bea7",
      templateId: "a6c49435c39c7d5b8719d0d7be30633fb1299cd88906dc44478da7edd5442810:Splice.Amulet:Amulet",
      template: "Splice.Amulet:Amulet",
      packageName: "splice-amulet",
      payload: {
        dso: "DSO::1220ffea6ae4973038b17fc2a818b64008a2f9e3e35eb1799e56581b759e750e8892",
        owner: "st-banka-1::12206bc0f7d3b4779013b9cb9a4ab124650297668ade209437e4881091cf950bdcbf",
        amount: { initialAmount: "100.0000000000", createdAt: { number: "12" }, ratePerRound: { rate: "0.0000190259" } },
      },
      signatories: [
        "DSO::1220ffea6ae4973038b17fc2a818b64008a2f9e3e35eb1799e56581b759e750e8892",
        "st-banka-1::12206bc0f7d3b4779013b9cb9a4ab124650297668ade209437e4881091cf950bdcbf",
      ],
      observers: [],
      createdAt: "2026-11-30T18:36:36.812233Z",
      offset: 324,
      synchronizerId: "global-domain::1220e1aeb19d572de5facd4f944bfc7daf63fc3b700b97db53f6cb824210b9cffa49",
    });
    assert.equal(second?.template, "Splice.Wallet.TransferOffer:TransferOffer");
    const pages = stub.ledger("/v2/state/active-contracts-page");
    assert.equal(pages.length, 2);
    const [one, two] = pages.map((page) => page.body as Record<string, unknown>);
    assert.equal(one?.activeAtOffset, 331);
    assert.equal(one?.pageToken, undefined);
    assert.equal(two?.activeAtOffset, 331, "every page of one snapshot is read at the same offset");
    assert.equal(two?.pageToken, "YWNzLTI=");
    assert.deepEqual(two?.eventFormat, one?.eventFormat);
  });

  test("without templates, sends what canton-client sends", async () => {
    const theirs = await cantonClientRequest(fixture("active-contracts-last-page"), (ledger) =>
      ledger.activeContracts({ atOffset: 331, filter: { kind: "parties", parties: [ALICE] }, pageSize: 200, pageToken: null }),
    );
    const { sandtable, stub } = await connected({ [END]: [fromFixture("ledger-end")], [PAGE]: [fromFixture("active-contracts-last-page")] });
    await sandtable.as("alice-app").activeContracts();
    assert.deepEqual(stub.ledger("/v2/state/active-contracts-page")[0], { ...theirs, path: `${LEDGER_A}${theirs.path}` });
  });

  test("filters by template ids by package name, for every party the user acts or reads as", async () => {
    const answers = {
      "GET /sandtable/ledger/bank-a/issuer-app/v2/state/ledger-end": [fromFixture("ledger-end")],
      "POST /sandtable/ledger/bank-a/issuer-app/v2/state/active-contracts-page": [fromFixture("active-contracts-last-page")],
    };
    const { sandtable, stub } = await connected(answers);
    assert.deepEqual(
      await sandtable.as("issuer-app").activeContracts({ templateIds: ["#sandtable-hello:Hello:Token", "#sandtable-hello:Hello:TransferOffer"] }),
      [],
    );
    const body = stub.ledger("/v2/state/active-contracts-page")[0]?.body as { eventFormat: unknown };
    // TemplateFilter as the JSON Ledger API's OpenAPI document gives it: { value: { templateId, includeCreatedEventBlob } }.
    const byTemplate = {
      cumulative: ["#sandtable-hello:Hello:Token", "#sandtable-hello:Hello:TransferOffer"].map((templateId) => ({
        identifierFilter: { TemplateFilter: { value: { templateId, includeCreatedEventBlob: false } } },
      })),
    };
    assert.deepEqual(body.eventFormat, { filtersByParty: { [ISSUER]: byTemplate, [ALICE]: byTemplate }, verbose: false });
  });

  test("a page token that repeats is reported, not followed", async () => {
    const loop = { status: 200, body: { activeContracts: [], activeAtOffset: 331, nextPageToken: "same" } };
    const { sandtable } = await connected({ [END]: [fromFixture("ledger-end")], [PAGE]: [loop, loop] });
    await rejects(sandtable.as("alice-app").activeContracts(), { message: /the next page token repeats/ });
  });
});

describe("commands", () => {
  const SUBMIT = "POST /sandtable/ledger/bank-a/alice-app/v2/commands/submit-and-wait-for-transaction";
  const THING = "#app:App:Thing";

  test("create acts as the primary party and answers the new contract id", async () => {
    const { sandtable, stub } = await connected({ [SUBMIT]: [fromFixture("submit")] });
    const created = await sandtable.as("alice-app").create(THING, { owner: ALICE, n: "0" });
    assert.equal(
      created.contractId,
      "00f20cd933aa386753ebfd96516a988c64f0bbe63982dcc7f983f00b1bccd43559ca10127772515095a720afb38cfee15e7ae997d52696e1009b133090da09d7bf9fb018",
    );
    assert.equal(created.updateId, "122060222cc32e6f305a9f37ebbc2b435962b325ed513a97fff4b65a184a15e202ff");
    assert.equal(created.offset, 345);
    const body = stub.ledger("/v2/commands/submit-and-wait-for-transaction")[0]?.body as { commands: { commandId: string; actAs: string[] } };
    assert.deepEqual(body.commands.actAs, [ALICE]);
    assert.match(body.commands.commandId, /^hello-/);
  });

  test("create sends what canton-client sends", async () => {
    const theirs = await cantonClientRequest(fixture("submit"), (ledger) =>
      ledger.submit({
        actAs: [ALICE],
        readAs: [],
        commandId: "c-1",
        synchronizerId: null,
        commands: [{ kind: "create", templateId: THING, arguments: { owner: ALICE, n: "0" } }],
      }),
    );
    const { sandtable, stub } = await connected({ [SUBMIT]: [fromFixture("submit")] });
    await sandtable.as("alice-app").create(THING, { owner: ALICE, n: "0" }, { commandId: "c-1" });
    assert.deepEqual(stub.ledger("/v2/commands/submit-and-wait-for-transaction")[0], { ...theirs, path: `${LEDGER_A}${theirs.path}` });
  });

  test("exercise sends what canton-client sends, and answers the choice's result", async () => {
    const contractId =
      "00fcce7b46118ec3445435bdac26002f5950af751eb6ed5638636a0a3f2c6a32f8ca1012f9676bcb3f218291c8fa02edbfd93414b6418a0dfadc6a7353598cfa6e633374";
    const tree = fixture("update-tree").response.body as { update: { Transaction: { value: { events: Record<string, Record<string, unknown>>[] } } } };
    const transaction = structuredClone(tree.update.Transaction.value);
    const root = transaction.events[0]?.ExercisedEvent;
    assert.ok(root);
    root.exerciseResult = "00new";
    const answer = { status: 200, body: { transaction } };
    const theirs = await cantonClientRequest({ response: answer }, (ledger) =>
      ledger.submit({
        actAs: [ALICE],
        readAs: [],
        commandId: "c-2",
        synchronizerId: null,
        commands: [{ kind: "exercise", templateId: THING, contractId, choice: "Root", argument: {} }],
      }),
    );
    const { sandtable, stub } = await connected({ [SUBMIT]: [answer] });
    const result = await sandtable.as("alice-app").exercise(THING, contractId, "Root", {}, { commandId: "c-2" });
    assert.deepEqual(stub.ledger("/v2/commands/submit-and-wait-for-transaction")[0], { ...theirs, path: `${LEDGER_A}${theirs.path}` });
    assert.equal(result.exerciseResult, "00new");
    assert.equal(result.offset, 340);
  });

  test("exercise defaults the choice argument to {}, and readAs to the user's read-only parties", async () => {
    const { sandtable, stub } = await connected({
      "POST /sandtable/ledger/bank-a/issuer-app/v2/commands/submit-and-wait-for-transaction": [fromFixture("submit")],
    });
    await sandtable.as("issuer-app").exercise(THING, "00c", "Archive");
    const body = stub.ledger("/v2/commands/submit-and-wait-for-transaction")[0]?.body as {
      commands: { commands: Record<string, Record<string, unknown>>[]; actAs: string[]; readAs: string[]; userId: string };
    };
    assert.deepEqual(body.commands.commands[0]?.ExerciseCommand?.choiceArgument, {});
    assert.deepEqual(body.commands.actAs, [ISSUER]);
    assert.deepEqual(body.commands.readAs, [ALICE]);
    assert.equal(body.commands.userId, "issuer-app");
  });

  test("acts as the only party a user without a primary party may act as, and asks when there are several", async () => {
    const users = [
      { id: "one", unit: "bank-a", primaryParty: null, actAs: ["alice"], readAs: [] },
      { id: "two", unit: "bank-a", primaryParty: null, actAs: ["alice", "issuer"], readAs: [] },
      { id: "none", unit: "bank-a", primaryParty: null, actAs: [], readAs: ["alice"] },
    ];
    const stub = gateway({ "POST /sandtable/ledger/bank-a/one/v2/commands/submit-and-wait-for-transaction": [fromFixture("submit")] }, { ...APP_JSON, users });
    const sandtable = await connect({ base: GATEWAY, fetch: stub.fetch });
    await sandtable.as("one").create(THING, {});
    const sent = stub.seen[1]?.body as { commands: { actAs: string[] } } | undefined;
    assert.deepEqual(sent?.commands.actAs, [ALICE]);
    await rejects(sandtable.as("two").create(THING, {}), { message: /two has no primary party and may act as 2 parties. Pass the one to act as/ });
    await rejects(sandtable.as("none").create(THING, {}), {
      message: /none may not act as any party on bank-a. Give it an actAs right in sandtable.json, under seed.users/,
    });
  });

  test("a contract that is gone says to read the active contracts again", async () => {
    const { sandtable } = await connected({ [SUBMIT]: [fromFixture("submit-contract-not-found")] });
    const error = await rejects(sandtable.as("alice-app").exercise(THING, "00fc", "Root"), {
      status: 404,
      code: "CONTRACT_NOT_FOUND",
      message: /as alice-app on bank-a answered 404 CONTRACT_NOT_FOUND: Contract could not be found.*Read the active contracts again/,
    });
    assert.equal((error.details as { grpcCodeValue: number }).grpcCodeValue, 5);
  });
});

describe("errors say what to do", () => {
  const PARTIES = "GET /sandtable/ledger/bank-a/alice-app/v2/parties";

  test("a missing right points at seed.users", async () => {
    const { sandtable } = await connected({ [PARTIES]: [fromFixture("permission-denied")] });
    await rejects(sandtable.as("alice-app").get("/v2/parties"), { status: 403, message: /alice-app lacks a right this call needs.*seed.users/ });
  });

  test("a refused token says the user may not be seeded yet", async () => {
    const { sandtable } = await connected({ [PARTIES]: [fromFixture("unauthenticated")] });
    await rejects(sandtable.as("alice-app").get("/v2/parties"), { status: 401, message: /did not accept alice-app's token.*seeds bank-a/ });
  });

  test("a node that cannot serve says to look at the network", async () => {
    const { sandtable } = await connected({ [PARTIES]: [fromFixture("unavailable"), { status: 502, body: "Bad Gateway", contentType: "text/plain" }] });
    const alice = sandtable.as("alice-app");
    await rejects(alice.get("/v2/parties"), { status: 503, code: "SERVICE_NOT_RUNNING", message: /bank-a cannot serve the request now.*Network screen/ });
    await rejects(alice.get("/v2/parties"), { status: 502, code: null, message: /answered 502: Bad Gateway. bank-a cannot serve the request now/ });
  });

  test("a body the API cannot read says so", async () => {
    const { sandtable } = await connected({ [PARTIES]: [{ status: 400, body: "Invalid value for: body", contentType: "text/plain" }] });
    await rejects(sandtable.as("alice-app").get("/v2/parties"), { status: 400, message: /Invalid value for: body. The request does not have the shape/ });
  });

  test("the gateway's refusal is passed on", async () => {
    const refusal = { status: 404, body: { error: { code: "unit-not-reached", message: "This app does not reach bank-z." } } };
    const { sandtable } = await connected({ [PARTIES]: [refusal] });
    await rejects(sandtable.as("alice-app").get("/v2/parties"), {
      status: 404,
      code: "unit-not-reached",
      message: /^GET \/v2\/parties: This app does not reach bank-z.$/,
    });
  });

  test("a request with no answer in time is a timeout", async () => {
    const stub = gateway();
    const fetch = (input: string, init: RequestInit): Promise<Response> => {
      if (input.endsWith("/sandtable/app.json")) return stub.fetch(input, init);
      return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
    };
    const sandtable = await connect({ base: GATEWAY, fetch, timeoutMs: 20 });
    await rejects(sandtable.as("alice-app").ledgerEnd(), { status: 0, code: "TIMEOUT", message: /no answer within 20 ms/ });
  });

  test("an answer of another shape is a protocol error", async () => {
    const { sandtable } = await connected({ "GET /sandtable/ledger/bank-a/alice-app/v2/state/ledger-end": [{ status: 200, body: { offset: "soon" } }] });
    await rejects(sandtable.as("alice-app").ledgerEnd(), { code: "PROTOCOL", message: /offset: expected an integer/ });
  });
});
