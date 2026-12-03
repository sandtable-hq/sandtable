// Contracts' lifecycles and workflows, against the testkit's fake nodes. The fakes do not run Daml:
// a created contract's signatories are the submission's act-as parties and its observers are the
// known parties named in its arguments, and an exercise only archives (or not, for a non-consuming
// choice). A lineage is built from what they do record: a submission with an exercise and a
// create, the hello example's shape, and updates appended by hand where a test needs a unit that
// witnesses a contract without hosting a stakeholder, or uses one it never saw created.
//
// What a live network adds, and the qualification suite checks: real transaction trees, where a
// create is a child of the exercise that caused it and its witnesses include the exercise's
// informees; divulged and disclosed contracts; and interface choices.

import assert from "node:assert/strict";
import { test } from "node:test";
import { READER_USER, type Env, type LedgerEvent, type NetworkSnapshot, type NodeAccess, type ServerContext, type UnitSnapshot } from "@sandtable/model";
import { FakeClock, FakeNodeAccess } from "@sandtable/testkit";
import { ledgerRoutes, type ContractLifecycle, type Lineage } from "../shared/index.ts";
import { DEFAULT_COLLECTOR_OPTIONS, UnitCollector } from "./collector.ts";
import { RouteError } from "./errors.ts";
import { createLedgerModule, type LedgerServerModule } from "./index.ts";
import type { LedgerIndex } from "./store.ts";
import { networkSnapshot, unitSnapshot } from "./testing.ts";

const TOKEN = "hello1:Hello:Token";
const OFFER = "hello1:Hello:TransferOffer";

interface World {
  nodes: FakeNodeAccess;
  ctx: ServerContext & { snapshot: NetworkSnapshot };
  module: LedgerServerModule;
  issuer: string;
  alice: string;
  bob: string;
  carol: string;
  // The hello example's three transactions.
  issue: string;
  offer: string;
  accept: string;
  token: string;
  transferOffer: string;
  newToken: string;
}

function contextOf(nodes: NodeAccess, units: UnitSnapshot[], env: Env): ServerContext & { snapshot: NetworkSnapshot } {
  const unused = (): Promise<never> => Promise.reject(new Error("not used here"));
  const ctx = {
    paths: { specDir: "/work", stateDir: "/work/.sandtable/demo" },
    snapshot: networkSnapshot(units),
    network: {
      snapshot: async () => ctx.snapshot,
      subscribe: () => () => undefined,
      lock: unused,
      spec: unused,
      state: unused,
      env: async () => env,
      token: unused,
      change: unused,
    },
    nodes,
    collectors: { status: () => [], headers: () => [] },
    events: { publish: () => {} },
    log: () => {},
  };
  return ctx;
}

async function collect(index: LedgerIndex, nodes: NodeAccess, unit: string): Promise<void> {
  const ix = index.instance(unit, `${unit}-1`, "2026-11-30T12:00:00Z");
  const collector = new UnitCollector(ix, nodes, { ...DEFAULT_COLLECTOR_OPTIONS, pageSize: 3 }, { now: () => 0, frontier: () => null, changed: () => {} });
  collector.setPresence({ kind: "active" });
  for (let i = 0; i < 100 && (await collector.step()) === 0; i += 1);
  assert.equal(ix.state, "live", `${unit}'s collector is live`);
}

function created(update: { events: LedgerEvent[] }, template: string): string {
  const event = update.events.find((e) => e.kind === "created" && e.templateId === template);
  assert.ok(event, `a created ${template}`);
  return event.contractId;
}

