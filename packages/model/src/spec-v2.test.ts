// The network spec and app specs of PLAN.md v6: parsing, the rules within and across files, and the
// merge into v1's units and seed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSpec } from "./spec.ts";
import {
  APP_API_VERSION,
  NETWORK_API_VERSION,
  NETWORK_FILE,
  apiVersionOf,
  appById,
  appOfParty,
  appOfUnit,
  appOfUser,
  normalizePath,
  parseAppFile,
  parseNetworkFile,
  rebasePath,
  resolveNetwork,
  type AppFileInput,
  type FileProblem,
  type NetworkFile,
  type NetworkFileInput,
  type ResolvedNetwork,
} from "./spec-v2.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const REGISTRY_PATH = "../registry/sandtable.app.json";
const DEX_URL = "https://example.com/dex/sandtable.app.json";

function networkInput(fields: Partial<NetworkFileInput> = {}): NetworkFileInput {
  return {
    apiVersion: NETWORK_API_VERSION,
    name: "tokens",
    stack: "splice-0.10.3",
    synchronizer: { id: "global" },
    apps: [{ path: REGISTRY_PATH }, { url: DEX_URL, sha256: SHA_A }],
    validators: [{ id: "wallet" }],
    seed: {
      parties: [
        { alias: "alice", on: "wallet" },
        { alias: "bob", on: "wallet" },
      ],
      users: [{ id: "alice", on: "wallet", rights: [{ actAs: "alice" }], primaryParty: "alice" }],
      dars: [{ path: "../registry/dist/registry-1.0.0.dar", on: ["wallet"] }],
    },
    ...fields,
  };
}

function registry(fields: Partial<AppFileInput> = {}): AppFileInput {
  return {
    apiVersion: APP_API_VERSION,
    app: "registry",
    title: "Token registry",
    synchronizer: "global",
    validators: [{ id: "registry" }],
    seed: {
      parties: [{ alias: "registry-admin", on: "registry" }],
      users: [{ id: "registry-admin", on: "registry", rights: [{ actAs: "registry-admin" }], primaryParty: "registry-admin" }],
      dars: [{ path: "./dist/registry-1.0.0.dar", on: ["registry"] }],
    },
    ...fields,
  };
}

function dex(fields: Partial<AppFileInput> = {}): AppFileInput {
  return {
    apiVersion: APP_API_VERSION,
    app: "dex",
    synchronizer: "global",
    validators: [{ id: "dex" }],
    seed: {
      parties: [{ alias: "dex-operator", on: "dex" }],
      users: [{ id: "dex-operator", on: "dex", rights: [{ actAs: "dex-operator" }, { readAs: "dex-operator" }] }],
      dars: [
        { url: "https://example.com/dex/dex-1.0.0.dar", sha256: SHA_B, on: ["dex"] },
        { url: "https://example.com/registry/registry-1.0.0.dar", sha256: SHA_C, on: ["dex"] },
      ],
    },
    ...fields,
  };
}

function network(fields: Partial<NetworkFileInput> = {}): NetworkFile {
  const parsed = parseNetworkFile(networkInput(fields));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.value;
}

function resolved(net: NetworkFile, ...apps: unknown[]): ResolvedNetwork {
  const result = resolveNetwork(
    net,
    apps.map((input) => ({ input })),
  );
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}

function problems(net: NetworkFile, ...apps: (unknown | null)[]): FileProblem[] {
  const result = resolveNetwork(
    net,
    apps.map((input) => (input === null ? null : { input })),
  );
  assert.ok(!result.ok, "expected problems");
  return result.problems;
}

const has = (found: FileProblem[], file: string, path: string, message: RegExp): void => {
  assert.ok(
    found.some((problem) => problem.file === file && problem.path === path && message.test(problem.message)),
    `no problem in ${file} at ${path} matching ${message}:\n${JSON.stringify(found, null, 2)}`,
  );
};

