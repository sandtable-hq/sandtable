import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError, type TopologyStoreRef } from "@sandtable/model";
import { FakeClock } from "./clock.ts";
import { adminTime, FakeAdmin, topologyKeyOf, withAdmin } from "./fake-admin.ts";
import { FakeNodeAccess } from "./fake-nodes.ts";

const SYNC = "global-domain::1220aa";
const store: TopologyStoreRef = { kind: "synchronizer", synchronizerId: SYNC, physical: false };

function world() {
  const clock = new FakeClock("2026-11-30T12:00:00Z", { stepMs: 1000 });
  const admin = new FakeAdmin({ clock });
  const sv = admin.addNode("global", "participant");
  admin.addNode("global", "sequencer");
  const bank = admin.addNode("bank-a", "participant");
  return { admin, sv, bank, clock };
}

test("a transaction recorded on several nodes is in each node's synchronizer store; a later serial ends the earlier one", async () => {
  const { admin, bank } = world();
  const first = admin.transaction({
    store,
    content: {
      kind: "party-to-participant",
      party: "alice::1220",
      threshold: 1,
      participants: [{ participant: bank, permission: "submission", state: "active" }],
    },
  });
  admin.publish(first, [
    { unit: "global", node: "participant" },
    { unit: "global", node: "sequencer" },
    { unit: "bank-a", node: "participant" },
  ]);
  const second = admin.transaction({ store, serial: 2, content: { ...first.content, threshold: 1 } as typeof first.content });
  admin.record("global", "sequencer", second);

  const sequencer = admin.api("global").sequencer.topology;
  assert.deepEqual(await sequencer.stores(), [{ kind: "authorized" }, store]);
  const history = await sequencer.transactions({ store, mapping: "party-to-participant", time: "history" });
  assert.deepEqual(
    history.map((row) => [row.serial, row.validUntil]),
    [
      [1, second.validFrom],
      [2, null],
    ],
  );
  const head = await sequencer.transactions({ store, mapping: "party-to-participant" });
  assert.deepEqual(
    head.map((row) => row.serial),
    [2],
  );
  // bank-a has not seen serial 2 yet: propagation.
  assert.deepEqual(
    (await admin.api("bank-a").participant.topology.transactions({ store, mapping: "party-to-participant" })).map((row) => row.serial),
    [1],
  );
  assert.equal(first.key, "alice::1220");
  assert.equal(first.validFrom, adminTime("2026-11-30T12:00:00Z"));
  assert.match(first.validFrom, /\.\d{6}Z$/);
});

test("filters match the kind's filtered field by prefix", async () => {
  const { admin, bank, sv } = world();
  for (const participant of [bank, sv]) {
    admin.record(
      "global",
      "participant",
      admin.transaction({ store, content: { kind: "synchronizer-trust-certificate", participant, synchronizerId: SYNC, featureFlags: [] } }),
    );
  }
  const topology = admin.api("global").participant.topology;
  const rows = await topology.transactions({ store, mapping: "synchronizer-trust-certificate", filter: "bank-a" });
  assert.deepEqual(
    rows.map((row) => row.key),
    [topologyKeyOf({ kind: "synchronizer-trust-certificate", participant: bank, synchronizerId: SYNC, featureFlags: [] })],
  );
});

test("a missing node, a node that is down, a missing store, and a scripted fault are NodeErrors", async () => {
  const { admin } = world();
  await assert.rejects(admin.api("bank-a").sequencer.topology.stores(), (error: unknown) => error instanceof NodeError && error.code === "NO_ENDPOINT");
  admin.setNodeStatus("bank-a", "participant", "down");
  await assert.rejects(admin.api("bank-a").participant.status(), (error: unknown) => error instanceof NodeError && error.reason === "unreachable");
  await assert.rejects(
    admin.api("global").participant.topology.transactions({ store, mapping: "sequencer-state" }),
    (error: unknown) => error instanceof NodeError && error.reason === "not-found",
  );
  admin.failNext({ unit: "global", method: "transactions", reason: "unauthorized" });
  await assert.rejects(
    admin.api("global").participant.topology.transactions({ store: { kind: "authorized" }, mapping: "owner-to-key" }),
    (error: unknown) => error instanceof NodeError && error.reason === "unauthorized",
  );
  assert.deepEqual(await admin.api("global").participant.topology.transactions({ store: { kind: "authorized" }, mapping: "owner-to-key" }), []);
  assert.ok(admin.callLog().includes("global/participant transactions owner-to-key authorized"));
});

