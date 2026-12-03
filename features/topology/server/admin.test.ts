// The M3 views, members and the transaction timeline, over the testkit's FakeAdmin: reads, the
// derivation's rules about unknown versus missing, and the routes.

import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  NetworkSnapshot,
  NodeAccess,
  ObservedStatus,
  RegisteredRoute,
  ServerContext,
  TopologyStoreRef,
  UnitKindName,
  UnitSnapshot,
} from "@sandtable/model";
import { TOPOLOGY_MAPPING_KINDS } from "@sandtable/model";
import { FakeAdmin, FakeClock } from "@sandtable/testkit";
import {
  describeMapping,
  presentPropagation,
  topologyRoutes,
  TOPOLOGY_TOPICS,
  type AdminTopology,
  type TopologyMembers,
  type TopologyTimeline,
} from "../shared/index.ts";
import { deriveAdminTopology, storeKeyOf } from "./admin-derive.ts";
import { readAdminTopology } from "./admin-read.ts";
import { createTopologyModule } from "./index.ts";

const SYNC = "global-domain::1220ff";
const STORE: TopologyStoreRef = { kind: "synchronizer", synchronizerId: SYNC, physical: false };
const PHYSICAL: TopologyStoreRef = { kind: "synchronizer", synchronizerId: `${SYNC}::34-0`, physical: true };
const SEQ = "sequencer::1220ff";
const MED = "mediator::1220ff";

function unit(id: string, kind: UnitKindName, status: ObservedStatus, participantId: string | null): UnitSnapshot {
  return {
    id,
    instanceId: `${id}-1`,
    kind,
    status,
    statusDetail: null,
    activity: null,
    intent: status === "stopped" ? "stopped" : "running",
    inSpec: true,
    hosts: ["canton"],
    portBase: null,
    participantId,
    operatorParty: null,
    endpoints: [],
  };
}

interface World {
  admin: FakeAdmin;
  network: NetworkSnapshot;
  uid: Record<"global" | "bank-a" | "bank-b" | "c1" | "other", string>;
}

// The sv unit with its sequencer and mediator, bank-a and bank-b running, bank-c parked, and c1
// removed earlier. Participant ids in the snapshot carry "PAR::"; topology names uids without it.
function world(): World {
  const admin = new FakeAdmin({ clock: new FakeClock("2026-11-30T12:00:00Z", { stepMs: 1000 }) });
  const uid = {
    global: admin.addNode("global", "participant"),
    "bank-a": admin.addNode("bank-a", "participant"),
    "bank-b": admin.addNode("bank-b", "participant"),
    c1: "c1::1220c1",
    other: "other::1220ee",
  };
  admin.addNode("global", "sequencer");
  admin.addNode("global", "mediator");
  const network: NetworkSnapshot = {
    name: "demo",
    instanceId: "net-1",
    layout: "shared",
    specRevision: "rev-1",
    appliedSpecRevision: "rev-1",
    observedAt: "2026-11-30T12:00:00.000Z",
    hosts: [],
    units: [
      unit("global", "sv", "running", `PAR::${uid.global}`),
      unit("bank-a", "validator", "running", `PAR::${uid["bank-a"]}`),
      unit("bank-b", "validator", "running", uid["bank-b"]),
      unit("bank-c", "validator", "stopped", "PAR::bank-c::1220cc"),
    ],
    links: [],
    departed: [{ id: "c1", instanceId: "c1-1", participantId: `PAR::${uid.c1}`, removedAt: "2026-11-29T12:00:00.000Z" }],
    memory: null,
    apps: [],
  };

  const everyone = [
    { unit: "global", node: "participant" },
    { unit: "global", node: "sequencer" },
    { unit: "global", node: "mediator" },
    { unit: "bank-a", node: "participant" },
    { unit: "bank-b", node: "participant" },
  ] as const;
  admin.publish(
    admin.transaction({ store: STORE, content: { kind: "sequencer-state", synchronizerId: SYNC, threshold: 1, active: [SEQ], observers: [] } }),
    everyone,
  );
  admin.publish(
    admin.transaction({ store: STORE, content: { kind: "mediator-state", synchronizerId: SYNC, group: 0, threshold: 1, active: [MED], observers: [] } }),
    everyone,
  );
  for (const participant of [uid.global, uid["bank-a"], uid["bank-b"], uid.c1, uid.other]) {
    admin.publish(
      admin.transaction({
        store: STORE,
        content: {
          kind: "synchronizer-trust-certificate",
          participant,
          synchronizerId: SYNC,
          featureFlags: participant === uid["bank-a"] ? ["enable-multi-synchronizer"] : [],
        },
      }),
      everyone,
    );
  }
  // alice moves from bank-a to bank-b: serial 2 has reached the SV's participant and sequencer only.
  const alice = (serial: number, on: string) =>
    admin.transaction({
      store: STORE,
      serial,
      content: {
        kind: "party-to-participant",
        party: "alice::1220aa",
        threshold: 1,
        participants: [{ participant: on, permission: "submission", state: "active" }],
      },
    });
  admin.publish(alice(1, uid["bank-a"]), everyone);
  admin.publish(alice(2, uid["bank-b"]), [
    { unit: "global", node: "participant" },
    { unit: "global", node: "sequencer" },
  ]);
  // bank-a's own vetting, in its authorized store only.
  admin.record(
    "bank-a",
    "participant",
    admin.transaction({ store: { kind: "authorized" }, content: { kind: "vetted-packages", participant: uid["bank-a"], packages: [] } }),
  );
  return { admin, network, uid };
}