test("two app specs and a validator of no app resolve into v1's units and seed, and the apps with what each declared", () => {
  const result = resolved(network(), registry(), dex());
  const { spec, apps } = result;

  assert.deepEqual(
    spec.units.map((unit) => `${unit.kind}:${unit.id}`),
    ["sv:global", "validator:registry", "validator:dex", "validator:wallet"],
    "the synchronizer, each app's validators in the order of the network spec's apps, then the network spec's own",
  );
  assert.deepEqual(
    spec.seed.parties.map((party) => party.alias),
    ["registry-admin", "dex-operator", "alice", "bob"],
  );
  assert.deepEqual(
    spec.seed.users.map((user) => user.id),
    ["registry-admin", "dex-operator", "alice"],
  );
  // The registry's DAR, named by the network spec and by the registry's spec relative to itself, is one
  // entry uploaded to both validators.
  assert.deepEqual(spec.seed.dars, [
    { path: "../registry/dist/registry-1.0.0.dar", on: ["registry", "wallet"] },
    { url: "https://example.com/dex/dex-1.0.0.dar", sha256: SHA_B, on: ["dex"] },
    { url: "https://example.com/registry/registry-1.0.0.dar", sha256: SHA_C, on: ["dex"] },
  ]);
  assert.equal(spec.runtime.portBase, 20000, "defaults are filled in");
  assert.ok(parseSpec(spec).ok, "the resolved spec keeps every v1 rule");
  assert.equal("apps" in spec, false, "unit kinds and layouts never see apps");

  assert.deepEqual(apps, [
    {
      id: "registry",
      title: "Token registry",
      source: { kind: "path", path: REGISTRY_PATH },
      validators: ["registry"],
      parties: ["registry-admin"],
      users: ["registry-admin"],
      dars: ["../registry/dist/registry-1.0.0.dar"],
    },
    {
      id: "dex",
      title: "dex",
      source: { kind: "url", url: DEX_URL, sha256: SHA_A },
      validators: ["dex"],
      parties: ["dex-operator"],
      users: ["dex-operator"],
      dars: ["https://example.com/dex/dex-1.0.0.dar", "https://example.com/registry/registry-1.0.0.dar"],
    },
  ]);
  assert.equal(appOfUnit(result, "dex")?.id, "dex");
  assert.equal(appOfUnit(result, "wallet"), null, "a validator of the network spec belongs to no app");
  assert.equal(appOfUnit(result, "global"), null);
  assert.equal(appOfParty(result, "registry-admin")?.id, "registry");
  assert.equal(appOfParty(result, "alice"), null);
  assert.equal(appOfUser(result, "dex-operator")?.id, "dex");
  assert.equal(appById(result, "registry")?.title, "Token registry");
  assert.equal(appById(result, "nothing"), null);
});

test("a network of the network spec alone, with no app, resolves", () => {
  const { spec, apps } = resolved(network({ apps: [] }));
  assert.deepEqual(
    spec.units.map((unit) => unit.id),
    ["global", "wallet"],
  );
  assert.deepEqual(apps, []);
});

