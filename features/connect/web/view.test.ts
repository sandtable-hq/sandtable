import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import type { Env, EnvUnit } from "@sandtable/model";
import {
  OTHER_USER,
  appOfUnit,
  appPartyRows,
  chosenUser,
  curlSnippet,
  defaultChoice,
  downloads,
  endpointLabel,
  endpointValues,
  grpcSnippet,
  hostAndPort,
  kindLabel,
  ledgerEndpoints,
  orderedUnits,
  parseEnv,
  parseSelection,
  partyRows,
  partyValues,
  projectCommands,
  resolveSelection,
  selectionPath,
  snippet,
  tokenChoices,
  typescriptSnippet,
  unitGroups,
  userProblem,
} from "./view.ts";

const bankA: EnvUnit = {
  id: "bank-a",
  kind: "validator",
  endpoints: [
    { name: "ledger-api", address: "127.0.0.1:20101", protocol: "grpc", auth: "token" },
    { name: "admin-api", address: "127.0.0.1:20102", protocol: "grpc", auth: "none" },
    { name: "json-api", address: "http://127.0.0.1:20175", protocol: "http", auth: "token" },
  ],
  parties: { bob: "bob::1220bb", alice: "alice::1220aa" },
  users: ["alice-app", "ops"],
  adminToken: "eyJ.admin",
};
const sv: EnvUnit = {
  id: "global",
  kind: "sv",
  endpoints: [{ name: "scan-api", address: "http://127.0.0.1:20012", protocol: "http", auth: "none" }],
  parties: {},
  users: [],
  adminToken: "eyJ.admin",
};
const env: Env = { version: 1, network: "demo", audience: "https://canton.network.global", units: [sv, bankA], apps: [] };

test("the env is checked against the contract the screen was written for", () => {
  assert.deepEqual(parseEnv(env), env);
  assert.throws(() => parseEnv({ network: "demo", audience: "a", units: [] }), /not version 1 of the connection contract/);
});

test("validators come first, then the super validator, and each says what it is", () => {
  assert.deepEqual(
    orderedUnits(env).map((unit) => unit.id),
    ["bank-a", "global"],
  );
  assert.equal(kindLabel("sv"), "Super validator");
  assert.equal(kindLabel("validator"), "Validator");
  assert.equal(endpointLabel("json-api"), "JSON Ledger API");
  assert.equal(endpointLabel("ledger-api"), "gRPC Ledger API");
  assert.equal(endpointLabel("something-new"), "something-new");
  assert.equal(endpointLabel("toString"), "toString", "object keys are not labels");
});

test("parties are listed by alias, and the Ledger API endpoints are found by name", () => {
  assert.deepEqual(partyRows(bankA), [
    { alias: "alice", id: "alice::1220aa" },
    { alias: "bob", id: "bob::1220bb" },
  ]);
  assert.deepEqual(partyRows(sv), []);
  assert.equal(ledgerEndpoints(bankA).json?.address, "http://127.0.0.1:20175");
  assert.equal(ledgerEndpoints(bankA).grpc?.address, "127.0.0.1:20101");
  assert.deepEqual(ledgerEndpoints(sv), { json: null, grpc: null });
});

test("the token picker offers the seeded users, the participant admin, and a typed id", () => {
  assert.deepEqual(tokenChoices(bankA), [
    { value: "alice-app", label: "alice-app" },
    { value: "ops", label: "ops" },
    { value: "ledger-api-user", label: "ledger-api-user (participant admin)" },
    { value: OTHER_USER, label: "Another user…" },
  ]);
  assert.equal(defaultChoice(bankA), "alice-app");
  assert.equal(defaultChoice({ ...bankA, users: [] }), "ledger-api-user");
  assert.equal(chosenUser("ops", "ignored"), "ops");
  assert.equal(chosenUser(OTHER_USER, "  carol-app "), "carol-app");
  assert.equal(chosenUser(OTHER_USER, "Carol"), null);
  assert.equal(userProblem(""), "Type a ledger user id.");
  assert.match(userProblem("Carol App") ?? "", /^A user id is 1 to 128 lowercase letters/);
  assert.equal(userProblem("carol|app"), null);
});

