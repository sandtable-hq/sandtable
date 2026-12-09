import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { z } from "zod";
import {
  ApprovalSchema,
  ChangeRequestSchema,
  NetworkSnapshotSchema,
  PlanSchema,
  type NetworkSnapshot,
  type Plan,
  HOST_STATUSES,
  JournalEntrySchema,
  LockSchema,
  NetworkStateSchema,
  OBSERVED_STATUSES,
  RUN_INTENTS,
  StackManifestSchema,
  TOPOLOGY_MAPPING_KINDS,
  UNIT_STATUSES,
  canonicalJson,
  darFieldOf,
  darFileOf,
  darKeyOf,
  downloadsOf,
  isDownloadUrl,
  coreRoutes,
  handler,
  linksOf,
  parseSpec,
  partyHint,
  pathOf,
  revisionOf,
  JSON_SCHEMAS,
  topologyStoreKey,
  type NetworkSpec,
  type NetworkSpecInput,
  callerMay,
  route,
  routeAccess,
} from "./index.ts";

const repo = (path: string): URL => new URL(`../../../${path}`, import.meta.url);

const minimal: NetworkSpecInput = {
  apiVersion: "sandtable/v1",
  name: "demo",
  stack: "splice-0.10.3",
  units: [
    { id: "global", kind: "sv" },
    { id: "bank-a", kind: "validator" },
    { id: "bank-b", kind: "validator", connects: ["global"] },
  ],
  seed: {
    parties: [
      { alias: "alice", on: "bank-a" },
      { alias: "bob", on: "bank-b" },
    ],
    users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }, { readAsAnyParty: true }] }],
    dars: [{ path: "./.daml/dist/app-1.0.0.dar", on: ["bank-a", "bank-b"] }],
  },
};

function valid(input: NetworkSpecInput): NetworkSpec {
  const parsed = parseSpec(input);
  assert.ok(parsed.ok, parsed.ok ? "" : JSON.stringify(parsed.problems));
  return parsed.value;
}

function problems(input: unknown): string[] {
  const parsed = parseSpec(input);
  return parsed.ok ? [] : parsed.problems.map((problem) => `${problem.path}: ${problem.message}`);
}

test("a valid spec parses, with defaults filled in", () => {
  const spec = valid(minimal);
  assert.equal(spec.runtime.layout, "shared");
  assert.equal(spec.runtime.portBase, 20000);
  const bare = valid({ apiVersion: "sandtable/v1", name: "n", stack: "s", units: [{ id: "global", kind: "sv" }] });
  assert.deepEqual(bare.seed, { parties: [], users: [], dars: [] });
});

test("a validator links to the sv unit unless it says otherwise", () => {
  const spec = valid(minimal);
  const bankA = spec.units.find((unit) => unit.id === "bank-a");
  assert.ok(bankA?.kind === "validator");
  assert.deepEqual(linksOf(spec, bankA), ["global"]);
});