// The hello example on the fakes: issuer and alice on bank-a, bob on bank-b, carol on bank-c.
async function hello(): Promise<World> {
  const nodes = new FakeNodeAccess({ clock: new FakeClock("2026-11-30T12:00:00Z", { stepMs: 1000 }) });
  for (const unit of ["bank-a", "bank-b", "bank-c"]) nodes.addValidator(unit);
  for (const unit of ["global", "bank-a", "bank-b", "bank-c"]) nodes.createUser(unit, READER_USER, [{ kind: "readAsAnyParty" }]);
  const issuer = nodes.allocate("bank-a", "issuer");
  const alice = nodes.allocate("bank-a", "alice");
  const bob = nodes.allocate("bank-b", "bob");
  const carol = nodes.allocate("bank-c", "carol");

  const issued = nodes.submitAs("bank-a", {
    actAs: [issuer],
    commands: [{ kind: "create", templateId: TOKEN, arguments: { issuer, owner: alice, description: "hi" } }],
  });
  const token = created(issued, TOKEN);
  const offered = nodes.submitAs("bank-a", {
    actAs: [alice, issuer],
    commands: [
      { kind: "exercise", templateId: TOKEN, contractId: token, choice: "Offer", argument: { newOwner: bob } },
      { kind: "create", templateId: OFFER, arguments: { token: { issuer, owner: alice, description: "hi" }, newOwner: bob } },
    ],
  });
  const transferOffer = created(offered, OFFER);
  const accepted = nodes.submitAs("bank-b", {
    actAs: [bob],
    commands: [
      { kind: "exercise", templateId: OFFER, contractId: transferOffer, choice: "Accept", argument: {} },
      { kind: "create", templateId: TOKEN, arguments: { issuer, owner: bob, description: "hi" } },
    ],
  });
  const newToken = created(accepted, TOKEN);

  const units = ["global", "bank-a", "bank-b", "bank-c"].map((id) => unitSnapshot(id));
  const env: Env = {
    version: 1,
    network: "demo",
    audience: "aud",
    units: [
      { id: "bank-a", kind: "validator", endpoints: [], parties: { issuer, alice }, users: [], adminToken: "t" },
      { id: "bank-b", kind: "validator", endpoints: [], parties: { bob }, users: [], adminToken: "t" },
      { id: "bank-c", kind: "validator", endpoints: [], parties: { carol }, users: [], adminToken: "t" },
    ],
    apps: [],
  };
  const ctx = contextOf(nodes, units, env);
  const module = createLedgerModule();
  return {
    nodes,
    ctx,
    module,
    issuer,
    alice,
    bob,
    carol,
    issue: issued.header.updateId,
    offer: offered.header.updateId,
    accept: accepted.header.updateId,
    token,
    transferOffer,
    newToken,
  };
}

async function collectAll(world: World): Promise<void> {
  for (const unit of ["global", "bank-a", "bank-b", "bank-c"]) await collect(world.module.index, world.nodes, unit);
}

async function call<Response>(world: World, def: { method: string; path: string }, params: Record<string, string>, body?: unknown): Promise<Response> {
  const route = world.module.routes.find((r) => r.method === def.method && r.path === def.path);
  assert.ok(route, def.path);
  const parsed = route.body ? route.body.parse(body) : undefined;
  return (await route.handle({ params, body: parsed, query: {}, signal: new AbortController().signal }, world.ctx)) as Response;
}

const lifecycle = (world: World, unit: string, contractId: string, body: Record<string, unknown> = {}) =>
  call<ContractLifecycle>(world, ledgerRoutes.contract, { unit, contractId }, body);
const lineage = (world: World, unit: string, updateId: string, body: Record<string, unknown> = {}) =>
  call<Lineage>(world, ledgerRoutes.lineage, { unit, updateId }, body);

test("a contract's lifecycle: created, exercised, archived, each from the node", async () => {
  const world = await hello();
  await collectAll(world);
  const token = await lifecycle(world, "bank-a", world.token, { template: "Hello:Token" });
  assert.equal(token.templateId, TOKEN);
  assert.equal(token.created?.updateId, world.issue);
  assert.equal(token.created?.event.kind, "created");
  assert.deepEqual(
    token.uses.map((use) => [use.updateId, use.event.kind === "exercised" ? use.event.choice : use.event.kind]),
    [[world.offer, "Offer"]],
  );
  assert.equal(token.archived?.updateId, world.offer);
  assert.deepEqual(token.state, { kind: "archived" });
  assert.equal(token.coverage.complete, true);
  assert.deepEqual(token.coverage.gaps, []);
  // Only the updates of the template were read: the issue and the offer, not the accept's Token...
  // which is also a Token, so three.
  assert.equal(token.coverage.read, 3);

  // Bob's new token: issuer observes it, so bank-a hosts a stakeholder, and it is active.
  const fresh = await lifecycle(world, "bank-a", world.newToken, { template: TOKEN });
  assert.equal(fresh.created?.updateId, world.accept);
  assert.equal(fresh.archived, null);
  assert.equal(fresh.state.kind, "active");
});

