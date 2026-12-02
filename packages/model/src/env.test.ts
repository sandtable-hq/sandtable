import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import type { z } from "zod";
import {
  ENV_VERSION,
  EnvNameClash,
  EnvSchema,
  PublicEnvSchema,
  TemplateError,
  TokenRequestSchema,
  adminTokenOf,
  dotenvValue,
  envAppOfParty,
  envAppOfUnit,
  envAppsOf,
  envAppsOfParties,
  envOfApps,
  envVariableName,
  envVariables,
  formatDotenv,
  formatEnv,
  formatShell,
  hostsLedgerApi,
  parseTemplate,
  publicEnv,
  renderTemplate,
  shellValue,
  templateTokens,
  tokenKey,
  unknownApps,
  type Env,
  type PublicEnv,
} from "./index.ts";

const env: Env = {
  version: ENV_VERSION,
  network: "demo",
  audience: "https://canton.network.global",
  units: [
    {
      id: "global",
      kind: "sv",
      endpoints: [
        { name: "json-api", address: "http://127.0.0.1:20075", protocol: "http", auth: "token" },
        { name: "scan-api", address: "http://127.0.0.1:20012", protocol: "http", auth: "none" },
      ],
      parties: {},
      users: [],
      adminToken: "eyJ.admin.global",
    },
    {
      id: "bank-a",
      kind: "validator",
      endpoints: [
        { name: "ledger-api", address: "127.0.0.1:20101", protocol: "grpc", auth: "token" },
        { name: "json-api", address: "http://127.0.0.1:20175", protocol: "http", auth: "token" },
      ],
      parties: { bob: "bob::1220bb", alice: "alice::1220aa" },
      users: ["alice-app", "ops"],
      adminToken: "eyJ.admin.bank-a",
    },
  ],
  apps: [],
};

// The run-time schemas parse to exactly the interfaces.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const envTypesMatch: Equal<z.output<typeof EnvSchema>, Env> = true;
const publicTypesMatch: Equal<z.output<typeof PublicEnvSchema>, PublicEnv> = true;

test("the contract has a version and a schema that matches its interface", () => {
  assert.ok(envTypesMatch && publicTypesMatch);
  assert.deepEqual(EnvSchema.parse(env), env);
  assert.deepEqual(EnvSchema.parse({ ...env, addedInV1: true }), env, "a field added within a version is dropped, not refused");
  assert.equal(EnvSchema.safeParse({ ...env, version: 2 }).success, false, "another version is refused");
  assert.equal(EnvSchema.safeParse({ network: "demo", audience: "a", units: [] }).success, false, "the env before versions is refused");
  assert.equal(EnvSchema.safeParse({ ...env, units: [{ ...env.units[0], users: undefined }] }).success, false);
  assert.equal(EnvSchema.safeParse({ ...env, units: [{ ...env.units[0], kind: "robot" }] }).success, false);
});

test("the public part carries no secret", () => {
  const open = publicEnv(env);
  assert.deepEqual(PublicEnvSchema.parse(open), open);
  assert.equal(EnvSchema.safeParse(open).success, false, "a public env is not a whole one");
  assert.ok(!JSON.stringify(open).includes("eyJ"));
  assert.equal(adminTokenOf(env.units[1] ?? assert.fail()), "eyJ.admin.bank-a");
  assert.equal(adminTokenOf(open.units[1] ?? assert.fail()), null);
  open.units[1]?.users.push("changed");
  assert.deepEqual(env.units[1]?.users, ["alice-app", "ops"], "a copy, not a view");
});

test("a unit hosts a Ledger API when it publishes the JSON or the gRPC one", () => {
  assert.ok(hostsLedgerApi({ endpoints: [{ name: "json-api", address: "x", protocol: "http", auth: "token" }] }));
  assert.ok(hostsLedgerApi({ endpoints: [{ name: "ledger-api", address: "x", protocol: "grpc", auth: "token" }] }));
  assert.equal(hostsLedgerApi({ endpoints: [{ name: "sequencer-public-api", address: "x", protocol: "grpc", auth: "none" }] }), false);
});

test("a token request names a unit and a user by their rules", () => {
  assert.ok(TokenRequestSchema.safeParse({ unit: "bank-a", user: "alice-app" }).success);
  assert.ok(TokenRequestSchema.safeParse({ unit: "bank-a", user: "ledger-api-user" }).success);
  for (const body of [{ unit: "Bank", user: "a" }, { unit: "bank-a", user: "Alice" }, { unit: "bank-a" }, { unit: "bank-a", user: "a", extra: 1 }])
    assert.equal(TokenRequestSchema.safeParse(body).success, false, JSON.stringify(body));
});

