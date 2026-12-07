// The traffic routes on the testkit's fakes: the SV's sequencer and mediator answer what each test
// gives them, with the numbers of experiment E23's two-validators transaction (spike F32), and the
// participants hold a real update the route has to find.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  READER_USER,
  RouteError,
  type MemberTraffic,
  type NetworkSnapshot,
  type NodeAccess,
  type RegisteredRoute,
  type ServerContext,
  type TopologyStoreRef,
  type UnitSnapshot,
} from "@sandtable/model";
import { FakeAdmin, FakeClock, FakeNodeAccess, withAdmin } from "@sandtable/testkit";
import { TRAFFIC_TOPICS, trafficRoutes, type MembersTraffic, type PricesView, type TrafficParametersView, type TransactionTraffic } from "../shared/index.ts";
import { createTrafficModule } from "./index.ts";

// Sandtable's home for every module these tests make without saying where it is, so a person's own
// refreshed prices in ~/Sandtable never reach a test.
process.env["SANDTABLE_HOME"] = await mkdtemp(join(tmpdir(), "st-traffic-home-"));

const PHYSICAL = "global-domain::1220e1ae::37-0";
const STORE: TopologyStoreRef = { kind: "synchronizer", synchronizerId: PHYSICAL, physical: true };
const VIEW = "1220a0a0";
const MED = "mediator::1220e1ae";

function unitSnapshot(id: string, kind: UnitSnapshot["kind"], participantId: string | null): UnitSnapshot {
  return {
    id,
    instanceId: `${id}-1`,
    kind,
    status: "running",
    statusDetail: null,
    activity: null,
    intent: "running",
    inSpec: true,
    hosts: ["canton"],
    portBase: null,
    participantId,
    operatorParty: null,
    endpoints: [],
  };
}

interface World {
  ctx: ServerContext;
  admin: FakeAdmin;
  nodes: FakeNodeAccess;
  uid: Record<"global" | "bank-a" | "bank-b", string>;
  party: { alice: string; bob: string };
  updateId: string;
  recordTime: string;
  published: string[];
}

