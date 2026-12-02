// The seed's hosting step (PLAN.md milestone B, phase B1), on the testkit's fake ledger and fake
// Admin API: a party hosted on three validators, a party already hosted as the spec says, a new host
// refused for a party with contracts, a party put back on its own validator, and a user on another
// host granted rights to the party.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hostingRevision,
  parseSpec,
  READER_USER,
  type NetworkSpec,
  type NetworkState,
  type RuntimeDriver,
  type StackManifest,
  type StepContext,
  type TopologyStoreRef,
} from "@sandtable/model";
import { FakeAdmin, FakeClock, FakeNodeAccess, withAdmin } from "@sandtable/testkit";
import { hostingKey, seedHostingStep, seedUsersStep } from "./index.ts";

const UNITS = ["bank-a", "bank-b", "bank-c"] as const;
const STORE: TopologyStoreRef = { kind: "synchronizer", synchronizerId: "global::1220aa", physical: false };
const FAST = { settleMs: 20, pollMs: 2 };

function specOf(party: Record<string, unknown>, users: unknown[] = []): NetworkSpec {
  const parsed = parseSpec({
    apiVersion: "sandtable/v1",
    name: "hosting",
    stack: "s",
    units: [{ id: "global", kind: "sv" }, ...UNITS.map((id) => ({ id, kind: "validator" }))],
    seed: { parties: [{ alias: "treasury", on: "bank-a", ...party }], users },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.value;
}

const SPREAD = { alsoOn: { "bank-b": "confirmation", "bank-c": "observation" } };

// Three participants, treasury allocated on bank-a and hosted there alone, as allocation leaves it.
function world() {
  const clock = new FakeClock();
  const nodes = new FakeNodeAccess({ clock });
  const admin = new FakeAdmin({ clock });
  for (const unit of UNITS) {
    nodes.addParticipant(unit);
    admin.addNode(unit, "participant", { uid: nodes.participantIdOf(unit) });
    admin.addStore(unit, "participant", STORE);
  }
  nodes.createUser("bank-a", READER_USER, [{ kind: "readAsAnyParty" }]);
  const party = nodes.allocate("bank-a", "treasury");
  const owner = nodes.participantIdOf("bank-a");
  admin.publish(
    admin.transaction({
      store: STORE,
      serial: 1,
      content: { kind: "party-to-participant", party, threshold: 1, participants: [{ participant: owner, permission: "submission", state: "active" }] },
    }),
    UNITS.map((unit) => ({ unit, node: "participant" as const })),
  );
  const state: NetworkState = {
    stateVersion: 1,
    instanceId: "n",
    createdAt: "2026-12-02T10:00:00.000Z",
    appliedSpecRevision: null,
    units: Object.fromEntries(
      UNITS.map((unit) => [
        unit,
        { instanceId: unit, kind: "validator" as const, intent: "running" as const, block: 1, parties: unit === "bank-a" ? { treasury: party } : {}, seed: {} },
      ]),
    ),
    departed: [],
    ready: null,
  };
  return { nodes, admin, party, state, both: withAdmin(nodes, admin) };
}

function contextOf(spec: NetworkSpec, state: NetworkState, nodes: StepContext["nodes"]): StepContext {
  return {
    spec,
    specDir: "/nonexistent/project",
    stack: {} as StackManifest,
    state,
    rendered: null,
    driver: {} as RuntimeDriver,
    nodes,
    journal: { append: async () => undefined },
    operationId: "op",
    signal: new AbortController().signal,
    log: () => undefined,
  };
}

function hostsOn(admin: FakeAdmin, unit: string, party: string): string[] {
  const row = admin
    .rowsOf(unit, "participant", STORE)
    .filter((candidate) => candidate.key === party && candidate.validUntil === null)
    .at(-1);
  if (row?.content.kind !== "party-to-participant") return [];
  return [`threshold ${row.content.threshold}`, ...row.content.participants.map((host) => `${host.participant.split("::")[0]} ${host.permission}`)];
}

test("hosting: the owner proposes, then each new host, and every host reads the mapping", async () => {
  const { admin, party, state, both } = world();
  const spec = specOf(SPREAD);
  const step = seedHostingStep("bank-a", FAST);
  const ctx = contextOf(spec, state, both);
  assert.equal(await step.probe(ctx), "not-done");
  await step.act(ctx);
  for (const unit of UNITS)
    assert.deepEqual(hostsOn(admin, unit, party), ["threshold 1", "bank-a submission", "bank-b confirmation", "bank-c observation"], unit);
  assert.deepEqual(
    admin.callLog().filter((call) => call.endsWith("proposeHosting")),
    ["bank-a/participant proposeHosting", "bank-b/participant proposeHosting", "bank-c/participant proposeHosting"],
  );
  assert.equal(state.units["bank-a"]?.seed[hostingKey("treasury")]?.fingerprint, await hostingRevision(spec.seed.parties[0]!));
  assert.equal(await step.probe(ctx), "done");
});

test("hosting: a party already hosted as the spec says is recorded without a proposal", async () => {
  const { admin, nodes, party, state, both } = world();
  const uid = (unit: string) => nodes.participantIdOf(unit);
  admin.publish(
    admin.transaction({
      store: STORE,
      serial: 2,
      content: {
        kind: "party-to-participant",
        party,
        threshold: 1,
        participants: [
          { participant: uid("bank-a"), permission: "submission", state: "active" },
          { participant: uid("bank-b"), permission: "confirmation", state: "active" },
          { participant: uid("bank-c"), permission: "observation", state: "active" },
        ],
      },
    }),
    UNITS.map((unit) => ({ unit, node: "participant" as const })),
  );
  await seedHostingStep("bank-a", FAST).act(contextOf(specOf(SPREAD), state, both));
  assert.deepEqual(
    admin.callLog().filter((call) => call.endsWith("proposeHosting")),
    [],
  );
  assert.equal(state.units["bank-a"]?.seed[hostingKey("treasury")]?.status, "done");
});

test("hosting: a new host for a party that has contracts is refused, and nothing is proposed", async () => {
  const { admin, nodes, party, state, both } = world();
  nodes.submitAs("bank-a", { actAs: [party], commands: [{ kind: "create", templateId: "pkg:Main:Asset", arguments: { owner: party } }] });
  await assert.rejects(
    seedHostingStep("bank-a", FAST).act(contextOf(specOf(SPREAD), state, both)),
    /treasury already has contracts, so bank-b, bank-c cannot become hosts/,
  );
  assert.deepEqual(
    admin.callLog().filter((call) => call.endsWith("proposeHosting")),
    [],
  );
  assert.equal(state.units["bank-a"]?.seed[hostingKey("treasury")]?.status, "failed");
  assert.deepEqual(hostsOn(admin, "bank-a", party), ["threshold 1", "bank-a submission"]);
});

test("hosting: a party that no longer asks for other hosts goes back to its own validator, and its record goes", async () => {
  const { admin, party, state, both } = world();
  await seedHostingStep("bank-a", FAST).act(contextOf(specOf(SPREAD), state, both));
  const back = contextOf(specOf({}), state, both);
  const step = seedHostingStep("bank-a", FAST);
  assert.equal(await step.probe(back), "not-done");
  await step.act(back);
  for (const unit of UNITS) assert.deepEqual(hostsOn(admin, unit, party), ["threshold 1", "bank-a submission"], unit);
  assert.equal(state.units["bank-a"]?.seed[hostingKey("treasury")], undefined);
  assert.equal(await step.probe(back), "done");
});

test("users: a user on another host is granted rights to the party its owner allocated", async () => {
  const { nodes, party, state, both } = world();
  const spec = specOf(SPREAD, [{ id: "auditor", on: "bank-b", rights: [{ readAs: "treasury" }], primaryParty: "treasury" }]);
  await seedHostingStep("bank-a", FAST).act(contextOf(spec, state, both));
  await seedUsersStep("bank-b").act(contextOf(spec, state, both));
  const rights = await nodes.ledger("bank-b", { userId: "ledger-api-user" }).rights("auditor");
  assert.deepEqual(rights, [{ kind: "readAs", party }]);
});