test("without a template, the active contracts say which one it is; an archived one is searched for everywhere", async () => {
  const world = await hello();
  await collectAll(world);
  const active = await lifecycle(world, "bank-b", world.newToken);
  assert.equal(active.templateId, TOKEN);
  assert.equal(active.state.kind, "active");
  assert.equal(active.created?.updateId, world.accept);

  const archived = await lifecycle(world, "bank-b", world.transferOffer);
  assert.equal(archived.templateId, OFFER);
  assert.equal(archived.created?.updateId, world.offer);
  assert.equal(archived.archived?.updateId, world.accept);
  assert.equal(archived.state.kind, "archived");
});

test("a party's view: aliases resolve, and a party that saw nothing has no events", async () => {
  const world = await hello();
  await collectAll(world);
  const asAlice = await lifecycle(world, "bank-a", world.token, { party: "alice", template: TOKEN });
  assert.equal(asAlice.party, world.alice);
  assert.equal(asAlice.created?.updateId, world.issue);
  assert.equal(asAlice.state.kind, "archived");
  // alice is not a stakeholder of bob's new token, and bank-a's node returns nothing of it for her.
  const notHers = await lifecycle(world, "bank-a", world.newToken, { party: "alice", template: TOKEN });
  assert.equal(notHers.created, null);
  // Every update of the template was read, and none has an event for her: not here, said with
  // the template the search was narrowed to.
  assert.equal(notHers.coverage.complete, true);
  assert.deepEqual(notHers.coverage.range, { from: 1, to: world.module.index.find("bank-a")!.readUpTo });
  assert.deepEqual(notHers.state, { kind: "not-here", upTo: world.module.index.find("bank-a")!.readUpTo, template: TOKEN });
  // bank-c never saw the token at all.
  const elsewhere = await lifecycle(world, "bank-c", world.token);
  assert.equal(elsewhere.state.kind, "not-here");
  assert.equal(elsewhere.coverage.template, null);
  await assert.rejects(lifecycle(world, "bank-a", world.token, { party: "mallory" }), (error) => error instanceof RouteError && error.code === "not-found");
});

test("a unit that only witnessed a contract's creation says its view ends there", async () => {
  const world = await hello();
  // A transaction carol on bank-c witnessed, creating a contract whose stakeholders are elsewhere.
  const other = "zed::1220ffff";
  world.nodes.appendUpdate({
    kind: "transaction",
    witnesses: [world.carol],
    units: ["bank-c"],
    events: [
      {
        kind: "created",
        eventId: "e:0",
        contractId: "00c0ffee",
        templateId: TOKEN,
        witnesses: [world.carol],
        signatories: [other],
        observers: [],
        payload: { issuer: other, owner: other, description: "x" },
      },
    ],
  });
  await collectAll(world);
  const seen = await lifecycle(world, "bank-c", "00c0ffee", { template: TOKEN });
  assert.deepEqual(seen.state, { kind: "not-a-stakeholder", witnesses: [world.carol] });
});