// The SV and two validators. alice on bank-a issues a Token to bob on bank-b; the sequencer charged
// it 1,043 and 146 bytes without a view and 1,784 for its one view, to both participants.
function world(options: { verdict?: boolean; summary?: boolean } = {}): World {
  const clock = new FakeClock("2026-12-02T21:27:49.000Z", { stepMs: 100 });
  const nodes = new FakeNodeAccess({ clock });
  const admin = new FakeAdmin({ clock });
  const units = ["global", "bank-a", "bank-b"] as const;
  for (const unit of units) {
    nodes.addParticipant(unit);
    nodes.createUser(unit, READER_USER, [{ kind: "readAsAnyParty" }]);
    admin.addNode(unit, "participant", { uid: nodes.participantIdOf(unit) });
    admin.addStore(unit, "participant", STORE);
  }
  admin.addNode("global", "sequencer");
  admin.addNode("global", "mediator");
  admin.addStore("global", "sequencer", STORE);
  const uid = { global: nodes.participantIdOf("global"), "bank-a": nodes.participantIdOf("bank-a"), "bank-b": nodes.participantIdOf("bank-b") };
  admin.record(
    "global",
    "sequencer",
    admin.transaction({
      store: STORE,
      content: {
        kind: "synchronizer-parameters",
        synchronizerId: PHYSICAL,
        traffic: {
          maxBaseTrafficAmount: 400_000,
          baseAccumulationSeconds: 1200,
          readVsWriteScalingFactor: 4,
          baseEventCost: 0,
          freeConfirmationResponses: true,
          enforceRateLimiting: true,
        },
      },
    }),
  );
  const alice = nodes.allocate("bank-a", "alice");
  const bob = nodes.allocate("bank-b", "bob");
  for (const [party, on] of [
    [alice, uid["bank-a"]],
    [bob, uid["bank-b"]],
  ] as const)
    admin.record(
      "global",
      "participant",
      admin.transaction({
        store: STORE,
        content: { kind: "party-to-participant", party, threshold: 1, participants: [{ participant: on, permission: "submission", state: "active" }] },
      }),
    );
  const update = nodes.submitAs("bank-a", {
    actAs: [alice],
    commands: [{ kind: "create", templateId: "pkg:Hello:Token", arguments: { issuer: alice, owner: bob } }],
    readAs: [bob],
  });
  const recordTime = update.header.recordTime;
  if (options.summary !== false)
    admin.addTrafficSummary("global", {
      sequencingTime: recordTime,
      totalCost: 2973,
      envelopes: [
        { cost: 1043, viewHashes: [] },
        { cost: 146, viewHashes: [] },
        { cost: 1784, viewHashes: [VIEW] },
      ],
    });
  if (options.verdict !== false)
    admin.addVerdict("global", {
      updateId: update.header.updateId,
      recordTime,
      finalizationTime: recordTime,
      result: "accepted",
      submittingParticipant: uid["bank-a"],
      submittingParties: [alice],
      mediatorGroup: 0,
      views: [{ id: 0, hash: VIEW, informees: [alice, bob], confirmingParties: [{ parties: [alice], threshold: 1 }], subViews: [] }],
      rootViews: [0],
    });
  const member = (id: string, fields: Partial<MemberTraffic> = {}): MemberTraffic => ({
    member: id,
    extraTrafficPurchased: 0,
    extraTrafficConsumed: 0,
    baseTrafficRemainder: 400_000,
    lastConsumedCost: 0,
    at: "2026-12-02T21:27:50.038581Z",
    serial: null,
    ...fields,
  });
  admin.setMemberTraffic("global", member(`PAR::${uid["bank-a"]}`, { baseTrafficRemainder: 397_805 }));
  admin.setMemberTraffic("global", member(`PAR::${uid["bank-b"]}`));
  admin.setMemberTraffic("global", member(`PAR::${uid.global}`, { extraTrafficPurchased: Number.MAX_SAFE_INTEGER }));
  admin.setMemberTraffic("global", member(`MED::${MED}`, { extraTrafficPurchased: Number.MAX_SAFE_INTEGER }));

  const network: NetworkSnapshot = {
    name: "demo",
    instanceId: "net-1",
    layout: "shared",
    specRevision: "rev-1",
    appliedSpecRevision: "rev-1",
    observedAt: "2026-12-02T21:27:49.000Z",
    hosts: [],
    units: [
      unitSnapshot("global", "sv", `PAR::${uid.global}`),
      unitSnapshot("bank-a", "validator", `PAR::${uid["bank-a"]}`),
      unitSnapshot("bank-b", "validator", uid["bank-b"]),
    ],
    links: [],
    departed: [],
    memory: null,
    apps: [],
  };
  const published: string[] = [];
  const access: NodeAccess = withAdmin(nodes, admin);
  const ctx: ServerContext = {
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
    nodes: access,
    collectors: { status: () => [], headers: () => [] },
    events: { publish: (topic) => published.push(topic) },
    log: () => {},
  };
  return { ctx, admin, nodes, uid, party: { alice, bob }, updateId: update.header.updateId, recordTime, published };
}

function routeOf(module: ReturnType<typeof createTrafficModule>, path: string): RegisteredRoute {
  const found = module.routes.find((route) => route.path === path);
  assert.ok(found, `${path} is registered`);
  return found;
}

async function call<T>(route: RegisteredRoute, ctx: ServerContext, params: Record<string, string> = {}, body?: unknown): Promise<T> {
  const parsed = route.body ? route.body.parse(body) : undefined;
  return (await route.handle({ params, body: parsed, query: {}, signal: new AbortController().signal }, ctx)) as T;
}

test("the module is named traffic, with its routes and a sampler", () => {
  const module = createTrafficModule();
  assert.equal(module.name, "traffic");
  assert.deepEqual(
    module.routes.map((route) => `${route.method} ${route.path}`),
    [
      "GET /api/traffic/parameters",
      "POST /api/traffic/transactions/:updateId",
      "GET /api/traffic/members",
      "GET /api/traffic/prices",
      "POST /api/traffic/prices/refresh",
    ],
  );
  assert.deepEqual(
    module.services?.map((service) => service.name),
    ["traffic-sampler"],
  );
});

test("parameters: the SV sequencer's, with the protocol version its store names", async () => {
  const w = world();
  const view = await call<TrafficParametersView>(routeOf(createTrafficModule(), trafficRoutes.parameters.path), w.ctx);
  assert.equal(view.unknown, null);
  assert.equal(view.synchronizerId, PHYSICAL);
  assert.equal(view.protocolVersion, 37);
  assert.deepEqual(view.parameters, {
    maxBaseTrafficAmount: 400_000,
    baseAccumulationSeconds: 1200,
    readVsWriteScalingFactor: 4,
    baseEventCost: 0,
    freeConfirmationResponses: true,
    enforceRateLimiting: true,
  });
});