test("an app that targets another synchronizer is refused, naming the app", () => {
  const found = problems(network(), registry({ synchronizer: "private" }), dex());
  has(found, REGISTRY_PATH, "synchronizer", /targets synchronizer "private", but the network's synchronizer is "global"/);

  const party = problems(network(), registry({ seed: { parties: [{ alias: "registry-admin", on: "registry", synchronizer: "private" }] } }), dex());
  has(party, REGISTRY_PATH, "seed.parties.0.synchronizer", /not the network's synchronizer, "global"/);
});

test("names are unique across the files, and a clash names both files", () => {
  // A validator, an alias, and a user the network spec declares, declared again by the registry.
  const found = problems(
    network(),
    registry({
      validators: [{ id: "registry" }, { id: "wallet" }, { id: "global" }],
      seed: {
        parties: [{ alias: "alice", on: "registry" }],
        users: [{ id: "alice", on: "registry", rights: [] }],
      },
    }),
    dex({ app: "registry" }),
  );
  has(found, REGISTRY_PATH, "validators.1.id", /validator id "wallet" is also declared in sandtable\.json/);
  has(found, REGISTRY_PATH, "validators.2.id", /validator id "global" is the synchronizer's id in sandtable\.json/);
  has(found, REGISTRY_PATH, "seed.parties.0.alias", /alias "alice" is also declared in sandtable\.json/);
  has(found, REGISTRY_PATH, "seed.users.0.id", /user id "alice" is also declared in sandtable\.json/);
  has(found, DEX_URL, "app", new RegExp(`app id "registry" is also used by ${REGISTRY_PATH.replaceAll(".", "\\.")}`));

  // Ids that differ only by hyphens give the same party hint, across files too.
  const hints = problems(network(), registry({ validators: [{ id: "registry" }, { id: "dexa" }] }), dex({ validators: [{ id: "dex-a" }], seed: {} }));
  has(hints, DEX_URL, "validators.0.id", /"dex-a" and "dexa" \(in \.\.\/registry\/sandtable\.app\.json\) differ only by hyphens/);

  // Within one file, v1's rules: an alias twice is a problem, a user on two of the file's validators is not.
  const within = problems(
    network({
      validators: [{ id: "wallet" }, { id: "wallet-b" }],
      seed: {
        parties: [
          { alias: "alice", on: "wallet" },
          { alias: "alice", on: "wallet-b" },
          { alias: "carol", on: "wallet-b" },
        ],
        users: [
          { id: "alice", on: "wallet", rights: [{ actAs: "alice" }] },
          { id: "alice", on: "wallet-b", rights: [{ actAs: "carol" }] },
        ],
      },
    }),
    registry(),
    dex(),
  );
  has(within, NETWORK_FILE, "seed.parties.1.alias", /alias "alice" is declared twice in this file/);
  assert.equal(within.filter((problem) => problem.path.startsWith("seed.users")).length, 0, JSON.stringify(within));
});

test("each file seeds only on its own validators, and its users' rights name its own parties", () => {
  const found = problems(
    network({
      seed: {
        parties: [{ alias: "alice", on: "registry" }],
        users: [{ id: "trader", on: "wallet", rights: [{ readAs: "registry-admin" }] }],
        dars: [{ path: "x.dar", on: ["global"] }],
      },
    }),
    registry({ seed: { parties: [{ alias: "registry-admin", on: "wallet" }] } }),
    dex(),
  );
  has(found, NETWORK_FILE, "seed.parties.0.on", /"registry" belongs to app registry: a file seeds only on its own validators/);
  has(
    found,
    NETWORK_FILE,
    "seed.users.0.rights.0",
    /"registry-admin" is declared in \.\.\/registry\/sandtable\.app\.json: a user's rights name parties of its own file/,
  );
  has(found, NETWORK_FILE, "seed.dars.0.on.0", /"global" is the synchronizer; seed on a validator/);
  has(found, REGISTRY_PATH, "seed.parties.0.on", /"wallet" belongs to the network spec/);

  const unknown = problems(network(), registry({ seed: { users: [{ id: "x", on: "nowhere", rights: [{ actAs: "nobody" }] }] } }), dex());
  has(unknown, REGISTRY_PATH, "seed.users.0.on", /"nowhere" is not a validator in this file/);
  has(unknown, REGISTRY_PATH, "seed.users.0.rights.0", /no party of this file has the alias "nobody"/);
});

test("v1's rules on names hold in every file", () => {
  const found = problems(
    network(),
    registry({
      validators: [{ id: "registry" }, { id: "app-provider" }],
      seed: { users: [{ id: "ledger-api-user", on: "registry", rights: [] }] },
    }),
    dex(),
  );
  has(found, REGISTRY_PATH, "validators.1.id", /"app-provider" is a name upstream uses for its own nodes/);
  has(found, REGISTRY_PATH, "seed.users.0.id", /is a user Sandtable creates for itself/);
});

test("an app spec named by URL names its DARs by URL, and one DAR keeps one sha256", () => {
  const byUrl = problems(network(), registry(), dex({ seed: { dars: [{ path: "./dist/dex.dar", on: ["dex"] }] } }));
  has(byUrl, DEX_URL, "seed.dars.0.path", /names its DARs by URL, each with its sha256/);

  const shas = problems(
    network({ seed: { dars: [{ path: "../registry/dist/registry-1.0.0.dar", sha256: SHA_A, on: ["wallet"] }] } }),
    registry({ seed: { dars: [{ path: "./dist/registry-1.0.0.dar", sha256: SHA_B, on: ["registry"] }] } }),
    dex(),
  );
  has(
    shas,
    NETWORK_FILE,
    "seed.dars.0.sha256",
    /\.\.\/registry\/sandtable\.app\.json names the same DAR, \.\.\/registry\/dist\/registry-1\.0\.0\.dar, with another sha256/,
  );

  // A sha256 given by one file only is kept.
  const one = resolved(network(), registry({ seed: { dars: [{ path: "./dist/registry-1.0.0.dar", sha256: SHA_C, on: ["registry"] }] } }), dex());
  assert.deepEqual(one.spec.seed.dars[0], { path: "../registry/dist/registry-1.0.0.dar", sha256: SHA_C, on: ["registry", "wallet"] });
});

test("the port range counts every file's validators", () => {
  const found = problems(network({ runtime: { portBase: 49000 } }), registry(), dex());
  has(found, NETWORK_FILE, "runtime.portBase", /the 4 units' port blocks reach 49400, into the ephemeral port range/);
  has(problems(network({ runtime: { portBase: 20050 } }), registry(), dex()), NETWORK_FILE, "runtime.portBase", /multiple of 100/);
});

test("an app spec that was not read, or does not parse, leaves the network unresolved, and the others are still checked", () => {
  // The loader reported why the registry could not be read; resolveNetwork still checks the dex.
  const missing = problems(network(), null, dex({ synchronizer: "private" }));
  has(missing, DEX_URL, "synchronizer", /targets synchronizer "private"/);
  assert.ok(!resolveNetwork(network(), [null, { input: dex() }]).ok);

  const broken = problems(network(), { ...registry(), apiVersion: "sandtable-app/v9", extra: true }, dex());
  has(broken, REGISTRY_PATH, "apiVersion", /.+/);
  has(broken, REGISTRY_PATH, "", /extra/);

  assert.throws(() => resolveNetwork(network(), [{ input: registry() }]), /one entry per app spec: 2, given 1/);

  const twice = problems(network({ apps: [{ path: REGISTRY_PATH }, { path: REGISTRY_PATH }] }), registry(), registry());
  has(twice, NETWORK_FILE, "apps.1", /listed twice, as apps\.0 too/);
});

test("the network spec's shape: v2 only, apps by a relative path or a checked URL", () => {
  const v1 = parseNetworkFile({ ...networkInput(), apiVersion: "sandtable/v1" });
  assert.ok(!v1.ok);
  assert.equal(v1.problems[0]?.file, NETWORK_FILE);
  assert.equal(v1.problems[0]?.path, "apiVersion");
  assert.equal(apiVersionOf({ apiVersion: "sandtable/v1" }), "sandtable/v1");
  assert.equal(apiVersionOf([]), null);
  assert.equal(apiVersionOf({ apiVersion: 2 }), null);

  const both = parseNetworkFile(networkInput({ apps: [{ path: REGISTRY_PATH, url: DEX_URL } as never] }));
  assert.ok(!both.ok);
  assert.ok(
    both.problems.some((problem) => problem.path === "apps.0" && /by path or by url, not both/.test(problem.message)),
    JSON.stringify(both.problems),
  );

  for (const path of ["/abs/sandtable.app.json", "C:/apps/x.json", "..\\x.json", ""]) {
    const parsed = parseNetworkFile(networkInput({ apps: [{ path }] }));
    assert.ok(!parsed.ok, path);
    assert.ok(
      parsed.problems.some((problem) => problem.path === "apps.0.path"),
      `${path}: ${JSON.stringify(parsed.problems)}`,
    );
  }
  const url = parseNetworkFile(networkInput({ apps: [{ url: "http://example.com/a.json", sha256: SHA_A }] }));
  assert.ok(!url.ok, "http only on this machine");

  const app = parseAppFile({ ...registry(), validators: [] }, "registry.json");
  assert.ok(!app.ok);
  assert.equal(app.problems[0]?.file, "registry.json");
  assert.equal(app.problems[0]?.path, "validators");
});

test("paths in an app spec are rebased onto the network spec's folder", () => {
  assert.equal(rebasePath("../registry/sandtable.app.json", "./dist/registry.dar"), "../registry/dist/registry.dar");
  assert.equal(rebasePath("sandtable.app.json", "dist/x.dar"), "dist/x.dar");
  assert.equal(rebasePath("apps/dex/spec.json", "../shared/x.dar"), "apps/shared/x.dar");
  assert.equal(rebasePath("../../a/b/spec.json", "../../c.dar"), "../../c.dar");
  assert.equal(normalizePath("./a/./b/../c"), "a/c");
  assert.equal(normalizePath("../a/../../b"), "../../b");
  assert.equal(normalizePath("a/.."), ".");
});
