import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NodeError,
  type Actor,
  type LedgerApi,
  type NetworkSnapshot,
  type NetworkSpec,
  type NetworkState,
  type NodeAccess,
  type ObservedStatus,
  type PackageRef,
  type RegisteredRoute,
  type ServerContext,
  type UnitKindName,
  type UnitSnapshot,
  type VettingEntry,
} from "@sandtable/model";
import { hostingSentence, topologyRoutes, TOPOLOGY_TOPICS, type PartyHosting, type TopologySnapshot, type VettingMatrix } from "../shared/index.ts";
import { createTopologyCache } from "./cache.ts";
import { compareVersions, deriveSnapshot } from "./derive.ts";
import topologyModule, { createTopologyModule, TOPOLOGY_ACTOR } from "./index.ts";
import { readTopology, type ReadOptions } from "./read.ts";

// ---------------------------------------------------------------------------------------------
// A network: the sv unit, three validators of which bank-c is parked, and c1, removed earlier.

const SYNC = "global::1220ff";
const PID = {
  sv: "PAR::sv::1220aa",
  "bank-a": "PAR::bank-a::1220bb",
  "bank-b": "PAR::bank-b::1220cc",
  "bank-c": "PAR::bank-c::1220dd",
  c1: "PAR::c1::1220ee",
  other: "PAR::other::1220gg",
} as const;

function unit(id: string, kind: UnitKindName, status: ObservedStatus, participantId: string | null, operatorParty: string | null): UnitSnapshot {
  return {
    id,
    instanceId: `${id}-1`,
    kind,
    status,
    statusDetail: null,
    activity: null,
    intent: status === "stopped" ? "stopped" : "running",
    inSpec: true,
    hosts: ["canton", "splice"],
    portBase: null,
    participantId,
    operatorParty,
    endpoints: [],
  };
}

function network(overrides: Partial<Record<string, Partial<UnitSnapshot>>> = {}): NetworkSnapshot {
  const units = [
    unit("sv", "sv", "running", PID.sv, "sv-op::1220aa"),
    unit("bank-a", "validator", "running", PID["bank-a"], "st-banka-1::1220bb"),
    unit("bank-b", "validator", "running", PID["bank-b"], "st-bankb-1::1220cc"),
    unit("bank-c", "validator", "stopped", PID["bank-c"], "st-bankc-1::1220dd"),
  ].map((u) => ({ ...u, ...overrides[u.id] }));
  return {
    name: "demo",
    instanceId: "net-1",
    layout: "shared",
    specRevision: "rev-1",
    appliedSpecRevision: "rev-1",
    observedAt: "2026-11-30T12:00:00.000Z",
    hosts: [],
    units,
    links: [],
    departed: [{ id: "c1", instanceId: "c1-1", participantId: PID.c1, removedAt: "2026-11-29T12:00:00.000Z" }],
    memory: null,
    apps: [],
  };
}

const spec: NetworkSpec = {
  apiVersion: "sandtable/v1",
  name: "demo",
  stack: "test-stack",
  runtime: { layout: "shared", portBase: 20000 },
  units: [
    { id: "sv", kind: "sv" },
    { id: "bank-a", kind: "validator" },
    { id: "bank-b", kind: "validator" },
    { id: "bank-c", kind: "validator" },
  ],
  seed: {
    parties: [
      { alias: "alice", on: "bank-a" },
      { alias: "bob", on: "bank-b" },
    ],
    users: [],
    dars: [],
  },
};

function unitState(parties: Record<string, string>): NetworkState["units"][string] {
  return { instanceId: "i", kind: "validator", intent: "running", block: 1, parties, seed: {} };
}

const state: NetworkState = {
  stateVersion: 1,
  instanceId: "net-1",
  createdAt: "2026-11-29T00:00:00.000Z",
  appliedSpecRevision: "rev-1",
  units: {
    sv: { ...unitState({}), kind: "sv" },
    "bank-a": unitState({ alice: "alice::1220bb", scratch: "scratch::1220bb" }),
    "bank-b": unitState({ bob: "bob::1220cc" }),
    "bank-c": unitState({}),
  },
  departed: [],
  ready: null,
};