test("parameters the sequencer cannot give are unknown with the reason, and not kept", async () => {
  const w = world();
  w.admin.setNodeStatus("global", "sequencer", "down");
  const module = createTrafficModule();
  const view = await call<TrafficParametersView>(routeOf(module, trafficRoutes.parameters.path), w.ctx);
  assert.equal(view.parameters, null);
  assert.match(view.unknown ?? "", /\S/);
  w.admin.setNodeStatus("global", "sequencer", "up");
  assert.equal((await call<TrafficParametersView>(routeOf(module, trafficRoutes.parameters.path), w.ctx)).unknown, null);
});

test("a transaction: its envelopes, the view on one, the participants it went to, and the size that gives its cost", async () => {
  const w = world();
  const route = routeOf(createTrafficModule(), trafficRoutes.transaction.path);
  const traffic = await call<TransactionTraffic>(route, w.ctx, { updateId: w.updateId }, {});
  assert.equal(traffic.unit, "bank-a", "every participant unit is asked, in the network's order, until one has it: the SV's has nothing of it");
  assert.equal(traffic.recordTime, w.recordTime);
  assert.equal(traffic.totalCost, 2973);
  assert.deepEqual(traffic.submittingParticipant, { participant: w.uid["bank-a"], unit: "bank-a" });
  assert.deepEqual(traffic.checks, { addsUp: true, everyViewOnce: true, sizesFit: true });
  assert.deepEqual(traffic.unknowns, []);
  assert.deepEqual(
    traffic.envelopes.map((envelope) => [
      envelope.cost,
      envelope.views.map((view) => view.id),
      envelope.recipients?.units ?? null,
      envelope.size,
      envelope.readCost,
    ]),
    [
      [1043, [], null, null, null],
      [146, [], null, null, null],
      [1784, [0], ["bank-a", "bank-b"], 1783, 1],
    ],
  );
  const onBankB = await call<TransactionTraffic>(route, w.ctx, { updateId: w.updateId }, { unit: "bank-b" });
  assert.equal(onBankB.unit, "bank-b");
});

test("without the mediator's verdict the views are unknown, and the route says so", async () => {
  const w = world({ verdict: false });
  const traffic = await call<TransactionTraffic>(routeOf(createTrafficModule(), trafficRoutes.transaction.path), w.ctx, { updateId: w.updateId }, {});
  assert.equal(traffic.checks.everyViewOnce, null);
  assert.equal(traffic.checks.sizesFit, null);
  assert.deepEqual(traffic.envelopes[2]?.unknownViewHashes, [VIEW]);
  assert.match(traffic.unknowns.join(" "), /gave no verdict/);
});

test("a transaction the sequencer has no event for, an update no unit holds, and a sequencer that fails are errors with codes", async () => {
  const route = routeOf(createTrafficModule(), trafficRoutes.transaction.path);
  const noSummary = world({ summary: false });
  await assert.rejects(
    call(route, noSummary.ctx, { updateId: noSummary.updateId }, {}),
    (error: unknown) => error instanceof RouteError && error.code === "node-unreachable",
  );
  const w = world();
  await assert.rejects(call(route, w.ctx, { updateId: "1220nothing" }, {}), (error: unknown) => error instanceof RouteError && error.code === "not-found");
  await assert.rejects(
    call(route, w.ctx, { updateId: w.updateId }, { unit: "nobody" }),
    (error: unknown) => error instanceof RouteError && error.code === "not-found",
  );
  w.nodes.failNext({ unit: "bank-a", method: "updateById", reason: "unreachable", message: "connection refused" });
  const passedOver = await call<TransactionTraffic>(route, w.ctx, { updateId: w.updateId }, {});
  assert.equal(passedOver.unit, "bank-b", "a unit that fails is passed over when another has the update");
  // When none that answered has it and one failed, that is unknown, not "no unit holds it".
  w.nodes.failNext({ unit: "bank-a", method: "updateById", reason: "unreachable", message: "connection refused" });
  w.nodes.failNext({ unit: "bank-b", method: "updateById", reason: "unreachable", message: "connection refused" });
  await assert.rejects(call(route, w.ctx, { updateId: w.updateId }, {}), (error: unknown) => error instanceof RouteError && error.code === "node-unreachable");
});