test("curl calls only paths the code already calls, with the minted token or the command that mints one", () => {
  const minted = curlSnippet({ unit: bankA, audience: env.audience, user: "alice-app", token: "eyJ.minted" });
  assert.equal(
    minted,
    [
      "# The token minted for alice-app on bank-a:",
      "TOKEN=eyJ.minted",
      "",
      "# Where bank-a's ledger is. Any user may ask",
      `curl -s http://127.0.0.1:20175/v2/state/ledger-end -H "Authorization: Bearer $TOKEN"`,
      "",
      "# alice-app's rights. A user may read its own",
      `curl -s http://127.0.0.1:20175/v2/users/alice-app/rights -H "Authorization: Bearer $TOKEN"`,
    ].join("\n"),
  );
  const unminted = curlSnippet({ unit: bankA, audience: env.audience, user: "a|b", token: null });
  assert.match(unminted, /^TOKEN=\$\(sandtable token 'a\|b' --on bank-a\)$/m, "a user id is quoted for the shell");
  assert.match(unminted, /\/v2\/users\/a%7Cb\/rights -H/, "and encoded in the path");
  assert.equal(curlSnippet({ unit: sv, audience: env.audience, user: "x", token: null }), "# global publishes no JSON Ledger API.");
  // What the snippet runs is what a shell reads: the token line sets exactly the token.
  const read = execFileSync("sh", ["-c", `${minted.split("\n").slice(0, 2).join("\n")}\nprintf %s "$TOKEN"`], { encoding: "utf8" });
  assert.equal(read, "eyJ.minted");
});

test("TypeScript reads the address from the contract's variable, and quotes what it embeds", () => {
  const code = typescriptSnippet({ unit: bankA, audience: env.audience, user: "alice-app", token: 'eyJ."quoted"' });
  assert.match(code, /^const ledger = process\.env\.SANDTABLE_BANK_A_JSON_API \?\? "http:\/\/127\.0\.0\.1:20175";$/m);
  assert.match(code, /^const token = process\.env\.LEDGER_TOKEN \?\? "eyJ\.\\"quoted\\"";$/m);
  assert.match(code, /ledgerGet<\{ offset: number \}>\("\/v2\/state\/ledger-end"\)/);
  assert.match(code, /ledgerGet<\{ rights: unknown\[\] \}>\("\/v2\/users\/alice-app\/rights"\)/);
  assert.match(typescriptSnippet({ unit: bankA, audience: "a", user: "alice-app", token: null }), /^const token = process\.env\.LEDGER_TOKEN \?\? "";$/m);
});