// Which units host each party. Every participant knows every party: topology is shared.
const HOSTING: Record<string, string[]> = {
  "dso::1220aa": ["sv"],
  "sv-op::1220aa": ["sv"],
  "st-banka-1::1220bb": ["bank-a"],
  "st-bankb-1::1220cc": ["bank-b"],
  "st-bankc-1::1220dd": ["bank-c"],
  "alice::1220bb": ["bank-a"],
  "scratch::1220bb": ["bank-a"],
  "bob::1220cc": ["bank-b"],
  "shared::1220bb": ["bank-a", "bank-b"],
  "carol::1220dd": ["bank-c"],
  "dave::1220ee": [],
};

const ref = (packageId: string, name: string | null = null, version: string | null = null): PackageRef => ({ packageId, name, version });
const AMULET_1 = ref("pkg-amulet-1", "splice-amulet", "1.9.0");
const AMULET_10 = ref("pkg-amulet-10", "splice-amulet", "1.10.0");
const APP = ref("pkg-app", "my-app", "1.0.0");

const STORES: Record<string, PackageRef[]> = {
  sv: [AMULET_1, AMULET_10],
  "bank-a": [AMULET_1, AMULET_10, APP],
  "bank-b": [AMULET_1, AMULET_10, APP],
};

// The vetting every participant reports. Entries carry ids only, so names come from the stores.
function vettingView(): VettingEntry[] {
  const entry = (participantId: string, packages: string[]): VettingEntry => ({
    participantId,
    unit: null,
    synchronizerId: SYNC,
    packages: packages.map((id) => ref(id)),
  });
  return [
    entry(PID.sv, ["pkg-amulet-1", "pkg-amulet-10"]),
    entry(PID["bank-a"], ["pkg-amulet-1", "pkg-amulet-10", "pkg-app"]),
    entry(PID["bank-b"], ["pkg-amulet-1", "pkg-amulet-10"]),
    entry(PID["bank-c"], ["pkg-amulet-1", "pkg-amulet-10", "pkg-app"]),
    entry(PID.c1, ["pkg-amulet-1"]),
    entry(PID.other, ["pkg-amulet-1", "pkg-anon"]),
  ];
}

// ---------------------------------------------------------------------------------------------
// Fakes

function fakeLedger(impl: Partial<LedgerApi>): LedgerApi {
  const missing = (name: string) => () => Promise.reject(new Error(`${name} is not faked`));
  return {
    ready: missing("ready"),
    participantId: missing("participantId"),
    connectedSynchronizers: missing("connectedSynchronizers"),
    ledgerEnd: missing("ledgerEnd"),
    latestPrunedOffset: missing("latestPrunedOffset"),
    parties: missing("parties"),
    allocateParty: missing("allocateParty"),
    users: missing("users"),
    createUser: missing("createUser"),
    deleteUser: missing("deleteUser"),
    setPrimaryParty: missing("setPrimaryParty"),
    rights: missing("rights"),
    grantRights: missing("grantRights"),
    revokeRights: missing("revokeRights"),
    uploadDar: missing("uploadDar"),
    packages: missing("packages"),
    vetting: missing("vetting"),
    updatesPage: missing("updatesPage"),
    updateById: missing("updateById"),
    updateByOffset: missing("updateByOffset"),
    recordTimeToOffset: missing("recordTimeToOffset"),
    activeContracts: missing("activeContracts"),
    submit: missing("submit"),
    ...impl,
  };
}

// The ledger a unit of the fixture network answers with. Overrides replace single methods.
function ledgerOf(id: string, overrides: Partial<Record<string, Partial<LedgerApi>>>): LedgerApi {
  const participantId = PID[id as keyof typeof PID];
  return fakeLedger({
    participantId: async () => participantId,
    parties: async () => Object.entries(HOSTING).map(([party, hosts]) => ({ party, local: hosts.includes(id) })),
    packages: async () => STORES[id] ?? [],
    vetting: async () => vettingView(),
    ...overrides[id],
  });
}