test("disconnect takes a participant offline; reconnect brings it back unless the synchronizer does not answer", async () => {
  const { admin } = world();
  admin.register("bank-a", { alias: "global", synchronizerId: SYNC });
  const participant = admin.api("bank-a").participant;
  await participant.disconnect("global");
  assert.equal((await participant.synchronizers())[0]?.connected, false);
  assert.deepEqual((await participant.status()).synchronizers, []);
  admin.setSynchronizerReachable(SYNC, false);
  assert.equal(await participant.reconnect("global"), false);
  admin.setSynchronizerReachable(SYNC, true);
  assert.equal(await participant.reconnect("global"), true);
  assert.equal((await participant.synchronizers())[0]?.connected, true);
  await assert.rejects(participant.disconnect("other"), (error: unknown) => error instanceof NodeError && error.reason === "not-found");
});

test("a restarted participant connects again to its active registrations, except manual-connect ones and unreachable ones", async () => {
  const { admin } = world();
  admin.register("bank-a", { alias: "global", synchronizerId: SYNC, connected: false });
  admin.register("bank-a", { alias: "manual", synchronizerId: "manual::1220bb", connected: false, manualConnect: true });
  admin.register("bank-a", { alias: "away", synchronizerId: "away::1220cc", connected: false });
  admin.register("bank-a", { alias: "old", synchronizerId: "old::1220dd", connected: false, status: "inactive" });
  admin.setSynchronizerReachable("away::1220cc", false);
  admin.restartParticipant("bank-a");
  assert.deepEqual(
    admin.connectionsOf("bank-a").map((connection) => [connection.alias, connection.connected]),
    [
      ["global", true],
      ["manual", false],
      ["away", false],
      ["old", false],
    ],
  );
});

test("a participant that reconnects by itself undoes every disconnect at once, until told to stop", async () => {
  const { admin } = world();
  admin.register("bank-a", { alias: "global", synchronizerId: SYNC });
  const participant = admin.api("bank-a").participant;
  admin.reconnectsBySelf("bank-a");
  await participant.disconnect("global");
  assert.equal((await participant.synchronizers())[0]?.connected, true);
  admin.reconnectsBySelf("bank-a", false);
  await participant.disconnect("global");
  assert.equal((await participant.synchronizers())[0]?.connected, false);
});

test("traffic is what was set, and unknown otherwise", async () => {
  const { admin } = world();
  const state = {
    synchronizerId: SYNC,
    extraTrafficPurchased: 0,
    extraTrafficConsumed: 0,
    baseTrafficRemainder: 400000,
    lastConsumedCost: 0,
    at: adminTime("2026-11-30T12:00:00Z"),
    serial: null,
  };
  admin.setTraffic("bank-a", state);
  assert.deepEqual(await admin.api("bank-a").participant.traffic(SYNC), state);
  await assert.rejects(admin.api("bank-a").participant.traffic("other"), (error: unknown) => error instanceof NodeError && error.reason === "not-found");
});

test("withAdmin gives another node access an admin and keeps its own methods working", async () => {
  const nodes = new FakeNodeAccess({ clock: new FakeClock() });
  const { admin } = world();
  const both = withAdmin(nodes, admin);
  assert.equal(await both.ledger("global", { userId: "ledger-api-user" }).ready(), true);
  assert.deepEqual(both.units(), ["global"]);
  assert.equal((await both.admin("global").participant.status()).state, "running");
});