test("every problem is reported with its path", () => {
  const found = problems({
    ...minimal,
    name: "Demo_Net",
    runtime: { portBase: 20050 },
    units: [
      { id: "global", kind: "sv" },
      { id: "other-sv", kind: "sv" },
      { id: "sv", kind: "validator" },
      { id: "bank-a", kind: "validator", connects: ["nowhere"] },
      { id: "banka", kind: "validator" },
      { id: "bank-a", kind: "validator" },
    ],
    seed: {
      parties: [
        { alias: "alice", on: "bank-a" },
        { alias: "alice", on: "ghost" },
      ],
      users: [
        { id: "ledger-api-user", on: "bank-a", rights: [] },
        { id: "app", on: "banka", rights: [{ actAs: "alice" }, { readAs: "nobody" }] },
      ],
      dars: [{ path: "x.dar", on: ["global"] }],
    },
  });
  const expect = (fragment: string): void =>
    assert.ok(
      found.some((line) => line.includes(fragment)),
      `expected a problem about "${fragment}" in:\n${found.join("\n")}`,
    );
  expect("name: a network name is");
  // Field rules are reported first. Fix the name, and the rules that span fields show up.
  const spanning = problems({
    ...minimal,
    runtime: { portBase: 20050 },
    units: [
      { id: "global", kind: "sv" },
      { id: "other-sv", kind: "sv" },
      { id: "sv", kind: "validator" },
      { id: "bank-a", kind: "validator", connects: ["nowhere"] },
      { id: "banka", kind: "validator" },
      { id: "bank-a", kind: "validator" },
    ],
    seed: {
      parties: [
        { alias: "alice", on: "bank-a" },
        { alias: "alice", on: "ghost" },
      ],
      users: [
        { id: "ledger-api-user", on: "bank-a", rights: [] },
        { id: "app", on: "banka", rights: [{ actAs: "alice" }, { readAs: "nobody" }] },
      ],
      dars: [{ path: "x.dar", on: ["global"] }],
    },
  });
  const has = (fragment: string): void =>
    assert.ok(
      spanning.some((line) => line.includes(fragment)),
      `expected a problem about "${fragment}" in:\n${spanning.join("\n")}`,
    );
  has("units: there must be exactly one sv unit, found 2");
  has('units.2.id: "sv" is a name upstream uses');
  has('units.3.connects.0: "nowhere" is not a synchronizer');
  has('units.4.id: "banka" and "bank-a" differ only by hyphens');
  has('units.5.id: unit id "bank-a" is also used by units.3');
  has("runtime.portBase: the port base must be a multiple of 100");
  has('seed.parties.1.alias: alias "alice" is declared twice');
  has('seed.parties.1.on: "ghost" is not a validator');
  has('seed.users.0.id: "ledger-api-user" is a user Sandtable creates');
  has('seed.users.1.rights.0: "alice" is hosted on bank-a, not on banka');
  has('seed.users.1.rights.1: no party has the alias "nobody"');
  has('seed.dars.0.on.0: "global" is not a validator');
});

test("a seed user's primary party is an alias hosted on its own validator", () => {
  const seed = (primaryParty: string) => ({ ...minimal, seed: { ...minimal.seed, users: [{ id: "alice-app", on: "bank-a", rights: [], primaryParty }] } });
  assert.equal(valid(seed("alice")).seed.users[0]?.primaryParty, "alice");
  assert.deepEqual(problems(seed("bob")), ['seed.users.0.primaryParty: "bob" is hosted on bank-b, not on bank-a']);
  assert.deepEqual(problems(seed("nobody")), ['seed.users.0.primaryParty: no party has the alias "nobody"']);
  assert.ok(problems(seed("alice::1220")).some((line) => line.startsWith("seed.users.0.primaryParty: a party alias is")));
});

test("unknown fields and kinds the spec does not support yet are rejected", () => {
  assert.ok(problems({ ...minimal, extra: true }).length > 0);
  assert.ok(
    problems({
      ...minimal,
      units: [
        { id: "global", kind: "sv" },
        { id: "s2", kind: "synchronizer" },
      ],
    }).length > 0,
  );
  assert.ok(problems({ ...minimal, runtime: { layout: "isolated" } }).length > 0);
});

test("ports must stay below the ephemeral range", () => {
  const units = [{ id: "global", kind: "sv" as const }, ...Array.from({ length: 12 }, (_, index) => ({ id: `v${index}`, kind: "validator" as const }))];
  assert.ok(problems({ ...minimal, seed: {}, units, runtime: { portBase: 48000 } }).some((line) => line.includes("ephemeral")));
});