interface Harness {
  ctx: ServerContext;
  actors: Actor[];
  calls: string[];
  published: { topic: string; data: unknown }[];
  logs: string[];
}

interface HarnessOptions {
  net?: NetworkSnapshot;
  ledgers?: Partial<Record<string, Partial<LedgerApi>>>;
  stateFails?: boolean;
  // Units node access has no endpoint for: asking for their ledger throws.
  noEndpoint?: string[];
}

function harness(options: HarnessOptions = {}): Harness {
  const actors: Actor[] = [];
  const calls: string[] = [];
  const published: { topic: string; data: unknown }[] = [];
  const logs: string[] = [];
  const nodes: NodeAccess = {
    ledger(id, actor) {
      actors.push(actor);
      if (options.noEndpoint?.includes(id)) throw new NodeError("not-found", `no JSON Ledger API endpoint for ${id}`);
      const api = ledgerOf(id, options.ledgers ?? {});
      // Record each call as "<unit>.<method>".
      return Object.fromEntries(
        Object.entries(api).map(([name, fn]) => [
          name,
          (...args: unknown[]) => {
            calls.push(`${id}.${name}`);
            return (fn as (...a: unknown[]) => unknown)(...args);
          },
        ]),
      ) as unknown as LedgerApi;
    },
    validatorApp: () => {
      throw new Error("not used");
    },
    svApp: () => {
      throw new Error("not used");
    },
    scan: () => {
      throw new Error("not used");
    },
  };
  const ctx: ServerContext = {
    paths: { specDir: "/work", stateDir: "/work/.sandtable/demo" },
    network: {
      snapshot: async () => options.net ?? network(),
      subscribe: () => () => undefined,
      lock: async () => null,
      spec: async () => spec,
      state: async () => {
        if (options.stateFails) throw new Error("state.json is not readable");
        return state;
      },
      env: () => Promise.reject(new Error("not used")),
      token: () => Promise.reject(new Error("not used")),
      change: () => Promise.reject(new Error("not used")),
    },
    nodes,
    collectors: { status: () => [], headers: () => [] },
    events: { publish: (topic, data) => published.push({ topic, data }) },
    log: (message) => logs.push(message),
  };
  return { ctx, actors, calls, published, logs };
}

const options: ReadOptions = { actor: TOPOLOGY_ACTOR, callTimeoutMs: 1_000, vettingSources: 2, now: () => Date.parse("2026-11-30T12:00:05.000Z") };

async function snapshotOf(h: Harness, readOptions: Partial<ReadOptions> = {}): Promise<TopologySnapshot> {
  return deriveSnapshot(await readTopology(h.ctx, { ...options, ...readOptions }));
}

function row(hosting: PartyHosting, party: string) {
  const found = hosting.parties.find((r) => r.party === party);
  assert.ok(found, `party ${party} is listed`);
  return found;
}

function cell(matrix: VettingMatrix, packageId: string, label: string) {
  const index = matrix.columns.findIndex((column) => column.label === label);
  assert.notEqual(index, -1, `column ${label} exists`);
  return matrix.rows.find((r) => r.packageId === packageId)?.cells[index];
}

// ---------------------------------------------------------------------------------------------
// Party hosting