function contextOf(network: NetworkSnapshot, admin: FakeAdmin | null, published: { topic: string; data: unknown }[] = []): ServerContext {
  const unused = () => {
    throw new Error("not used");
  };
  const nodes: NodeAccess = {
    ledger: unused,
    validatorApp: unused,
    svApp: unused,
    scan: unused,
    ...(admin === null ? {} : { admin: (id: string) => admin.api(id) }),
  };
  return {
    paths: { specDir: "/work", stateDir: "/work/.sandtable/demo" },
    network: {
      snapshot: async () => network,
      spec: () => Promise.reject(new Error("not used")),
      state: () => Promise.reject(new Error("not used")),
      env: () => Promise.reject(new Error("not used")),
      token: () => Promise.reject(new Error("not used")),
      change: () => Promise.reject(new Error("not used")),
      subscribe: () => () => undefined,
      lock: async () => null,
    },
    nodes,
    collectors: { status: () => [], headers: () => [] },
    events: { publish: (topic, data) => published.push({ topic, data }) },
    log: () => {},
  };
}

const readOptions = { callTimeoutMs: 1000, concurrency: 4, now: () => Date.parse("2026-11-30T12:05:00.000Z") };

async function topologyOf(w: World, admin: FakeAdmin | null = w.admin): Promise<AdminTopology> {
  return deriveAdminTopology(await readAdminTopology(contextOf(w.network, admin), readOptions));
}

const SYNC_KEY = `synchronizer:${SYNC}`;
const READERS_OF_SYNC = ["global/participant", "global/sequencer", "global/mediator", "bank-a/participant", "bank-b/participant"];