// ---------------------------------------------------------------------------------------------
// Variables, dotenv, shell

test("variable names: uppercase, with _ for anything but letters and digits", () => {
  assert.equal(envVariableName("bank-a", "json-api"), "SANDTABLE_BANK_A_JSON_API");
  assert.equal(envVariableName("bank-a", "PARTY", "Alice_1-x"), "SANDTABLE_BANK_A_PARTY_ALICE_1_X");
  assert.deepEqual(
    envVariables(env).map((variable) => `${variable.name}=${variable.value}`),
    [
      "SANDTABLE_NETWORK=demo",
      "SANDTABLE_AUDIENCE=https://canton.network.global",
      "SANDTABLE_GLOBAL_JSON_API=http://127.0.0.1:20075",
      "SANDTABLE_GLOBAL_SCAN_API=http://127.0.0.1:20012",
      "SANDTABLE_GLOBAL_ADMIN_TOKEN=eyJ.admin.global",
      "SANDTABLE_BANK_A_LEDGER_API=127.0.0.1:20101",
      "SANDTABLE_BANK_A_JSON_API=http://127.0.0.1:20175",
      "SANDTABLE_BANK_A_PARTY_ALICE=alice::1220aa",
      "SANDTABLE_BANK_A_PARTY_BOB=bob::1220bb",
      "SANDTABLE_BANK_A_ADMIN_TOKEN=eyJ.admin.bank-a",
    ],
  );
  assert.equal(envVariables(env).find((variable) => variable.name === "SANDTABLE_BANK_A_ADMIN_TOKEN")?.secret, true);
  assert.equal(envVariables(env).find((variable) => variable.name === "SANDTABLE_BANK_A_PARTY_BOB")?.source, "units.bank-a.parties.bob");
});

test("two values that would share a name are an error naming both", () => {
  const unit = env.units[1] ?? assert.fail();
  const sameAlias: Env = { ...env, units: [{ ...unit, parties: { "alice-1": "a::1", alice_1: "b::2" } }] };
  assert.throws(
    () => envVariables(sameAlias),
    (error: unknown) =>
      error instanceof EnvNameClash &&
      error.variable === "SANDTABLE_BANK_A_PARTY_ALICE_1" &&
      /units\.bank-a\.parties\.alice-1/.test(error.message) &&
      /units\.bank-a\.parties\.alice_1/.test(error.message),
  );
  const acrossUnits: Env = {
    ...env,
    units: [
      { ...unit, id: "a-party", parties: {} },
      { ...unit, id: "a", endpoints: [], parties: { "json-api": "p::1" } },
    ],
  };
  assert.throws(
    () => formatDotenv(acrossUnits),
    (error: unknown) => error instanceof EnvNameClash && error.sources.join(" ") === "units.a-party.endpoints.json-api units.a.parties.json-api",
  );
  assert.throws(() => formatShell({ ...env, units: [{ ...unit, parties: { Alice: "a::1", alice: "a::2" } }] }), EnvNameClash);
});

test("a dotenv file groups each unit's values, and says what its tokens are", () => {
  assert.equal(
    formatDotenv(env),
    [
      "# Sandtable network demo, connection contract version 1. Every address is on 127.0.0.1.",
      "# The tokens are signed with upstream's public demo secret: they tell users apart and keep nobody out.",
      "# Keep this file out of git.",
      "SANDTABLE_NETWORK=demo",
      "SANDTABLE_AUDIENCE=https://canton.network.global",
      "",
      "# global (sv)",
      "SANDTABLE_GLOBAL_JSON_API=http://127.0.0.1:20075",
      "SANDTABLE_GLOBAL_SCAN_API=http://127.0.0.1:20012",
      "SANDTABLE_GLOBAL_ADMIN_TOKEN=eyJ.admin.global",
      "",
      "# bank-a (validator)",
      "SANDTABLE_BANK_A_LEDGER_API=127.0.0.1:20101",
      "SANDTABLE_BANK_A_JSON_API=http://127.0.0.1:20175",
      "SANDTABLE_BANK_A_PARTY_ALICE=alice::1220aa",
      "SANDTABLE_BANK_A_PARTY_BOB=bob::1220bb",
      "SANDTABLE_BANK_A_ADMIN_TOKEN=eyJ.admin.bank-a",
      "",
    ].join("\n"),
  );
  const open = formatDotenv(publicEnv(env));
  assert.ok(!open.includes("ADMIN_TOKEN") && !open.includes("Keep this file out of git"), "the public part has no token and no warning");
  assert.equal(formatEnv(env, "dotenv"), formatDotenv(env));
  assert.deepEqual(JSON.parse(formatEnv(env, "json")), env);
});