test("party hosting merges every running unit's local parties into one table", async () => {
  const h = harness();
  const { parties } = await snapshotOf(h);

  assert.deepEqual(
    parties.units.map((u) => [u.unit, u.participantId, u.parties.state, u.parties.detail, u.hosted]),
    [
      ["sv", PID.sv, "ok", null, 2],
      ["bank-a", PID["bank-a"], "ok", null, 4],
      ["bank-b", PID["bank-b"], "ok", null, 3],
      // Parked: not asked, and its participant id comes from the network snapshot.
      ["bank-c", PID["bank-c"], "not-running", "parked", null],
    ],
  );
  assert.deepEqual(row(parties, "alice::1220bb"), {
    party: "alice::1220bb",
    hint: "alice",
    alias: "alice",
    aliasOn: "bank-a",
    inSpec: true,
    operatorOf: null,
    hostedOn: ["bank-a"],
    unknownOn: ["bank-c"],
  });
  assert.deepEqual(row(parties, "shared::1220bb").hostedOn, ["bank-a", "bank-b"]);
  assert.equal(row(parties, "scratch::1220bb").inSpec, false, "an alias made outside the spec is not in it");
  assert.equal(row(parties, "st-banka-1::1220bb").operatorOf, "bank-a");
  // Hosted only on the parked unit: no unit that was read hosts it, and bank-c is unknown.
  assert.deepEqual([row(parties, "carol::1220dd").hostedOn, row(parties, "carol::1220dd").unknownOn], [[], ["bank-c"]]);

  assert.deepEqual(
    parties.parties.map((r) => r.alias ?? r.hint),
    ["alice", "bob", "scratch", "st-banka-1", "st-bankb-1", "st-bankc-1", "sv-op", "dso", "shared", "carol", "dave"],
    "aliases first, then operators, then hosted parties, then the rest",
  );
  assert.ok(
    h.actors.every((actor) => actor.userId === "ledger-api-user"),
    "every call is made as Sandtable's admin user",
  );
  assert.ok(!h.calls.some((call) => call.startsWith("bank-c.")), "a parked unit is not asked");
});

test("a unit that cannot be read makes hosting unknown there, never absent", async () => {
  const h = harness({
    net: network({ "bank-c": { status: "running" } }),
    ledgers: {
      "bank-b": { parties: () => Promise.reject(new NodeError("unreachable", "connection refused")) },
      "bank-c": { parties: () => Promise.reject(new NodeError("unauthorized", "token rejected")) },
      sv: { parties: () => Promise.reject(new NodeError("protocol", "unexpected body")) },
    },
  });
  const { parties } = await snapshotOf(h);
  assert.deepEqual(
    parties.units.map((u) => [u.unit, u.parties.state, u.parties.detail]),
    [
      ["sv", "failed", "protocol: unexpected body"],
      ["bank-a", "ok", null],
      ["bank-b", "unreachable", "connection refused"],
      ["bank-c", "unauthorized", "token rejected"],
    ],
  );
  const bob = row(parties, "bob::1220cc");
  assert.deepEqual([bob.hostedOn, bob.unknownOn], [[], ["sv", "bank-b", "bank-c"]]);
  assert.equal(hostingSentence(bob), "No unit that was read hosts it. Unknown on sv, bank-b and bank-c, which were not read.");
  assert.deepEqual(row(parties, "shared::1220bb").hostedOn, ["bank-a"]);
});

test("when every unit answers, a party none of them hosts is said to be hosted by none", async () => {
  const h = harness({ net: network({ "bank-c": { status: "running" } }) });
  const { parties } = await snapshotOf(h);
  const dave = row(parties, "dave::1220ee");
  assert.deepEqual([dave.hostedOn, dave.unknownOn], [[], []]);
  assert.match(hostingSentence(dave), /^No unit of this network hosts it/);
  assert.deepEqual(row(parties, "carol::1220dd").hostedOn, ["bank-c"]);
});