test("every running node is read; a parked unit is not asked", async () => {
  const w = world();
  const { timeline } = await topologyOf(w);
  assert.deepEqual(
    timeline.readers.map((reader) => [reader.id, reader.label, reader.read.state]),
    [
      ["global/participant", "global", "ok"],
      ["global/sequencer", "global sequencer", "ok"],
      ["global/mediator", "global mediator", "ok"],
      ["bank-a/participant", "bank-a", "ok"],
      ["bank-b/participant", "bank-b", "ok"],
      ["bank-c/participant", "bank-c", "not-running"],
    ],
  );
  assert.ok(!w.admin.callLog().some((call) => call.startsWith("bank-c")));
  // Every store of every node, every mapping kind, whole history.
  assert.equal(w.admin.calls.filter((call) => call.method.startsWith("transactions")).length, (5 + 5) * TOPOLOGY_MAPPING_KINDS.length);
  assert.deepEqual(
    timeline.stores.map((store) => [store.key, store.readers]),
    [
      [SYNC_KEY, READERS_OF_SYNC],
      ["authorized:global/participant", ["global/participant"]],
      ["authorized:global/sequencer", ["global/sequencer"]],
      ["authorized:global/mediator", ["global/mediator"]],
      ["authorized:bank-a/participant", ["bank-a/participant"]],
      ["authorized:bank-b/participant", ["bank-b/participant"]],
    ],
  );
});

test("the timeline shows a change propagating: held, not there yet, or unknown, per node", async () => {
  const w = world();
  w.admin.failNext({ unit: "bank-b", method: `transactions party-to-participant ${SYNC_KEY}`, reason: "unreachable", message: "no answer" });
  const { timeline } = await topologyOf(w);
  const alice = timeline.entries.filter((entry) => entry.key === "alice::1220aa");
  assert.deepEqual(
    alice.map((entry) => [entry.serial, entry.seenBy, entry.missingAt, entry.unknownAt]),
    [
      [2, ["global/participant", "global/sequencer"], ["global/mediator", "bank-a/participant"], ["bank-b/participant", "bank-c/participant"]],
      [1, ["global/participant", "global/sequencer", "global/mediator", "bank-a/participant"], [], ["bank-b/participant", "bank-c/participant"]],
    ],
  );
  // Serial 1 ended on the nodes that hold serial 2; the first reader in network order says so.
  assert.notEqual(alice[1]?.validUntil, null);
  assert.deepEqual(alice[0]?.units, ["bank-b"]);
  assert.deepEqual(alice[1]?.units, ["bank-a"]);
  assert.deepEqual(timeline.failures, [
    { reader: "bank-b/participant", store: SYNC_KEY, mapping: "party-to-participant", read: { state: "unreachable", detail: "no answer" } },
  ]);
  // Newest first.
  const times = timeline.entries.map((entry) => entry.validFrom);
  assert.deepEqual(times, [...times].sort().reverse());
  const label = (reader: string) => timeline.readers.find((r) => r.id === reader)?.label ?? reader;
  assert.equal(presentPropagation(alice[0]!, label).tone, "unknown");
  assert.match(presentPropagation(alice[0]!, label).title, /Not on global mediator and bank-a, whose store was read\. Unknown on bank-b and bank-c/);
});

test("an authorized store belongs to its node; its rows are not compared with other nodes", async () => {
  const w = world();
  const { timeline } = await topologyOf(w);
  const vetting = timeline.entries.find((entry) => entry.mapping === "vetted-packages");
  assert.equal(vetting?.store, "authorized:bank-a/participant");
  assert.deepEqual([vetting?.seenBy, vetting?.missingAt, vetting?.unknownAt], [["bank-a/participant"], [], []]);
  assert.deepEqual(vetting?.units, ["bank-a"]);
});

test("members per synchronizer: sequencers, mediators, and participants with their units", async () => {
  const w = world();
  const { members } = await topologyOf(w);
  assert.equal(members.synchronizers.length, 1);
  const sync = members.synchronizers[0]!;
  assert.equal(sync.synchronizerId, SYNC);
  assert.deepEqual(
    sync.sequencers.map((row) => [row.member, row.standing, row.origin, row.seenBy.length, row.unknownAt]),
    [[SEQ, "active", "synchronizer", 5, ["bank-c/participant"]]],
  );
  assert.deepEqual(
    sync.mediators.map((row) => [row.member, row.group, row.standing]),
    [[MED, 0, "active"]],
  );
  assert.deepEqual(
    sync.participants.map((row) => [row.unit, row.origin, row.featureFlags]),
    [
      ["global", "unit", []],
      ["bank-a", "unit", ["enable-multi-synchronizer"]],
      ["bank-b", "unit", []],
      ["c1", "departed", []],
      [null, "foreign", []],
    ],
  );
  assert.equal(sync.participants[1]?.serial, 1);
  assert.match(sync.participants[1]?.since ?? "", /^2026-11-30T12:00:\d\d\.\d{6}Z$/);
});