// Every member's traffic as of one time, as the sequencer states it, with these free allowances left.
function stateAt(w: World, at: string, base: Partial<Record<"bank-a" | "bank-b", number>> = {}): void {
  const member = (id: string, fields: Partial<MemberTraffic> = {}): MemberTraffic => ({
    member: id,
    extraTrafficPurchased: 0,
    extraTrafficConsumed: 0,
    baseTrafficRemainder: 400_000,
    lastConsumedCost: 0,
    at,
    serial: null,
    ...fields,
  });
  w.admin.setMemberTraffic("global", member(`PAR::${w.uid["bank-a"]}`, { baseTrafficRemainder: base["bank-a"] ?? 400_000 }));
  w.admin.setMemberTraffic("global", member(`PAR::${w.uid["bank-b"]}`, { baseTrafficRemainder: base["bank-b"] ?? 400_000 }));
  w.admin.setMemberTraffic("global", member(`PAR::${w.uid.global}`, { extraTrafficPurchased: Number.MAX_SAFE_INTEGER }));
  w.admin.setMemberTraffic("global", member(`MED::${MED}`, { extraTrafficPurchased: Number.MAX_SAFE_INTEGER }));
}

test("members: by kind and unit, the SV's unlimited, and the sampler's samples as history", async () => {
  const w = world();
  const module = createTrafficModule();
  assert.equal(await module.sample(w.ctx), true);
  const answer = await call<MembersTraffic>(routeOf(module, trafficRoutes.members.path), w.ctx);
  assert.equal(answer.unknown, null);
  assert.deepEqual(
    answer.members.map((member) => [member.kind, member.unit, member.unlimited]),
    [
      ["participant", "bank-a", false],
      ["participant", "bank-b", false],
      ["participant", "global", true],
      ["mediator", "global", true],
    ],
  );
  assert.equal(answer.history.length, 4);
  assert.equal(answer.history.find((entry) => entry.member === `PAR::${w.uid["bank-a"]}`)?.points[0]?.baseTrafficRemainder, 397_805);
  // A sample at the same time adds nothing; one at a later time adds a point. Each tells the screen.
  assert.equal(await module.sample(w.ctx), true);
  stateAt(w, "2026-12-02T21:28:20.038581Z", { "bank-a": 398_100 });
  assert.equal(await module.sample(w.ctx), true);
  assert.deepEqual(w.published, [TRAFFIC_TOPICS.members, TRAFFIC_TOPICS.members, TRAFFIC_TOPICS.members]);
  const later = await call<MembersTraffic>(routeOf(module, trafficRoutes.members.path), w.ctx);
  assert.deepEqual(
    later.history.find((entry) => entry.member === `PAR::${w.uid["bank-a"]}`)?.points.map((point) => point.baseTrafficRemainder),
    [397_805, 398_100],
  );
  // Reading the members does not add a sample: only the sampler does.
  assert.equal(later.history.find((entry) => entry.member === `PAR::${w.uid["bank-a"]}`)?.points.length, 2);
});

test("intervals: what a participant spent, what its transactions explain, and the rest, one sample late", async () => {
  const w = world();
  const module = createTrafficModule();
  const t0 = "2026-12-02T21:30:00.000000Z";
  const t1 = "2026-12-02T21:30:30.000000Z";
  const t2 = "2026-12-02T21:31:00.000000Z";
  // In between, bank-a submits one transaction, charged 2,973 bytes. 30 s refill 10,000 bytes.
  const sent = "2026-12-02T21:30:10.000000Z";
  w.admin.addTrafficSummary("global", { sequencingTime: sent, totalCost: 2973, envelopes: [{ cost: 2973, viewHashes: [] }] });
  w.admin.addVerdict("global", {
    updateId: "1220tx",
    recordTime: sent,
    finalizationTime: sent,
    result: "accepted",
    submittingParticipant: w.uid["bank-a"],
    submittingParties: [w.party.alice],
    mediatorGroup: 0,
    views: [],
    rootViews: [],
  });
  stateAt(w, t0, { "bank-a": 300_000 });
  await module.sample(w.ctx);
  stateAt(w, t1, { "bank-a": 306_627 });
  await module.sample(w.ctx);
  assert.deepEqual((await call<MembersTraffic>(routeOf(module, trafficRoutes.members.path), w.ctx)).intervals, [], "not until the next sample");
  stateAt(w, t2, { "bank-a": 316_000 });
  await module.sample(w.ctx);
  const answer = await call<MembersTraffic>(routeOf(module, trafficRoutes.members.path), w.ctx);
  const of = (unit: "bank-a" | "bank-b") => answer.intervals.find((entry) => entry.member === `PAR::${w.uid[unit]}`)?.intervals;
  assert.deepEqual(of("bank-a"), [{ from: t0, to: t1, spent: 3373, transactions: 1, transactionBytes: 2973, unattributed: 400, incomplete: null }]);
  // bank-b's allowance was full, so the cap may have hidden what it spent.
  assert.deepEqual(of("bank-b"), [{ from: t0, to: t1, spent: null, transactions: 0, transactionBytes: 0, unattributed: null, incomplete: null }]);
  assert.deepEqual(
    answer.intervals.map((entry) => entry.member.slice(0, 3)),
    ["PAR", "PAR", "PAR"],
    "participants only",
  );
});

