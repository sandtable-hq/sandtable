// Taking a validator offline and bringing it online, against the testkit's in-memory Admin API.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeAdmin } from "@sandtable/testkit";
import {
  NodeError,
  parseSpec,
  type LedgerApi,
  type NetworkSpec,
  type NetworkState,
  type NodeAccess,
  type RuntimeDriver,
  type StackManifest,
  type StepContext,
  type StepDef,
  type UnitState,
  type ValidatorUnitSpec,
} from "@sandtable/model";
import { disconnectStep, reconnectStep, validatorKind } from "./index.ts";

const SYNC = "global-domain::1220aa";
const at = "2026-11-30T18:00:00.000Z";
const bankA: ValidatorUnitSpec = { id: "bank-a", kind: "validator" };
// Steps never read the stack manifest.
const stack = {} as StackManifest;
const spec: NetworkSpec = (() => {
  const parsed = parseSpec({
    apiVersion: "sandtable/v1",
    name: "t1",
    stack: "s",
    units: [
      { id: "global", kind: "sv" },
      { id: "bank-a", kind: "validator" },
    ],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.value;
})();

function stateWith(unit: Partial<UnitState> = {}): NetworkState {
  return {
    stateVersion: 1,
    instanceId: "n-1",
    createdAt: at,
    appliedSpecRevision: null,
    units: {
      "bank-a": {
        instanceId: "u-1",
        kind: "validator",
        intent: "offline",
        block: 1,
        parties: {},
        seed: {},
        onboardingSecret: { value: "s", issuedAt: at },
        ...unit,
      },
    },
    departed: [],
    ready: null,
  };
}

// Node access whose Ledger API and validator app only answer whether they are ready, with the fake
// Admin API next to them, or without one.
function nodesWith(admin: FakeAdmin | null, ready = { participant: true, app: true }): NodeAccess {
  const notUsed = () => Promise.reject(new Error("not used here"));
  const nodes: NodeAccess = {
    ledger: () =>
      new Proxy({ ready: async () => ready.participant } as Partial<LedgerApi>, {
        get: (target, key) => target[key as keyof LedgerApi] ?? notUsed,
      }) as LedgerApi,
    validatorApp: () => ({ ready: async () => ready.app, operatorParty: notUsed }),
    svApp: () => ({ ready: notUsed, issueOnboardingSecret: notUsed }),
    scan: () => ({ ready: notUsed, validatorLicenses: notUsed }),
  };
  return admin === null ? nodes : { ...nodes, admin: (unit) => admin.api(unit) };
}

function world(): FakeAdmin {
  const admin = new FakeAdmin();
  admin.addNode("bank-a", "participant");
  admin.register("bank-a", { alias: "global", synchronizerId: SYNC });
  return admin;
}

const driver = new Proxy({}, { get: () => () => Promise.reject(new Error("unit steps do not use the runtime driver")) }) as RuntimeDriver;

function contextOf(nodes: NodeAccess, logs: string[] = []): StepContext {
  return {
    spec,
    specDir: "/nonexistent",
    stack,
    state: stateWith(),
    rendered: null,
    driver,
    nodes,
    journal: { append: async () => {} },
    operationId: "op-1",
    signal: new AbortController().signal,
    log: (message) => logs.push(message),
  };
}

// The engine's way: probe, act unless done, probe again.
async function run(step: StepDef, ctx: StepContext): Promise<"skipped" | "acted"> {
  if ((await step.probe(ctx)) === "done") return "skipped";
  await step.act(ctx);
  assert.equal(await step.probe(ctx), "done", `${step.id} is not done after acting`);
  return "acted";
}

const probeOf = (nodes: NodeAccess, unit: Partial<UnitState> = {}) =>
  validatorKind.probe(bankA, { spec, state: stateWith(unit), nodes, signal: new AbortController().signal });

test("a validator has one safe step each way, which says what going offline interrupts", () => {
  const offline = validatorKind.connectivity?.("offline", bankA) ?? [];
  const online = validatorKind.connectivity?.("online", bankA) ?? [];
  assert.deepEqual(
    offline.map((step) => [step.id, step.class]),
    [["bank-a:disconnect", "safe"]],
  );
  assert.deepEqual(
    online.map((step) => [step.id, step.class]),
    [["bank-a:reconnect", "safe"]],
  );
  assert.match(offline[0]?.interrupts ?? "", /stops seeing and confirming transactions, and its apps get errors/);
  assert.match(offline[0]?.interrupts ?? "", /Nothing is lost/);
  assert.equal(online[0]?.interrupts, null);
  assert.equal(online[0]?.loses ?? offline[0]?.loses ?? null, null);
});

test("going offline disconnects every connected synchronizer, once, and only through the Admin API", async () => {
  const admin = world();
  admin.register("bank-a", { alias: "second", synchronizerId: "second::1220bb" });
  const logs: string[] = [];
  const ctx = contextOf(nodesWith(admin), logs);
  assert.equal(await run(disconnectStep("bank-a"), ctx), "acted");
  assert.deepEqual(
    admin.connectionsOf("bank-a").map((connection) => [connection.alias, connection.connected]),
    [
      ["global", false],
      ["second", false],
    ],
  );
  assert.deepEqual(logs, ["disconnected bank-a's participant from global", "disconnected bank-a's participant from second"]);
  // Done already: the probe says so and nothing is called again.
  const disconnects = admin.callLog().filter((call) => call.endsWith(" disconnect")).length;
  assert.equal(await run(disconnectStep("bank-a"), ctx), "skipped");
  assert.equal(admin.callLog().filter((call) => call.endsWith(" disconnect")).length, disconnects);
});

test("coming online connects every active registration again; one that does not answer fails the step and says so", async () => {
  const admin = world();
  admin.register("bank-a", { alias: "global", synchronizerId: SYNC, connected: false });
  admin.register("bank-a", { alias: "old", synchronizerId: "old::1220dd", connected: false, status: "inactive" });
  const ctx = contextOf(nodesWith(admin));
  admin.setSynchronizerReachable(SYNC, false);
  await assert.rejects(reconnectStep("bank-a").act(ctx), /global did not answer, so bank-a is still disconnected from it/);
  assert.equal(await reconnectStep("bank-a").probe(ctx), "not-done");
  admin.setSynchronizerReachable(SYNC, true);
  assert.equal(await run(reconnectStep("bank-a"), ctx), "acted");
  assert.equal(admin.connectionsOf("bank-a").find((connection) => connection.alias === "global")?.connected, true);
  // An inactive registration cannot connect and is not waited for.
  assert.equal(admin.connectionsOf("bank-a").find((connection) => connection.alias === "old")?.connected, false);
  assert.equal(await run(reconnectStep("bank-a"), ctx), "skipped");
});

test("a node whose connections cannot be read is unknown to both probes, and acting fails with the reason", async () => {
  const admin = world();
  admin.setNodeStatus("bank-a", "participant", "down");
  const ctx = contextOf(nodesWith(admin));
  assert.equal(await disconnectStep("bank-a").probe(ctx), "unknown");
  assert.equal(await reconnectStep("bank-a").probe(ctx), "unknown");
  await assert.rejects(disconnectStep("bank-a").act(ctx), (error: unknown) => error instanceof NodeError && error.reason === "unreachable");
  // Without Admin API access at all, the same.
  const blind = contextOf(nodesWith(null));
  assert.equal(await disconnectStep("bank-a").probe(blind), "unknown");
  await assert.rejects(disconnectStep("bank-a").act(blind), /no Admin API access to bank-a's participant/);
});

test("a participant that something connects again at once fails the offline step with a reason that names it", async () => {
  const admin = world();
  admin.reconnectsBySelf("bank-a");
  await assert.rejects(disconnectStep("bank-a").act(contextOf(nodesWith(admin))), /connected to global again right after it was disconnected.*E13/);
});

test("after its hosts restart, the offline step disconnects the participant again", async () => {
  const admin = world();
  const ctx = contextOf(nodesWith(admin));
  assert.equal(await run(disconnectStep("bank-a"), ctx), "acted");
  admin.restartParticipant("bank-a");
  assert.equal(await disconnectStep("bank-a").probe(ctx), "not-done");
  assert.equal(await run(disconnectStep("bank-a"), ctx), "acted");
});

test("probe of an offline validator: stopped when disconnected, running with a reason when connected again, unknown when unreadable", async () => {
  const admin = world();
  const nodes = nodesWith(admin);
  // Connected while its intent is offline: it is not offline, whatever state says.
  const connected = await probeOf(nodes);
  assert.equal(connected.status, "running");
  assert.match(connected.detail ?? "", /should be offline, but its participant is connected to global again/);

  await admin.api("bank-a").participant.disconnect("global");
  const offline = await probeOf(nodes);
  assert.equal(offline.status, "stopped");
  assert.match(offline.detail ?? "", /^offline: its participant is disconnected from its synchronizers/);
  assert.equal(offline.endpoints.length, 4, "its endpoints stay listed: its processes run");

  admin.setNodeStatus("bank-a", "participant", "down");
  const unreadable = await probeOf(nodes);
  assert.equal(unreadable.status, "unknown");
  assert.match(unreadable.detail ?? "", /whether it is disconnected cannot be read: Admin API unreachable/);

  const blind = await probeOf(nodesWith(null));
  assert.equal(blind.status, "unknown", "without Admin API access the status is unknown, never offline by guess");

  // Connected again and the validator app not ready: degraded, with both reasons.
  admin.setNodeStatus("bank-a", "participant", "up");
  await admin.api("bank-a").participant.reconnect("global");
  const degraded = await probeOf(nodesWith(admin, { participant: true, app: false }));
  assert.equal(degraded.status, "degraded");
  assert.match(degraded.detail ?? "", /should be offline.*; the validator app is not ready$/);
});

test("probe of a running validator does not ask the Admin API", async () => {
  const admin = world();
  const observation = await probeOf(nodesWith(admin), { intent: "running" });
  assert.equal(observation.status, "running");
  assert.equal(observation.detail, null);
  assert.deepEqual(admin.callLog(), []);
});