test("a member only some nodes list is missing on the others; a node whose list failed is unknown", async () => {
  const w = world();
  const late = w.admin.transaction({
    store: STORE,
    content: { kind: "synchronizer-trust-certificate", participant: "late::1220dd", synchronizerId: SYNC, featureFlags: [] },
  });
  w.admin.publish(late, [
    { unit: "global", node: "sequencer" },
    { unit: "global", node: "participant" },
  ]);
  w.admin.failNext({ unit: "bank-a", method: `transactions synchronizer-trust-certificate ${SYNC_KEY}`, reason: "unauthorized" });
  const { members } = await topologyOf(w);
  const row = members.synchronizers[0]?.participants.find((entry) => entry.member === "late::1220dd");
  assert.deepEqual(
    [row?.seenBy, row?.missingAt, row?.unknownAt],
    [
      ["global/participant", "global/sequencer"],
      ["global/mediator", "bank-b/participant"],
      ["bank-a/participant", "bank-c/participant"],
    ],
  );
});

test("a removed trust certificate is no longer a member; its history stays in the timeline", async () => {
  const w = world();
  const removal = w.admin.transaction({
    store: STORE,
    serial: 2,
    operation: "remove",
    content: { kind: "synchronizer-trust-certificate", participant: w.uid.other, synchronizerId: SYNC, featureFlags: [] },
  });
  for (const reader of READERS_OF_SYNC) {
    const [id, node] = reader.split("/") as [string, "participant" | "sequencer" | "mediator"];
    w.admin.record(id, node, removal);
  }
  const { members, timeline } = await topologyOf(w);
  assert.equal(
    members.synchronizers[0]?.participants.some((row) => row.member === w.uid.other),
    false,
  );
  assert.deepEqual(
    timeline.entries.filter((entry) => entry.key.startsWith(w.uid.other)).map((entry) => [entry.serial, entry.operation]),
    [
      [2, "remove"],
      [1, "add-replace"],
    ],
  );
});

test("a store named by its physical id on one node is the same store as the logical id on another", async () => {
  const w = world();
  w.admin.record(
    "global",
    "sequencer",
    w.admin.transaction({ store: PHYSICAL, content: { kind: "sequencer-state", synchronizerId: SYNC, threshold: 1, active: [SEQ], observers: [] } }),
  );
  assert.equal(storeKeyOf(PHYSICAL, "x"), storeKeyOf(STORE, "y"));
  const { timeline } = await topologyOf(w);
  assert.equal(timeline.stores.filter((store) => store.kind === "synchronizer").length, 1);
});

test("a node whose stores cannot be listed is unknown everywhere on the synchronizer, never missing", async () => {
  const w = world();
  w.admin.failNext({ unit: "bank-a", method: "stores", reason: "unreachable", message: "connection refused" });
  const { members, timeline } = await topologyOf(w);
  assert.deepEqual(timeline.readers.find((reader) => reader.id === "bank-a/participant")?.read, { state: "unreachable", detail: "connection refused" });
  const sequencer = members.synchronizers[0]?.sequencers[0];
  assert.ok(sequencer?.unknownAt.includes("bank-a/participant"));
  assert.ok(!sequencer?.missingAt.includes("bank-a/participant"));
  assert.ok(!timeline.stores.some((store) => store.key === "authorized:bank-a/participant"));
});