test("dotenv values are plain when they can be, and quoted or refused otherwise", () => {
  assert.equal(dotenvValue("alice::1220aa"), "alice::1220aa");
  assert.equal(dotenvValue(""), "");
  assert.equal(dotenvValue("a b #c $d"), "'a b #c $d'");
  for (const value of ["it's", "a\nb", "back\\slash"]) assert.throws(() => dotenvValue(value), /cannot be written to a dotenv file/, value);
});

test("shell lines quote what a shell would split or expand, and read back as written", () => {
  assert.equal(shellValue("http://127.0.0.1:1"), "http://127.0.0.1:1");
  assert.equal(shellValue(""), "''");
  assert.equal(shellValue("a b"), "'a b'");
  assert.equal(shellValue("it's $HOME"), "'it'\\''s $HOME'");
  const tricky: Env = { ...env, network: 'it\'s $HOME `x` "q"', units: [] };
  const lines = formatShell(tricky);
  assert.match(lines, /^export SANDTABLE_NETWORK='it'\\''s \$HOME `x` "q"'$/m);
  const read = execFileSync(
    "sh",
    ["-c", `${formatShell(env)}\n${lines}\nprintf '%s|%s|%s' "$SANDTABLE_NETWORK" "$SANDTABLE_BANK_A_PARTY_ALICE" "$SANDTABLE_BANK_A_ADMIN_TOKEN"`],
    {
      encoding: "utf8",
    },
  );
  assert.equal(read, `it's $HOME \`x\` "q"|alice::1220aa|eyJ.admin.bank-a`);
});

// ---------------------------------------------------------------------------------------------
// Templates

const tokens = new Map([[tokenKey("bank-a", "alice-app"), "tok-alice"]]);
const token = (unit: string, user: string): string | undefined => tokens.get(tokenKey(unit, user));

test("a template's placeholders are replaced by the contract's values", () => {
  const template = [
    "network={{ network }}",
    "aud={{audience}}",
    "url={{  units.bank-a.endpoints.json-api  }}/v2",
    "alice={{ units.bank-a.parties.alice }} grpc={{ units.bank-a.endpoints.ledger-api }}",
    "token={{ token bank-a alice-app }}",
    "",
  ].join("\n");
  assert.equal(
    renderTemplate(template, env, token),
    [
      "network=demo",
      "aud=https://canton.network.global",
      "url=http://127.0.0.1:20175/v2",
      "alice=alice::1220aa grpc=127.0.0.1:20101",
      "token=tok-alice",
      "",
    ].join("\n"),
  );
  assert.equal(renderTemplate("no placeholders }} here\r\nat all", env), "no placeholders }} here\r\nat all");
  assert.equal(renderTemplate("", env), "");
});

test("\\{{ is a literal {{", () => {
  assert.equal(renderTemplate("a \\{{ network }} b {{ network }}", env), "a {{ network }} b demo");
  assert.equal(renderTemplate("\\{{", env), "{{");
});

test("an unknown placeholder is an error with its line, and every problem is reported at once", () => {
  const template = "ok {{ network }}\n{{ nework }}\nx {{ units.bank-a.endpoint.json-api }}\n{{ token bank-a }}\n{{ }}\n{{ network extra }}";
  assert.throws(
    () => renderTemplate(template, env),
    (error: unknown) => {
      assert.ok(error instanceof TemplateError);
      assert.deepEqual(
        error.problems.map((problem) => problem.line),
        [2, 3, 4, 5, 6],
      );
      assert.match(error.message, /^line 2: unknown placeholder \{\{ nework \}\}\. A placeholder is \{\{ network \}\}/);
      return true;
    },
  );
  assert.throws(
    () => parseTemplate("fine\nopen {{ network\n"),
    (error: unknown) => error instanceof TemplateError && error.problems[0]?.line === 2 && /not closed on its line/.test(error.message),
  );
});

test("a placeholder that names what the network does not have says what it has", () => {
  const problems = (template: string): string[] => {
    try {
      renderTemplate(template, env, token);
    } catch (error) {
      if (error instanceof TemplateError) return error.problems.map((problem) => `${problem.line}: ${problem.message}`);
      throw error;
    }
    return [];
  };
  assert.deepEqual(problems("{{ units.bank-z.endpoints.json-api }}"), [
    "1: {{ units.bank-z.endpoints.json-api }}: network demo has no unit bank-z. Its units: global, bank-a",
  ]);
  assert.deepEqual(problems("\n{{ units.bank-a.endpoints.web-ui }}"), [
    "2: {{ units.bank-a.endpoints.web-ui }}: unit bank-a has no endpoint web-ui. Its endpoints: ledger-api, json-api",
  ]);
  assert.deepEqual(problems("{{ units.global.parties.alice }}"), [
    "1: {{ units.global.parties.alice }}: unit global has no party with the alias alice. Its parties: none",
  ]);
  assert.deepEqual(problems("{{ token bank-a bob-app }}"), ["1: {{ token bank-a bob-app }}: no token was minted for bob-app on bank-a"]);
  assert.deepEqual(problems("{{ token bank-a Bob }}"), [
    `1: {{ token bank-a Bob }}: "Bob" is not a user id: a user id is 1 to 128 lowercase letters, digits, or the characters @^$.!\`-#+'~_|:`,
  ]);
  const noLedger: Env = {
    ...env,
    units: [{ ...(env.units[0] ?? assert.fail()), endpoints: [{ name: "scan-api", address: "x", protocol: "http", auth: "none" }] }],
  };
  assert.throws(() => renderTemplate("{{ token global alice }}", noLedger), /unit global has no Ledger API/);
});

test("the tokens a template asks for are listed once each, after the whole template is checked", () => {
  const template = "{{ token bank-a alice-app }} {{ token global ledger-api-user }}\n{{ token bank-a alice-app }}";
  assert.deepEqual(templateTokens(template, env), [
    { unit: "bank-a", user: "alice-app" },
    { unit: "global", user: "ledger-api-user" },
  ]);
  assert.deepEqual(templateTokens("{{ network }}", env), []);
  assert.throws(() => templateTokens("{{ token bank-a alice-app }}\n{{ units.nope.parties.x }}", env), /line 2: .*no unit nope/);
  // Problems of syntax and of what the network has come together, in line order.
  assert.throws(
    () => templateTokens("x={{ units.bank-a.parties.zed }}\n{{ tokn bank-a x }}\n{{ units.bank-q.endpoints.json-api }}", env),
    (error: unknown) =>
      error instanceof TemplateError &&
      error.problems.map((problem) => problem.line).join() === "1,2,3" &&
      /alias zed/.test(error.message) &&
      /unknown placeholder \{\{ tokn/.test(error.message),
  );
});

// ---------------------------------------------------------------------------------------------
// Apps (PLAN.md v6, phase A8)

// A registry on issuer, a DEX on market, and bank-a for traders, in no app.
const withApps: Env = {
  ...env,
  units: [
    ...env.units,
    {
      id: "issuer",
      kind: "validator",
      endpoints: [{ name: "json-api", address: "http://127.0.0.1:20275", protocol: "http", auth: "token" }],
      parties: { "registry-admin": "registry-admin::1220cc" },
      users: ["registry-app"],
      adminToken: "eyJ.admin.issuer",
    },
    {
      id: "market",
      kind: "validator",
      endpoints: [{ name: "json-api", address: "http://127.0.0.1:20375", protocol: "http", auth: "token" }],
      parties: { dex: "dex::1220dd" },
      users: [],
      adminToken: "eyJ.admin.market",
    },
  ],
  apps: [
    { id: "registry", title: "Token registry", validators: ["issuer"], parties: { "registry-admin": "registry-admin::1220cc" }, users: ["registry-app"] },
    { id: "dex", title: "DEX", validators: ["market"], parties: { dex: "dex::1220dd" }, users: [] },
  ],
};

test("the apps section is part of the contract, and an env written before it reads as one of no app", () => {
  assert.deepEqual(EnvSchema.parse(withApps), withApps);
  const { apps: _apps, ...before } = env;
  assert.deepEqual(EnvSchema.parse(before), env);
  assert.deepEqual(PublicEnvSchema.parse(publicEnv(withApps)).apps, withApps.apps);
  assert.equal(EnvSchema.safeParse({ ...withApps, apps: [{ id: "dex" }] }).success, false);
  const open = publicEnv(withApps);
  open.apps[0]?.validators.push("changed");
  assert.deepEqual(withApps.apps[0]?.validators, ["issuer"], "a copy, not a view");
});

test("an env narrowed to apps keeps those apps and the units that run them", () => {
  const registry = envOfApps(withApps, ["registry"]);
  assert.deepEqual(
    registry.units.map((unit) => unit.id),
    ["issuer"],
  );
  assert.deepEqual(
    registry.apps.map((app) => app.id),
    ["registry"],
  );
  assert.equal(adminTokenOf(registry.units[0] ?? assert.fail()), "eyJ.admin.issuer", "a whole env stays whole");
  assert.deepEqual(
    envOfApps(withApps, ["dex", "registry"]).units.map((unit) => unit.id),
    ["issuer", "market"],
    "in the env's order",
  );
  assert.equal(envOfApps(withApps, []), withApps, "no app: the env as it is");
  assert.deepEqual(envOfApps(withApps, ["nope"]).units, []);
  assert.deepEqual(unknownApps(withApps, ["dex", "nope", "other"]), ["nope", "other"]);
});

test("a party or unit is found in the app whose spec declares it, and a transaction's parties name the apps it is between", () => {
  assert.equal(envAppOfParty(withApps, "dex::1220dd"), "dex");
  assert.equal(envAppOfParty(withApps, "alice::1220aa"), null, "a trader's party is in no app");
  assert.equal(envAppOfUnit(withApps, "issuer"), "registry");
  assert.equal(envAppOfUnit(withApps, "bank-a"), null);
  assert.deepEqual(envAppsOfParties(withApps, ["alice::1220aa", "dex::1220dd", "registry-admin::1220cc", "dex::1220dd"]), ["registry", "dex"]);
  assert.deepEqual(envAppsOfParties(withApps, ["alice::1220aa"]), []);
});

test("an app's parties are a template's placeholders and variables of their own", () => {
  assert.equal(renderTemplate("admin={{ apps.registry.parties.registry-admin }}", withApps), "admin=registry-admin::1220cc");
  assert.throws(() => renderTemplate("{{ apps.nope.parties.x }}", withApps), /network demo has no app nope\. Its apps: registry, dex/);
  assert.throws(() => renderTemplate("{{ apps.dex.parties.alice }}", withApps), /app dex has no party with the alias alice\. Its parties: dex/);
  assert.throws(() => renderTemplate("{{ apps.dex.endpoints.json-api }}", withApps), /unknown placeholder/);
  const variables = envVariables(withApps);
  assert.deepEqual(
    variables.filter((variable) => variable.app !== null).map((variable) => `${variable.name}=${variable.value} ${variable.source}`),
    [
      "SANDTABLE_APP_REGISTRY_PARTY_REGISTRY_ADMIN=registry-admin::1220cc apps.registry.parties.registry-admin",
      "SANDTABLE_APP_DEX_PARTY_DEX=dex::1220dd apps.dex.parties.dex",
    ],
  );
  const dotenv = formatDotenv(publicEnv(withApps));
  assert.match(dotenv, /\n# issuer \(validator, app registry\)\nSANDTABLE_ISSUER_JSON_API=/);
  assert.match(dotenv, /\n# bank-a \(validator\)\n/);
  assert.match(dotenv, /\n# app registry \(Token registry\)\nSANDTABLE_APP_REGISTRY_PARTY_REGISTRY_ADMIN=registry-admin::1220cc\n\n# app dex \(DEX\)\n/);
});

test("the apps section takes each app's created validators and the party ids its units resolved", () => {
  const units = withApps.units.filter((unit) => unit.id !== "market");
  const apps = envAppsOf(
    [
      {
        id: "registry",
        title: "Token registry",
        source: { kind: "path", path: "r.app.json" },
        validators: ["issuer", "issuer-2"],
        parties: ["registry-admin", "later"],
        users: ["registry-app", "registry-app"],
        dars: [],
      },
      { id: "dex", title: "DEX", source: { kind: "path", path: "d.app.json" }, validators: ["market"], parties: ["dex"], users: [], dars: [] },
    ],
    units,
  );
  assert.deepEqual(apps, [
    { id: "registry", title: "Token registry", validators: ["issuer"], parties: { "registry-admin": "registry-admin::1220cc" }, users: ["registry-app"] },
    { id: "dex", title: "DEX", validators: [], parties: {}, users: [] },
  ]);
});