test("a DAR may be named by URL with its sha256, and stays valid by path", async () => {
  const sha = (char: string): string => char.repeat(64);
  const seed = {
    ...minimal.seed,
    users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }],
    dars: [
      { path: "./dars/a.dar", on: ["bank-a"] },
      { path: "./dars/b.dar", sha256: sha("b"), on: ["bank-a"] },
      { url: "https://example.com/c.dar", sha256: sha("c"), on: ["bank-b"] },
    ],
  };
  const spec = valid({ ...minimal, seed });
  const [byPath, checked, byUrl] = spec.seed.dars;
  assert.ok(byPath !== undefined && checked !== undefined && byUrl !== undefined);
  assert.deepEqual([darKeyOf(byPath), darKeyOf(checked), darKeyOf(byUrl)], ["./dars/a.dar", "./dars/b.dar", "https://example.com/c.dar"]);
  assert.deepEqual([darFileOf(byPath), darFileOf(byUrl)], ["./dars/a.dar", `.sandtable/_downloads/${sha("c")}.dar`]);
  assert.deepEqual([darFieldOf(byPath), darFieldOf(byUrl)], ["path", "url"]);
  assert.deepEqual(
    downloadsOf(spec).map((item) => `${item.kind} ${item.at} ${item.local}`),
    [`dar seed.dars.2 .sandtable/_downloads/${sha("c")}.dar`],
  );
  assert.deepEqual(downloadsOf(valid(minimal)), []);
  // A parsed spec parses again to itself: plans keep their spec and read it back after a restart.
  assert.deepEqual(valid(spec as NetworkSpecInput), spec);
  // A spec without URLs hashes as it did before they existed.
  assert.equal(await revisionOf(valid(minimal)), await revisionOf(JSON.parse(JSON.stringify(valid(minimal))) as unknown));
});

test("URLs are https, or http on this machine, and each one comes with a sha256", () => {
  for (const url of ["https://example.com/a.dar", "http://127.0.0.1:8080/a.dar", "http://localhost/a.dar", "http://[::1]:9/a.dar"])
    assert.ok(isDownloadUrl(url), url);
  for (const url of ["http://example.com/a.dar", "file:///tmp/a.dar", "ftp://example.com/a.dar", "https://user:secret@example.com/a.dar", "dars/a.dar", ""])
    assert.ok(!isDownloadUrl(url), url);
  const sha = "a".repeat(64);
  const dar = (entry: Record<string, unknown>): string[] => problems({ ...minimal, seed: { ...minimal.seed, dars: [{ on: ["bank-a"], ...entry }] } });
  assert.deepEqual(dar({ url: "https://example.com/a.dar", sha256: sha }), []);
  assert.ok(dar({ url: "http://example.com/a.dar", sha256: sha }).some((line) => line.startsWith("seed.dars.0.url: use an https URL")));
  assert.ok(dar({ url: "https://example.com/a.dar" }).some((line) => line.startsWith("seed.dars.0.sha256:")));
  assert.ok(dar({ url: "https://example.com/a.dar", sha256: "ABC" }).some((line) => line.startsWith("seed.dars.0.sha256: a sha256 is")));
  assert.ok(dar({ path: "a.dar", sha256: sha.toUpperCase() }).some((line) => line.startsWith("seed.dars.0.sha256: a sha256 is")));
  assert.ok(
    dar({ path: "a.dar", url: "https://example.com/a.dar", sha256: sha }).some(
      (line) => line === "seed.dars.0: a DAR names its file by path or by url, not both",
    ),
    dar({ path: "a.dar", url: "https://example.com/a.dar", sha256: sha }).join("\n"),
  );
  assert.ok(dar({}).some((line) => line.startsWith("seed.dars.0.path:")));
  // v5's apps and guide are gone: a spec that still has them is refused.
  assert.ok(problems({ ...minimal, guide: "GUIDE.md" } as never).length > 0);
});

test("party hints have the form upstream requires", () => {
  assert.equal(partyHint("bank-a"), "st-banka-1");
});

test("a revision ignores key order and changes with content", async () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: undefined }] }), '{"a":[{"d":2}],"b":1}');
  const one = await revisionOf(minimal);
  const reordered = await revisionOf(JSON.parse(canonicalJson(minimal)));
  assert.equal(one, reordered);
  assert.match(one, /^[0-9a-f]{64}$/);
  assert.notEqual(one, await revisionOf({ ...minimal, name: "other" }));
});