test("gRPC settings: host, port, audience, and how tokens are signed", () => {
  assert.deepEqual(hostAndPort("127.0.0.1:20101"), { host: "127.0.0.1", port: 20101 });
  assert.equal(hostAndPort("http://127.0.0.1:1"), null);
  const settings = grpcSnippet({ unit: bankA, audience: env.audience, user: "alice-app", token: null });
  assert.match(settings, /^Host {6}127\.0\.0\.1$/m);
  assert.match(settings, /^Port {6}20101$/m);
  assert.match(settings, /^Audience {2}https:\/\/canton\.network\.global$/m);
  assert.match(settings, /^Signed {4}HS256 with upstream's public secret "unsafe"$/m);
  assert.match(settings, /^Token {5}mint one above, or: sandtable token alice-app --on bank-a$/m);
  assert.match(grpcSnippet({ unit: bankA, audience: "a", user: "alice-app", token: "eyJ.t" }), /^Token {5}eyJ\.t$/m);
  assert.equal(snippet("grpc", { unit: sv, audience: "a", user: "x", token: null }), "global publishes no gRPC Ledger API.");
  assert.equal(snippet("curl", { unit: bankA, audience: "a", user: "x", token: null }), curlSnippet({ unit: bankA, audience: "a", user: "x", token: null }));
});

test("downloads are the dotenv file and the contract the CLI writes, or why the dotenv file cannot be", () => {
  const files = downloads(env);
  assert.ok("text" in files.dotenv);
  assert.equal(files.dotenv.name, "demo.env");
  assert.match(files.dotenv.text, /^SANDTABLE_BANK_A_PARTY_ALICE=alice::1220aa$/m);
  assert.equal(files.json.name, "env.json");
  assert.deepEqual(JSON.parse(files.json.text), env);
  const clash = downloads({ ...env, units: [{ ...bankA, parties: { "a-b": "x::1", a_b: "y::2" } }] });
  assert.ok("problem" in clash.dotenv && /SANDTABLE_BANK_A_PARTY_A_B/.test(clash.dotenv.problem));
});

// A registry on issuer, a DEX on market, and bank-a for traders, in no app (PLAN.md v6, phase A8).
const issuer: EnvUnit = { ...bankA, id: "issuer", parties: { "registry-admin": "registry-admin::1220cc" }, users: ["registry-app"] };
const market: EnvUnit = { ...bankA, id: "market", parties: {}, users: [] };
const withApps: Env = {
  ...env,
  units: [sv, bankA, issuer, market],
  apps: [
    { id: "registry", title: "Token registry", validators: ["issuer"], parties: { "registry-admin": "registry-admin::1220cc" }, users: ["registry-app"] },
    { id: "dex", title: "DEX", validators: ["market", "market-2"], parties: {}, users: [] },
  ],
};

test("cards are grouped by app, then the validators of no app, then the super validator; a network of no app is not grouped", () => {
  const groups = unitGroups(withApps, []);
  assert.deepEqual(
    groups.map((group) => [group.kind === "app" ? group.app.id : group.kind, group.units.map((unit) => unit.id)]),
    [
      ["registry", ["issuer"]],
      ["dex", ["market"]],
      ["no-app", ["bank-a"]],
      ["other", ["global"]],
    ],
  );
  assert.deepEqual(
    unitGroups(env, []).map((group) => [group.kind, group.units.map((unit) => unit.id)]),
    [["no-app", ["bank-a", "global"]]],
  );
});

test("with apps selected, only their groups are shown, and the downloads are their part of the contract", () => {
  assert.deepEqual(
    unitGroups(withApps, ["dex"]).map((group) => (group.kind === "app" ? group.app.id : group.kind)),
    ["dex"],
  );
  const files = downloads(withApps, ["registry"]);
  assert.ok("text" in files.dotenv);
  assert.equal(files.dotenv.name, "demo-registry.env");
  assert.match(files.dotenv.text, /^SANDTABLE_APP_REGISTRY_PARTY_REGISTRY_ADMIN=registry-admin::1220cc$/m);
  assert.ok(!files.dotenv.text.includes("BANK_A"), "nothing of the other units");
  assert.equal(files.json.name, "env-registry.json");
  assert.deepEqual(
    (JSON.parse(files.json.text) as Env).units.map((unit) => unit.id),
    ["issuer"],
  );
});

test("an app's parties are listed by alias with the variable each is under", () => {
  assert.deepEqual(appPartyRows(withApps.apps[0] ?? assert.fail()), [
    { alias: "registry-admin", id: "registry-admin::1220cc", variable: "SANDTABLE_APP_REGISTRY_PARTY_REGISTRY_ADMIN" },
  ]);
});

test("the selection is in the address, and an id the list lacks falls back to its first entry", () => {
  assert.deepEqual(parseSelection("/units/wallet-a"), { kind: "unit", id: "wallet-a" });
  assert.deepEqual(parseSelection("/apps/registry"), { kind: "app", id: "registry" });
  assert.equal(parseSelection("/"), null);
  assert.equal(parseSelection("/units"), null);
  assert.equal(parseSelection("/units/%E0%A4%A"), null, "a broken escape is no selection");
  assert.equal(selectionPath({ kind: "unit", id: "a b" }), "/units/a%20b");
  const groups = unitGroups(withApps, []);
  assert.deepEqual(resolveSelection({ kind: "unit", id: "market" }, groups), { shown: { kind: "unit", id: "market" }, missing: null });
  assert.deepEqual(resolveSelection({ kind: "app", id: "dex" }, groups).shown, { kind: "app", id: "dex" });
  assert.deepEqual(resolveSelection(null, groups), { shown: { kind: "unit", id: "issuer" }, missing: null }, "the first validator of the first app");
  assert.deepEqual(resolveSelection({ kind: "unit", id: "nope" }, groups), { shown: { kind: "unit", id: "issuer" }, missing: { kind: "unit", id: "nope" } });
  // Under the app filter, a unit of another app is not in the list.
  assert.deepEqual(resolveSelection({ kind: "unit", id: "issuer" }, unitGroups(withApps, ["dex"])).shown, { kind: "unit", id: "market" });
  assert.equal(appOfUnit(withApps, "issuer")?.id, "registry");
  assert.equal(appOfUnit(withApps, "bank-a"), null);
});

test("each value says where it is in your project: the Ledger API first, then the rest", () => {
  const values = endpointValues({
    ...bankA,
    endpoints: [
      { name: "admin-api", address: "127.0.0.1:20102", protocol: "grpc", auth: "none" },
      { name: "json-api", address: "http://127.0.0.1:20175", protocol: "http", auth: "token" },
      { name: "ledger-api", address: "127.0.0.1:20101", protocol: "grpc", auth: "token" },
    ],
  });
  assert.deepEqual(
    values.ledger.map((value) => [value.name, value.variable, value.placeholder]),
    [
      ["json-api", "SANDTABLE_BANK_A_JSON_API", "{{ units.bank-a.endpoints.json-api }}"],
      ["ledger-api", "SANDTABLE_BANK_A_LEDGER_API", "{{ units.bank-a.endpoints.ledger-api }}"],
    ],
  );
  assert.deepEqual(
    values.other.map((value) => value.name),
    ["admin-api"],
  );
  assert.deepEqual(partyValues(bankA)[0], {
    name: "alice",
    value: "alice::1220aa",
    variable: "SANDTABLE_BANK_A_PARTY_ALICE",
    placeholder: "{{ units.bank-a.parties.alice }}",
  });
});

test("the project commands follow the app and the validator in view", () => {
  const all = projectCommands({ app: null, unit: null });
  assert.match(all, /^sandtable env --format dotenv --out \.env$/m);
  assert.doesNotMatch(all, /--app|sandtable token/);
  const one = projectCommands({ app: "registry", unit: issuer });
  assert.match(one, /^sandtable env --app registry --format dotenv --out \.env$/m);
  assert.match(one, /^TOKEN=\$\(sandtable token registry-app --on issuer\)$/m);
});