test("what the search did not cover is said, never taken as absent", async () => {
  const world = await hello();
  await collectAll(world);
  // Evicting the oldest headers: the token's creation is older than the index holds.
  const ix = world.module.index.find("bank-a")!;
  ix.limits.maxHeaders = 2;
  ix.store([]);
  const lost = await lifecycle(world, "bank-a", world.token, { template: TOKEN });
  assert.equal(lost.created, null);
  assert.equal(lost.coverage.complete, false);
  assert.match(lost.coverage.gaps.join(" "), /older than Sandtable's index of bank-a holds/);
  assert.equal(lost.state.kind, "archived", "the archive is still found");

  // A read that fails is a gap with its reason.
  const world2 = await hello();
  await collectAll(world2);
  world2.nodes.failNext({ api: "ledger", unit: "bank-a", method: "updateById", reason: "unreachable", message: "connection refused" });
  const partial = await lifecycle(world2, "bank-a", world2.token, { template: TOKEN });
  assert.equal(partial.coverage.complete, false);
  assert.match(partial.coverage.gaps.join(" "), /connection refused/);

  // A unit Sandtable has not indexed is not searched.
  const world3 = await hello();
  const unindexed = await lifecycle(world3, "bank-a", world3.token, { template: TOKEN });
  assert.equal(unindexed.created, null);
  assert.match(unindexed.coverage.gaps.join(" "), /not indexed bank-a's updates/);
});

test("the lineage of the offer: the token it used came from the issue; the offer it made was accepted", async () => {
  const world = await hello();
  await collectAll(world);
  const flow = await lineage(world, "bank-a", world.offer);
  assert.equal(flow.update.header.updateId, world.offer);
  const roles = Object.fromEntries(flow.contracts.map((c) => [c.contractId, c.role]));
  assert.deepEqual(roles, { [world.token]: "input", [world.transferOffer]: "output" });
  assert.deepEqual(
    flow.before.map((step) => [step.updateId, step.seenOn.map((s) => s.unit), step.events.map((e) => e.kind)]),
    [[world.issue, ["bank-a"], ["created"]]],
  );
  assert.deepEqual(
    flow.after.map((step) => [step.updateId, step.seenOn.map((s) => s.unit), step.events.map((e) => `${e.kind}:${e.choice}`)]),
    [[world.accept, ["bank-a"], ["exercised:Accept"]]],
  );

  // bank-b sees only the offer's create: no input, and the accept after it.
  const onB = await lineage(world, "bank-b", world.offer);
  assert.deepEqual(
    onB.contracts.map((c) => c.role),
    ["output"],
  );
  assert.deepEqual(
    onB.after.map((step) => step.updateId),
    [world.accept],
  );

  // The accept's new token is not archived anywhere yet.
  const accept = await lineage(world, "bank-b", world.accept);
  assert.deepEqual(
    accept.before.map((step) => step.updateId),
    [world.offer],
  );
  assert.deepEqual(accept.after, []);
  const out = accept.contracts.find((c) => c.contractId === world.newToken);
  assert.match(out?.ends.join(" ") ?? "", /Not archived on bank-b up to offset \d+/);
});

test("where a unit's view ends, the lineage view asks the other units", async () => {
  const world = await hello();
  // bob on bank-b uses the first token, which only bank-a saw created (as a disclosed contract would be).
  const used = world.nodes.appendUpdate({
    kind: "transaction",
    witnesses: [world.bob],
    units: ["bank-b"],
    events: [
      {
        kind: "exercised",
        eventId: "e:0",
        contractId: world.token,
        templateId: TOKEN,
        interfaceId: null,
        choice: "Inspect",
        consuming: false,
        actingParties: [world.bob],
        witnesses: [world.bob],
        argument: {},
        result: null,
        children: [],
      },
    ],
  });
  await collectAll(world);
  const flow = await lineage(world, "bank-b", used);
  const input = flow.contracts.find((c) => c.contractId === world.token);
  assert.ok(input);
  assert.match(input.ends.join(" "), /bank-b holds no transaction that created it/);
  assert.ok(input.searchedElsewhere.includes("bank-a"));
  assert.deepEqual(
    flow.before.map((step) => [step.updateId, step.seenOn.map((s) => s.unit)]),
    [[world.issue, ["bank-a"]]],
  );
});

test("a lineage of an update the unit does not hold is not found; a parked unit is not asked", async () => {
  const world = await hello();
  await collectAll(world);
  await assert.rejects(lineage(world, "bank-c", world.offer), (error) => error instanceof RouteError && error.code === "not-found");
  world.ctx.snapshot = networkSnapshot(
    ["global", "bank-a", "bank-b", "bank-c"].map((id) => unitSnapshot(id, id === "bank-c" ? { status: "stopped", intent: "stopped" } : {})),
  );
  await assert.rejects(lineage(world, "bank-c", world.offer), (error) => error instanceof RouteError && error.code === "node-unreachable");
});