test("the pinned stack manifest is a valid manifest", async () => {
  const manifest = StackManifestSchema.parse(JSON.parse(await readFile(repo("stacks/splice-0.10.3.json"), "utf8")));
  assert.equal(manifest.splice, "0.10.3");
  assert.ok(Object.keys(manifest.upstreamFiles).some((path) => path.startsWith("localnet/")));
});

test("a stack manifest may pin Admin API protos inside an image", () => {
  const base = {
    id: "s",
    splice: "x",
    canton: "x",
    damlSdk: "x",
    minCompose: "2.26.0",
    upstream: { repository: "a/b", tag: "t", path: "p" },
    upstreamFiles: {},
  };
  assert.equal(StackManifestSchema.parse(base).protos, undefined);
  const protos = { image: "registry/canton:t", path: "/app/protobuf", files: { "community/a.proto": { sha256: "a".repeat(64) } } };
  assert.deepEqual(StackManifestSchema.parse({ ...base, protos }).protos, protos);
  assert.equal(StackManifestSchema.safeParse({ ...base, protos: { ...protos, path: "app/protobuf" } }).success, false);
  assert.equal(StackManifestSchema.safeParse({ ...base, protos: { ...protos, files: { "a.proto": { sha256: "A" } } } }).success, false);
});

test("state, lock, and journal entries parse", () => {
  const at = "2026-11-30T18:00:00Z";
  const state = NetworkStateSchema.parse({
    stateVersion: 1,
    instanceId: "n-1",
    createdAt: at,
    appliedSpecRevision: null,
    units: {
      global: { instanceId: "u-1", kind: "sv", intent: "running", block: 0 },
      "bank-a": {
        instanceId: "u-2",
        kind: "validator",
        intent: "stopped",
        block: 1,
        onboardingSecret: { value: "s", issuedAt: at },
        parties: { alice: "alice::1220" },
      },
    },
    ready: { configHash: "6044445a9dac", units: ["bank-a"], at },
  });
  assert.deepEqual(state.departed, []);
  assert.deepEqual(state.units.global?.parties, {});
  assert.equal(state.units["bank-a"]?.intent, "stopped");
  LockSchema.parse({
    lockVersion: 1,
    sandtable: "0.1.0",
    stack: { id: "splice-0.10.3", manifest: "a".repeat(64) },
    images: { canton: `sha256:${"b".repeat(64)}` },
    portBlocks: { global: 0, "bank-a": 1 },
    dars: {},
  });
  // v5's app gateway ports, in a lock written before PLAN.md v6: still read.
  const withApps = LockSchema.parse({
    lockVersion: 1,
    sandtable: "0.1.0",
    stack: { id: "splice-0.10.3", manifest: "a".repeat(64) },
    images: {},
    portBlocks: { global: 0 },
    dars: {},
    apps: { hello: { port: 20200 } },
  });
  assert.deepEqual(withApps.apps, { hello: { port: 20200 } });
  assert.equal(JournalEntrySchema.parse({ at, operationId: "op-1", event: "step-failed", stepId: "s1", error: "timeout" }).event, "step-failed");
  assert.throws(() => JournalEntrySchema.parse({ at, operationId: "op-1", event: "something-else" }));
});

test("changes and approvals validate", () => {
  ChangeRequestSchema.parse({
    baseRevision: "r1",
    changes: [
      { op: "add-validator", id: "bank-c" },
      { op: "set-intent", id: "bank-a", intent: "stopped" },
      { op: "adopt-party", party: { alias: "carol", on: "bank-c" } },
    ],
  });
  assert.throws(() => ChangeRequestSchema.parse({ baseRevision: "r1", changes: [] }));
  assert.throws(() => ApprovalSchema.parse({ specRevision: "r1", steps: [] }));
});