test("intervals whose transactions cannot be read keep what was spent, and leave the rest unknown", async () => {
  const w = world();
  const module = createTrafficModule();
  stateAt(w, "2026-12-02T21:30:00.000000Z", { "bank-a": 300_000 });
  await module.sample(w.ctx);
  stateAt(w, "2026-12-02T21:30:30.000000Z", { "bank-a": 309_000 });
  await module.sample(w.ctx);
  w.admin.setNodeStatus("global", "mediator", "down");
  stateAt(w, "2026-12-02T21:31:00.000000Z", { "bank-a": 319_000 });
  await module.sample(w.ctx);
  const answer = await call<MembersTraffic>(routeOf(module, trafficRoutes.members.path), w.ctx);
  const [interval] = answer.intervals.find((entry) => entry.member === `PAR::${w.uid["bank-a"]}`)?.intervals ?? [];
  assert.equal(interval?.spent, 1000);
  assert.equal(interval?.unattributed, null);
  assert.match(interval?.incomplete ?? "", /could not be read/);
});

test("members the sequencer cannot give are unknown, and the history is still given", async () => {
  const w = world();
  const module = createTrafficModule();
  await module.sample(w.ctx);
  w.admin.setNodeStatus("global", "sequencer", "down");
  const answer = await call<MembersTraffic>(routeOf(module, trafficRoutes.members.path), w.ctx);
  assert.deepEqual(answer.members, []);
  assert.match(answer.unknown ?? "", /could not be asked/);
  assert.equal(answer.history.length, 4);
  assert.equal(await module.sample(w.ctx), false);
});

// MainNet's snapshot, in a folder of its own per test.
const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function snapshotsDir(content?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "st-traffic-"));
  dirs.push(dir);
  if (content !== undefined) await writeFile(join(dir, "mainnet.json"), content);
  return dir;
}

const MAINNET = {
  network: "mainnet",
  readAt: "2026-12-01T12:00:00.000Z",
  source: { kind: "scan", url: "https://scan.example.org" },
  fees: { burstAmount: 400000, burstWindowSeconds: 1200, extraTrafficPrice: "16.67", readVsWriteScalingFactor: 4, minTopupAmount: 200000, effectiveFrom: null },
  round: { number: 12345, amuletPrice: "0.005", trafficPrice: null, opensAt: "2026-12-01T10:00:00Z" },
  svs: 13,
  assumed: { baseEventCost: 0, freeConfirmationResponses: true, protocolVersion: null, why: "Scan does not publish them." },
};