test("without an Admin API every node is unknown, and nothing is said to be missing", async () => {
  const w = world();
  const { members, timeline } = await topologyOf(w, null);
  assert.ok(
    timeline.readers
      .filter((reader) => reader.status === "running")
      .every((reader) => reader.read.state === "failed" && /no Admin API/.test(reader.read.detail ?? "")),
  );
  assert.deepEqual(timeline.entries, []);
  assert.deepEqual(members.synchronizers, []);
});

test("descriptions name what a mapping says", () => {
  assert.equal(
    describeMapping({
      kind: "party-to-participant",
      party: "alice::1220aa",
      threshold: 1,
      participants: [{ participant: "bank-a::1220bb", permission: "observation", state: "onboarding" }],
    }),
    "alice::1220aa on bank-a::1220bb (observation, onboarding), threshold 1",
  );
  assert.equal(
    describeMapping({ kind: "sequencer-state", synchronizerId: SYNC, threshold: 1, active: [SEQ], observers: [] }),
    "1 active sequencers, 0 observing, threshold 1",
  );
});

// ---------------------------------------------------------------------------------------------
// Routes

function routeOf(module: { routes: RegisteredRoute[] }, def: { method: string; path: string }): RegisteredRoute {
  const found = module.routes.find((r) => r.method === def.method && r.path === def.path);
  assert.ok(found, `${def.method} ${def.path} is registered`);
  return found;
}

async function call<T>(route: RegisteredRoute, ctx: ServerContext, query: Record<string, string> = {}): Promise<T> {
  return (await route.handle({ params: {}, body: undefined, query, signal: new AbortController().signal }, ctx)) as T;
}

test("routes: members and transactions answer from one read, filtered; a refresh publishes only changes", async () => {
  const w = world();
  const published: { topic: string; data: unknown }[] = [];
  const ctx = contextOf(w.network, w.admin, published);
  let clock = Date.parse("2026-11-30T12:05:00.000Z");
  const module = createTopologyModule({ now: () => clock, adminTtlMs: 10_000, callTimeoutMs: 1000 });

  const members = await call<TopologyMembers>(routeOf(module, topologyRoutes.members), ctx, { synchronizer: "global-domain" });
  assert.equal(members.synchronizers.length, 1);
  assert.deepEqual((await call<TopologyMembers>(routeOf(module, topologyRoutes.members), ctx, { synchronizer: "elsewhere" })).synchronizers, []);
  const reads = w.admin.calls.length;

  const parties = await call<TopologyTimeline>(routeOf(module, topologyRoutes.transactions), ctx, { mapping: "party-to-participant", unit: "bank-b" });
  assert.deepEqual(
    parties.entries.map((entry) => entry.serial),
    [2],
  );
  const newest = await call<TopologyTimeline>(routeOf(module, topologyRoutes.transactions), ctx, { limit: "2" });
  assert.equal(newest.entries.length, 2);
  assert.equal(w.admin.calls.length, reads, "answered from the cached read");
  assert.equal(published.filter((entry) => entry.topic === TOPOLOGY_TOPICS.admin).length, 1);

  clock += 1000;
  await call<AdminTopology>(routeOf(module, topologyRoutes.adminRefresh), ctx);
  assert.ok(w.admin.calls.length > reads, "a refresh reads again");
  assert.equal(published.filter((entry) => entry.topic === TOPOLOGY_TOPICS.admin).length, 1, "nothing changed, so nothing is published");

  w.admin.record(
    "bank-a",
    "participant",
    w.admin.transaction({ store: { kind: "authorized" }, serial: 2, content: { kind: "vetted-packages", participant: w.uid["bank-a"], packages: [] } }),
  );
  await call<AdminTopology>(routeOf(module, topologyRoutes.adminRefresh), ctx);
  assert.equal(published.filter((entry) => entry.topic === TOPOLOGY_TOPICS.admin).length, 2);
});