test("offline is a run intent: a change asks for it, state keeps it, and a snapshot reports it", () => {
  assert.deepEqual([...RUN_INTENTS], ["running", "stopped", "offline"]);
  const request = ChangeRequestSchema.parse({ baseRevision: "r1", changes: [{ op: "set-intent", id: "bank-a", intent: "offline" }] });
  assert.deepEqual(request.changes[0], { op: "set-intent", id: "bank-a", intent: "offline" });
  assert.throws(() => ChangeRequestSchema.parse({ baseRevision: "r1", changes: [{ op: "set-intent", id: "bank-a", intent: "asleep" }] }));
  const at = "2026-11-30T18:00:00Z";
  const state = NetworkStateSchema.parse({
    stateVersion: 1,
    instanceId: "n-1",
    createdAt: at,
    appliedSpecRevision: null,
    units: { "bank-a": { instanceId: "u-2", kind: "validator", intent: "offline", block: 1 } },
    ready: null,
  });
  assert.equal(state.units["bank-a"]?.intent, "offline");
});

test("statuses for units and hosts come from one vocabulary", () => {
  for (const status of [...UNIT_STATUSES, ...HOST_STATUSES]) assert.ok(OBSERVED_STATUSES.includes(status), status);
  assert.ok(!UNIT_STATUSES.includes("stray") && !UNIT_STATUSES.includes("interrupted"));
  assert.ok(!HOST_STATUSES.includes("departed"));
});