test("prices: MainNet's snapshot with its age, and unknown with the reason when there is none or it is broken", async () => {
  const w = world();
  const now = () => new Date("2026-12-03T13:00:00Z");
  const home = await snapshotsDir();
  const read = async (dir: string) =>
    call<PricesView>(routeOf(createTrafficModule({ snapshotsDir: dir, homeSnapshotsDir: home, now }), trafficRoutes.prices.path), w.ctx);
  const good = await read(await snapshotsDir(JSON.stringify(MAINNET)));
  assert.equal(good.unknown, null);
  assert.equal(good.snapshot?.fees.extraTrafficPrice, "16.67");
  assert.deepEqual([good.ageDays, good.stale, good.origin, good.note], [2, false, "bundled", null]);
  const missing = await read(await snapshotsDir());
  assert.equal(missing.snapshot, null);
  assert.equal(missing.origin, null);
  assert.match(missing.unknown ?? "", /has no snapshot of mainnet's prices.*is missing\. Install Sandtable again/);
  const broken = await read(await snapshotsDir(JSON.stringify({ ...MAINNET, svs: 0 })));
  assert.equal(broken.snapshot, null);
  assert.match(broken.unknown ?? "", /cannot be used: .*not a snapshot Sandtable can read/);
  const old = await read(await snapshotsDir(JSON.stringify({ ...MAINNET, readAt: "2026-10-01T00:00:00.000Z" })));
  assert.equal(old.stale, true);
});

test("prices: the newer of the bundled snapshot and the person's refresh, and a broken refresh said", async () => {
  const w = world();
  const now = () => new Date("2026-12-10T13:00:00Z");
  const bundled = await snapshotsDir(JSON.stringify(MAINNET));
  const read = async (home: string) =>
    call<PricesView>(routeOf(createTrafficModule({ snapshotsDir: bundled, homeSnapshotsDir: home, now }), trafficRoutes.prices.path), w.ctx);
  // A refresh newer than what comes with Sandtable is used.
  const refreshed = await read(await snapshotsDir(JSON.stringify({ ...MAINNET, readAt: "2026-12-09T08:00:00.000Z", svs: 14 })));
  assert.deepEqual([refreshed.origin, refreshed.snapshot?.svs, refreshed.ageDays], ["refreshed", 14, 1]);
  // An older refresh gives way to a newer Sandtable's snapshot.
  const older = await read(await snapshotsDir(JSON.stringify({ ...MAINNET, readAt: "2026-11-20T08:00:00.000Z", svs: 14 })));
  assert.deepEqual([older.origin, older.snapshot?.svs], ["bundled", 13]);
  // A refresh that cannot be read: the bundled snapshot stands in, and the view says why.
  const broken = await read(await snapshotsDir("{ not json"));
  assert.equal(broken.origin, "bundled");
  assert.match(broken.note ?? "", /Your refreshed prices are not used: .*mainnet\.json is not a snapshot Sandtable can read/);
});

test("refresh: reads the snapshot's source again and keeps it in Sandtable's home; a failed read writes nothing", async () => {
  const w = world();
  const now = () => new Date("2026-12-10T13:00:00Z");
  const bundled = await snapshotsDir(JSON.stringify(MAINNET));
  const home = join(await snapshotsDir(), "networks");
  const asked: string[] = [];
  const published = { fees: { ...MAINNET.fees, extraTrafficPrice: "60" }, round: { ...MAINNET.round, number: 20000 }, svs: 14 };
  const refresh = async (fails: boolean) =>
    call<PricesView>(
      routeOf(
        createTrafficModule({
          snapshotsDir: bundled,
          homeSnapshotsDir: home,
          now,
          readSource: async (url) => {
            asked.push(url);
            if (fails) throw new Error("connect ECONNREFUSED");
            return published;
          },
        }),
        trafficRoutes.refreshPrices.path,
      ),
      w.ctx,
    );
  const view = await refresh(false);
  assert.deepEqual(asked, ["https://scan.example.org"]);
  assert.deepEqual([view.origin, view.ageDays, view.snapshot?.fees.extraTrafficPrice, view.snapshot?.svs], ["refreshed", 0, "60", 14]);
  const kept = JSON.parse(await readFile(join(home, "mainnet.json"), "utf8")) as { readAt: string; source: unknown; assumed: unknown };
  // The source and what Scan does not publish carry over from the snapshot read again.
  assert.deepEqual([kept.readAt, kept.source, kept.assumed], ["2026-12-10T13:00:00.000Z", MAINNET.source, MAINNET.assumed]);
  assert.deepEqual(await readdir(home), ["mainnet.json"]);
  const before = await readFile(join(home, "mainnet.json"), "utf8");
  await assert.rejects(refresh(true), /could not be read from https:\/\/scan\.example\.org, so they are as they were: .*ECONNREFUSED/);
  assert.equal(await readFile(join(home, "mainnet.json"), "utf8"), before);
  assert.deepEqual(await readdir(home), ["mainnet.json"]);
});

test("a transaction is priced at MainNet's snapshot when there is one, and not otherwise", async () => {
  const w = world();
  const priced = await call<TransactionTraffic>(
    routeOf(createTrafficModule({ snapshotsDir: await snapshotsDir(JSON.stringify(MAINNET)) }), trafficRoutes.transaction.path),
    w.ctx,
    { updateId: w.updateId },
    {},
  );
  assert.equal(priced.mainnet?.readAt, MAINNET.readAt);
  assert.equal(priced.mainnet?.priced.bytes, 2973);
  assert.equal(priced.mainnet?.priced.freePerWindow, 134);
  const unpriced = await call<TransactionTraffic>(
    routeOf(createTrafficModule({ snapshotsDir: await snapshotsDir() }), trafficRoutes.transaction.path),
    w.ctx,
    { updateId: w.updateId },
    {},
  );
  assert.equal(unpriced.mainnet, null);
});