test("a node that does not answer in time counts as unreachable", async () => {
  const never = () => new Promise<never>(() => {});
  const h = harness({ ledgers: { "bank-a": { parties: never, participantId: never, packages: never } } });
  const { parties } = await snapshotOf(h, { callTimeoutMs: 20 });
  const bankA = parties.units.find((u) => u.unit === "bank-a");
  assert.equal(bankA?.parties.state, "unreachable");
  assert.match(bankA?.parties.detail ?? "", /bank-a's parties did not answer within 20 ms/);
  assert.equal(bankA?.participantId, PID["bank-a"], "the recorded participant id stands in for the one the node did not give");
});

test("aliases and operator parties are listed even when no node answers", async () => {
  const down = { parties: () => Promise.reject(new NodeError("unreachable", "down")) };
  const h = harness({ ledgers: { sv: down, "bank-a": down, "bank-b": down } });
  const { parties, vetting } = await snapshotOf(h);
  assert.deepEqual(
    parties.parties.map((r) => [r.alias ?? r.hint, r.hostedOn.length, r.unknownOn.length]),
    [
      ["alice", 0, 4],
      ["bob", 0, 4],
      ["scratch", 0, 4],
      ["st-banka-1", 0, 4],
      ["st-bankb-1", 0, 4],
      ["st-bankc-1", 0, 4],
      ["sv-op", 0, 4],
    ],
  );
  assert.deepEqual(vetting.attempts, [], "units known to be unreachable are not asked for vetting");
});

test("state that cannot be read leaves aliases out and says so in the log", async () => {
  const h = harness({ stateFails: true });
  const { parties } = await snapshotOf(h);
  assert.equal(row(parties, "alice::1220bb").alias, null);
  assert.match(h.logs.join("\n"), /aliases left out, state could not be read: state.json is not readable/);
});

// ---------------------------------------------------------------------------------------------
// The vetting matrix

test("the vetting matrix is read from the sv unit and checked against a validator", async () => {
  const h = harness();
  const { vetting } = await snapshotOf(h);

  assert.deepEqual([vetting.source, vetting.check, vetting.disagreements], ["sv", "bank-a", []]);
  assert.deepEqual(
    h.calls.filter((call) => call.endsWith(".vetting")),
    ["sv.vetting", "bank-a.vetting"],
  );
  assert.deepEqual(vetting.synchronizers, [SYNC]);
  assert.deepEqual(
    vetting.columns.map((c) => [c.label, c.origin, c.participantId]),
    [
      ["sv", "unit", PID.sv],
      ["bank-a", "unit", PID["bank-a"]],
      ["bank-b", "unit", PID["bank-b"]],
      ["bank-c", "unit", PID["bank-c"]],
      ["c1 (departed)", "departed", PID.c1],
      ["other", "foreign", PID.other],
    ],
  );
  assert.deepEqual(
    vetting.rows.map((r) => [r.packageId, r.name, r.version, r.uploadedTo]),
    [
      ["pkg-app", "my-app", "1.0.0", ["bank-a", "bank-b"]],
      ["pkg-amulet-10", "splice-amulet", "1.10.0", ["sv", "bank-a", "bank-b"]],
      ["pkg-amulet-1", "splice-amulet", "1.9.0", ["sv", "bank-a", "bank-b"]],
      ["pkg-anon", null, null, []],
    ],
    "named packages by name and newest version first, names joined from the package stores",
  );
  const app = vetting.rows[0]?.cells.map((c) => c.kind);
  // The parked bank-c's vetting is still on the synchronizer, so it is known.
  assert.deepEqual(app, ["not-vetted", "vetted", "not-vetted", "vetted", "not-vetted", "not-vetted"]);
  assert.deepEqual(cell(vetting, "pkg-amulet-1", "c1 (departed)"), { kind: "vetted" });
});

test("where the two sources disagree, the cell is unknown and the difference is listed", async () => {
  const lagging = () =>
    Promise.resolve(
      vettingView().map((e) => (e.participantId === PID["bank-c"] ? { ...e, packages: e.packages.filter((p) => p.packageId !== "pkg-app") } : e)),
    );
  const h = harness({ ledgers: { "bank-a": { vetting: lagging } } });
  const { vetting } = await snapshotOf(h);
  assert.deepEqual(vetting.disagreements, [{ participantId: PID["bank-c"], synchronizerId: SYNC, onlySource: ["pkg-app"], onlyCheck: [] }]);
  const app = cell(vetting, "pkg-app", "bank-c");
  assert.equal(app?.kind, "unknown");
  assert.match(app?.kind === "unknown" ? app.reason : "", /sv and bank-a disagree: sv lists it as vetted, bank-a does not list it/);
  assert.deepEqual(cell(vetting, "pkg-app", "bank-a"), { kind: "vetted" }, "cells both sources agree on are unaffected");
});

test("a participant missing from one source is unknown in its column", async () => {
  const partial = () => Promise.resolve(vettingView().filter((e) => e.participantId !== PID.other));
  const h = harness({ ledgers: { "bank-a": { vetting: partial } } });
  const { vetting } = await snapshotOf(h);
  assert.deepEqual(vetting.disagreements, [{ participantId: PID.other, synchronizerId: SYNC, onlySource: ["pkg-amulet-1", "pkg-anon"], onlyCheck: [] }]);
  const anon = cell(vetting, "pkg-anon", "other");
  assert.match(anon?.kind === "unknown" ? anon.reason : "", /bank-a has no vetting record for this participant/);
});

test("a source that fails is skipped, and the attempt is recorded", async () => {
  const h = harness({ ledgers: { sv: { vetting: () => Promise.reject(new NodeError("unreachable", "sv is restarting")) } } });
  const { vetting } = await snapshotOf(h);
  assert.deepEqual(
    vetting.attempts.map((a) => [a.unit, a.read.state]),
    [
      ["sv", "unreachable"],
      ["bank-a", "ok"],
      ["bank-b", "ok"],
    ],
  );
  assert.deepEqual([vetting.source, vetting.check], ["bank-a", "bank-b"]);
});

test("with one source the matrix stands unchecked", async () => {
  const h = harness({
    ledgers: {
      "bank-a": { vetting: () => Promise.reject(new NodeError("unreachable", "x")) },
      "bank-b": { parties: () => Promise.reject(new NodeError("unreachable", "x")) },
    },
  });
  const { vetting } = await snapshotOf(h);
  assert.deepEqual([vetting.source, vetting.check], ["sv", null]);
  assert.deepEqual(cell(vetting, "pkg-app", "bank-a"), { kind: "vetted" });
});

test("when no participant gives its vetting, every cell is unknown with the reason", async () => {
  const fail = { vetting: () => Promise.reject(new NodeError("unauthorized", "no admin right")) };
  const h = harness({ ledgers: { sv: fail, "bank-a": fail, "bank-b": fail } });
  const { vetting } = await snapshotOf(h);
  assert.deepEqual([vetting.source, vetting.synchronizers], [null, []]);
  assert.deepEqual(
    vetting.columns.map((c) => [c.label, c.synchronizerId]),
    [
      ["sv", null],
      ["bank-a", null],
      ["bank-b", null],
      ["bank-c", null],
    ],
  );
  assert.deepEqual(
    vetting.rows.map((r) => r.packageId),
    ["pkg-app", "pkg-amulet-10", "pkg-amulet-1"],
    "rows still come from the package stores",
  );
  const reasons = new Set(vetting.rows.flatMap((r) => r.cells.map((c) => (c.kind === "unknown" ? c.reason : c.kind))));
  assert.equal(reasons.size, 1);
  assert.match([...reasons][0] ?? "", /^Vetting could not be read\. sv refused Sandtable's user: no admin right\./);
});

test("a unit whose participant id is unknown has unknown cells, and its vetting shows as a foreign participant", async () => {
  const h = harness({ net: network({ "bank-c": { participantId: null } }) });
  const { vetting } = await snapshotOf(h);
  const bankC = cell(vetting, "pkg-app", "bank-c");
  assert.match(
    bankC?.kind === "unknown" ? bankC.reason : "",
    /The participant id of bank-c is not known.*bank-c was not read, because it is not running: parked\./,
  );
  assert.ok(vetting.columns.some((c) => c.origin === "foreign" && c.participantId === PID["bank-c"]));
});

test("a vetting entry that names its unit fills in a participant id nobody else knows", async () => {
  const named = () => Promise.resolve(vettingView().map((e) => (e.participantId === PID["bank-c"] ? { ...e, unit: "bank-c" } : e)));
  const h = harness({ net: network({ "bank-c": { participantId: null } }), ledgers: { sv: { vetting: named }, "bank-a": { vetting: named } } });
  const { vetting } = await snapshotOf(h);
  assert.deepEqual(cell(vetting, "pkg-app", "bank-c"), { kind: "vetted" });
  assert.ok(!vetting.columns.some((c) => c.origin === "foreign" && c.participantId === PID["bank-c"]));
});

test("a vetting entry that names a departed unit does not take it for a current one", async () => {
  const named = () => Promise.resolve(vettingView().map((e) => (e.participantId === PID.c1 ? { ...e, unit: "c1" } : e)));
  const h = harness({ ledgers: { sv: { vetting: named }, "bank-a": { vetting: named } } });
  const { vetting } = await snapshotOf(h);
  assert.deepEqual(cell(vetting, "pkg-amulet-1", "c1 (departed)"), { kind: "vetted" });
});

test("node access that cannot give a unit's ledger makes that unit's read failed", async () => {
  const h = harness({ noEndpoint: ["bank-b"] });
  const { parties, vetting } = await snapshotOf(h);
  const bankB = parties.units.find((u) => u.unit === "bank-b");
  assert.deepEqual(
    [bankB?.parties, bankB?.packages],
    [
      { state: "failed", detail: "not-found: no JSON Ledger API endpoint for bank-b" },
      { state: "failed", detail: "not-found: no JSON Ledger API endpoint for bank-b" },
    ],
  );
  assert.deepEqual(row(parties, "bob::1220cc").unknownOn, ["bank-b", "bank-c"]);
  assert.deepEqual([vetting.source, vetting.check], ["sv", "bank-a"]);
});

test("versions compare by their numbers", () => {
  assert.ok(compareVersions("1.10.0", "1.9.0") > 0);
  assert.ok(compareVersions("1.0.0", "1.0.0") === 0);
  assert.ok(compareVersions("1.0.0-rc1", "1.0.0-rc2") < 0);
});

// ---------------------------------------------------------------------------------------------
// The cache and the module

test("the cache answers from one read within its time to live, and shares a read in progress", async () => {
  let clock = 0;
  let reads = 0;
  let release: (() => void) | null = null;
  const h = harness();
  const base = await snapshotOf(h);
  const published: unknown[] = [];
  const cache = createTopologyCache({
    ttlMs: 1_000,
    now: () => clock,
    read: async () => {
      reads += 1;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { ...base, parties: { ...base.parties, readAt: `t${reads}` } };
    },
    publish: (_ctx, snapshot) => published.push(snapshot),
  });

  const first = cache.get(h.ctx);
  const second = cache.get(h.ctx);
  const joined = cache.refresh(h.ctx);
  (release as (() => void) | null)?.();
  assert.equal(await first, await second);
  assert.equal(await first, await joined);
  assert.equal(reads, 1);

  clock = 999;
  assert.equal((await cache.get(h.ctx)).parties.readAt, "t1", "still fresh");
  assert.equal(reads, 1);

  clock = 1_000;
  const third = cache.get(h.ctx);
  (release as (() => void) | null)?.();
  assert.equal((await third).parties.readAt, "t2", "stale after the time to live");

  const forced = cache.refresh(h.ctx);
  (release as (() => void) | null)?.();
  assert.equal((await forced).parties.readAt, "t3", "a refresh reads even when fresh");
  assert.equal(published.length, 1, "only a read whose content changed is published");
});

test("a failed read is not cached", async () => {
  let fail = true;
  const h = harness();
  const base = await snapshotOf(h);
  const cache = createTopologyCache({
    ttlMs: 60_000,
    now: () => 0,
    read: async () => {
      if (fail) throw new Error("network service unavailable");
      return base;
    },
    publish: () => {},
  });
  await assert.rejects(cache.get(h.ctx), /network service unavailable/);
  fail = false;
  assert.equal(await cache.get(h.ctx), base);
});

function call(routes: readonly RegisteredRoute[], path: string, method: string, ctx: ServerContext, query: Record<string, string> = {}): Promise<unknown> {
  const found = routes.find((r) => r.path === path && r.method === method);
  assert.ok(found, `${method} ${path} is registered`);
  return found.handle({ params: {}, body: undefined, query, signal: new AbortController().signal }, ctx);
}

test("parties and vetting take app: the parties hosted on its validators and their columns, and an app the network lacks is refused", async () => {
  const net = {
    ...network(),
    apps: [{ id: "bank", title: "Bank", source: { kind: "path" as const, path: "b.json" }, validators: ["bank-a"], parties: [], users: [], dars: [] }],
  };
  const h = harness({ net });
  const module = createTopologyModule({ ttlMs: 60_000, now: () => Date.parse("2026-11-30T12:00:00.000Z") });
  const parties = (await call(module.routes, "/api/topology/parties", "GET", h.ctx, { app: "bank" })) as PartyHosting;
  assert.ok(parties.parties.length > 0);
  assert.ok(parties.parties.every((row) => row.hostedOn.includes("bank-a")));
  assert.deepEqual(
    parties.units.map((read) => read.unit),
    ["bank-a"],
  );
  const vetting = (await call(module.routes, "/api/topology/vetting", "GET", h.ctx, { app: "bank" })) as VettingMatrix;
  assert.ok(vetting.columns.every((column) => column.unit === "bank-a"));
  assert.ok(vetting.rows.every((row) => row.uploadedTo.includes("bank-a")));
  await assert.rejects(call(module.routes, "/api/topology/parties", "GET", h.ctx, { app: "dex" }), /no app dex: its apps are bank/);
});

test("the module is named topology and serves its routes under /api/topology", () => {
  assert.equal(topologyModule.name, "topology");
  assert.deepEqual(
    topologyModule.routes.map((r) => `${r.method} ${r.path}`),
    Object.values(topologyRoutes).map((r) => `${r.method} ${r.path}`),
  );
  assert.ok(topologyModule.routes.every((r) => r.path.startsWith("/api/topology/") && r.body === undefined));
});

test("the routes filter by unit, party, and package, and a refresh publishes on the topic", async () => {
  const h = harness();
  const module = createTopologyModule({ ttlMs: 60_000, now: () => Date.parse("2026-11-30T12:00:00.000Z") });

  const onBankA = (await call(module.routes, "/api/topology/parties", "GET", h.ctx, { unit: "bank-a" })) as PartyHosting;
  assert.deepEqual(
    onBankA.parties.map((r) => r.alias ?? r.hint),
    ["alice", "scratch", "st-banka-1", "shared"],
  );
  assert.equal(onBankA.units.length, 4, "the units and their read state stay in a filtered answer");

  const alice = (await call(module.routes, "/api/topology/parties", "GET", h.ctx, { party: "ALI" })) as PartyHosting;
  assert.deepEqual(
    alice.parties.map((r) => r.party),
    ["alice::1220bb"],
  );

  const app = (await call(module.routes, "/api/topology/vetting", "GET", h.ctx, { package: "my-app" })) as VettingMatrix;
  assert.deepEqual(
    app.rows.map((r) => r.packageId),
    ["pkg-app"],
  );

  const reads = h.calls.filter((c) => c === "sv.parties").length;
  assert.equal(reads, 1, "three requests, one read");
  assert.deepEqual(
    h.published.map((p) => p.topic),
    [TOPOLOGY_TOPICS.snapshot],
  );

  const refreshed = (await call(module.routes, "/api/topology/refresh", "POST", h.ctx)) as TopologySnapshot;
  assert.equal(h.calls.filter((c) => c === "sv.parties").length, 2);
  assert.equal(refreshed.vetting.rows.length, 4);
  assert.equal(h.published.length, 1, "nothing changed, so nothing more is published");

  // `refresh=true` on a GET route (the CLI's --refresh) reads from the nodes even while the cache is fresh.
  await call(module.routes, "/api/topology/parties", "GET", h.ctx, { refresh: "true", unit: "bank-a" });
  assert.equal(h.calls.filter((c) => c === "sv.parties").length, 3);
  await call(module.routes, "/api/topology/vetting", "GET", h.ctx, { refresh: "true" });
  assert.equal(h.calls.filter((c) => c === "sv.parties").length, 4);
  await call(module.routes, "/api/topology/vetting", "GET", h.ctx, { refresh: "false" });
  assert.equal(h.calls.filter((c) => c === "sv.parties").length, 4, "anything but true answers from the cache");
});