test("core routes are unique and fill their parameters", () => {
  const keys = Object.values(coreRoutes).map((route) => `${route.method} ${route.path}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(Object.values(coreRoutes).every((route) => route.path.startsWith("/api/")));
  assert.equal(pathOf(coreRoutes.approvePlan, { id: "p/1" }), "/api/plans/p%2F1/approve");
  assert.throws(() => pathOf(coreRoutes.plan));
});

test("who may call a route: GETs read, other methods change, unless the route says; the session may call anything", () => {
  assert.equal(routeAccess(route("GET", "/api/x")), "read");
  assert.equal(routeAccess(route("POST", "/api/x")), "change");
  assert.equal(routeAccess(route("POST", "/api/x/query", "read")), "read");
  assert.equal(routeAccess(route("GET", "/api/x/keys", "session")), "session");
  assert.deepEqual(route("GET", "/api/x"), { method: "GET", path: "/api/x" });
  assert.equal(handler(route("POST", "/api/x/q", "read"), undefined, async () => null).access, "read");
  assert.equal(handler(route("POST", "/api/x/q"), undefined, async () => null).access, undefined);

  const reader = { kind: "agent", name: "r", access: "read" } as const;
  const operator = { kind: "agent", name: "o", access: "operate" } as const;
  const table = (["read", "change", "session"] as const).map((access) => [
    callerMay({ kind: "session" }, access),
    callerMay(operator, access),
    callerMay(reader, access),
  ]);
  assert.deepEqual(table, [
    [true, true, true],
    [true, true, false],
    [true, false, false],
  ]);
  // Every core route keeps its method's default, except the env, whose admin tokens act with every
  // right on their participants: only operate agents get it, and the rest get the public part. And
  // destroying the network, which deletes every node's data: the person's session only.
  for (const core of Object.values(coreRoutes))
    if (core !== coreRoutes.env && core !== coreRoutes.destroyNetwork) assert.equal(core.access, undefined, core.path);
  assert.equal(routeAccess(coreRoutes.env), "change");
  assert.equal(routeAccess(coreRoutes.destroyNetwork), "session");
  assert.equal(routeAccess(coreRoutes.publicEnv), "read");
  // A token hands out a user's rights: an agent that may only read never gets one.
  assert.equal(routeAccess(coreRoutes.token), "change");
});

test("a handler keeps its route and validator", async () => {
  const registered = handler(coreRoutes.approvePlan, ApprovalSchema, async (request) => ({ id: request.params.id }) as never);
  assert.equal(registered.path, "/api/plans/:id/approve");
  assert.equal(registered.body, ApprovalSchema);
  const result = await registered.handle(
    { params: { id: "p1" }, body: { specRevision: "r", steps: ["s"] }, query: {}, signal: new AbortController().signal },
    {} as never,
  );
  assert.deepEqual(result, { id: "p1" });
});

test("the committed JSON Schemas are up to date", async () => {
  for (const { file, schema } of JSON_SCHEMAS) {
    const committed = JSON.parse(await readFile(new URL(`../schema/${file}`, import.meta.url), "utf8")) as unknown;
    assert.deepEqual(committed, schema(), `${file} is out of date. Run: npm run schema -w @sandtable/model`);
  }
});

test("topology store keys tell stores apart", () => {
  assert.equal(topologyStoreKey({ kind: "authorized" }), "authorized");
  assert.equal(topologyStoreKey({ kind: "synchronizer", synchronizerId: "global-domain::1220ab", physical: false }), "synchronizer:global-domain::1220ab");
  assert.equal(topologyStoreKey({ kind: "temporary", name: "t" }), "temporary:t");
  assert.equal(TOPOLOGY_MAPPING_KINDS.length, new Set(TOPOLOGY_MAPPING_KINDS).size);
});

// The run-time schemas parse to exactly the interfaces: neither has a field the other lacks.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const snapshotTypesMatch: Equal<z.output<typeof NetworkSnapshotSchema>, NetworkSnapshot> = true;
const planTypesMatch: Equal<z.output<typeof PlanSchema>, Plan> = true;

test("network snapshots and plans have run-time schemas that match their interfaces", () => {
  assert.ok(snapshotTypesMatch && planTypesMatch);
  const snapshot: NetworkSnapshot = {
    name: "demo",
    instanceId: null,
    layout: "shared",
    specRevision: "r1",
    appliedSpecRevision: null,
    observedAt: "2026-11-30T18:00:00Z",
    hosts: [{ name: "canton", status: "running", units: ["global"], memoryMiB: null, limitMiB: null }],
    units: [
      {
        id: "global",
        instanceId: "u-1",
        kind: "sv",
        status: "running",
        statusDetail: null,
        activity: "restarting",
        intent: "running",
        inSpec: true,
        hosts: ["canton"],
        portBase: 20000,
        participantId: null,
        operatorParty: null,
        endpoints: [{ name: "json-api", address: "http://127.0.0.1:20075", protocol: "http", auth: "token" }],
      },
    ],
    links: [{ from: "bank-a", to: "global", state: "unknown" }],
    departed: [],
    memory: null,
    apps: [],
  };
  assert.deepEqual(NetworkSnapshotSchema.parse(snapshot), snapshot);
  assert.deepEqual(NetworkSnapshotSchema.parse({ ...snapshot, addedLater: 1 }), snapshot, "a field the model does not name is dropped");
  assert.equal(NetworkSnapshotSchema.safeParse({ ...snapshot, departed: undefined }).success, false);
  assert.equal(NetworkSnapshotSchema.safeParse({ ...snapshot, units: [{ ...snapshot.units[0], status: "sleeping" }] }).success, false);

  const plan: Plan = {
    id: "plan-1",
    title: "Add bank-c",
    specRevision: "r1",
    createdAt: "2026-11-30T18:00:00Z",
    state: "awaiting-approval",
    steps: [
      {
        id: "apply/restart",
        class: "disruptive",
        title: "Restart",
        unit: null,
        interrupts: "every node",
        loses: null,
        state: "awaiting-approval",
        detail: null,
      },
    ],
    restart: { hosts: ["canton", "splice"], expectedSeconds: 120, stepId: "apply/restart" },
    memory: { beforeMiB: 1, afterMiB: 2, limitMiB: 3 },
    adds: ["bank-c"],
    removes: [],
  };
  assert.deepEqual(PlanSchema.parse(plan), plan);
  assert.equal(PlanSchema.safeParse({ ...plan, steps: [{ id: "x" }] }).success, false);
  assert.equal(PlanSchema.safeParse({ ...plan, state: "paused" }).success, false);
});
