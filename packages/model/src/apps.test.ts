import assert from "node:assert/strict";
import { test } from "node:test";
import {
  APP_PARAM,
  RouteError,
  appFilterFor,
  appFilterOf,
  appsInSearch,
  appsInValues,
  keepApps,
  searchWithApps,
  snapshotOfApps,
  type AppDef,
  type NetworkSnapshot,
  type PublicEnv,
  type UnitSnapshot,
} from "./index.ts";

// A registry on issuer, a DEX on market; bank-a holds the traders and belongs to no app.
const apps: AppDef[] = [
  {
    id: "registry",
    title: "Token registry",
    source: { kind: "path", path: "../registry/sandtable.app.json" },
    validators: ["issuer"],
    parties: ["registry-admin"],
    users: ["registry-app"],
    dars: ["../registry/registry-1.0.0.dar"],
  },
  {
    id: "dex",
    title: "DEX",
    source: { kind: "url", url: "https://example.com/dex/sandtable.app.json", sha256: "a".repeat(64) },
    validators: ["market"],
    parties: ["dex"],
    users: [],
    dars: ["https://example.com/dex/dex-1.0.0.dar"],
  },
];
const env: Pick<PublicEnv, "apps"> = {
  apps: [
    { id: "registry", title: "Token registry", validators: ["issuer"], parties: { "registry-admin": "registry-admin::1220cc" }, users: ["registry-app"] },
    { id: "dex", title: "DEX", validators: ["market"], parties: { dex: "dex::1220dd" }, users: [] },
  ],
};

test("the address selects apps with ?app=, repeated or separated by commas, each once", () => {
  assert.equal(APP_PARAM, "app");
  assert.deepEqual(appsInSearch(""), []);
  assert.deepEqual(appsInSearch("?app=registry&app=dex&plan=p"), ["registry", "dex"]);
  assert.deepEqual(appsInSearch("app=registry,dex,registry"), ["registry", "dex"]);
  assert.deepEqual(appsInValues(["a, b", "", "b"]), ["a", "b"]);
  assert.equal(searchWithApps("?plan=p&app=old", ["registry", "dex"]), "?plan=p&app=registry&app=dex");
  assert.equal(searchWithApps("?app=old", []), "");
});

test("moving to another screen keeps the filter, unless the target names its own", () => {
  assert.equal(keepApps("/ledger", "?app=dex"), "/ledger?app=dex");
  assert.equal(keepApps("/ledger/updates?unit=bank-a#top", "?app=dex&app=registry"), "/ledger/updates?unit=bank-a&app=dex&app=registry#top");
  assert.equal(keepApps("?plan=p", "?app=dex"), "?plan=p&app=dex");
  assert.equal(keepApps("/ledger?app=registry", "?app=dex"), "/ledger?app=registry", "a target that names apps is taken as it is");
  assert.equal(keepApps("/ledger", "?plan=p"), "/ledger", "no filter, nothing added");
});

test("with no app selected, everything is shown, and what belongs to an app is still known", () => {
  const filter = appFilterOf(apps, env, []);
  assert.deepEqual(filter.selected, []);
  assert.ok(filter.showsUnit("bank-a") && filter.showsParty("alice::1220aa") && filter.showsUser("ops") && filter.showsDar("x.dar") && filter.showsApps([]));
  assert.equal(filter.appOfUnit("market"), "dex");
  assert.equal(filter.appOfUnit("bank-a"), null);
  assert.equal(filter.appOfParty("registry-admin::1220cc"), "registry");
  assert.equal(filter.appOfParty("trader::1220ee", ["market"]), "dex", "a party allocated on the app's validator at run time");
  assert.equal(filter.appOfParty("alice::1220aa", ["bank-a"]), null);
  assert.equal(filter.appOfUser("registry-app"), "registry");
  assert.equal(filter.appOfUser("dex-backend", "market"), "dex");
  assert.equal(filter.appOfDar("https://example.com/dex/dex-1.0.0.dar"), "dex");
  assert.equal(filter.titleOf("registry"), "Token registry");
  assert.equal(filter.titleOf("nope"), "nope");
  assert.deepEqual(filter.apps, [
    { id: "registry", title: "Token registry" },
    { id: "dex", title: "DEX" },
  ]);
});

test("a selected app shows its validators, parties, users, and DARs, and nothing of no app", () => {
  const filter = appFilterOf(apps, env, ["dex", "nope"]);
  assert.deepEqual(filter.selected, ["dex"]);
  assert.deepEqual(filter.unknown, ["nope"]);
  assert.ok(filter.showsUnit("market"));
  assert.ok(!filter.showsUnit("issuer") && !filter.showsUnit("bank-a") && !filter.showsUnit("global"));
  assert.ok(filter.showsParty("dex::1220dd"));
  assert.ok(filter.showsParty("trader::1220ee", ["bank-a", "market"]), "hosted on one of its validators");
  assert.ok(!filter.showsParty("registry-admin::1220cc") && !filter.showsParty("alice::1220aa", ["bank-a"]));
  assert.ok(filter.showsUser("dex-backend", "market") && !filter.showsUser("registry-app") && !filter.showsUser("ops", "bank-a"));
  assert.ok(filter.showsDar("https://example.com/dex/dex-1.0.0.dar") && !filter.showsDar("../registry/registry-1.0.0.dar"));
  assert.deepEqual(appFilterOf(apps, env, ["registry", "dex"]).selected, ["registry", "dex"], "in the network's order");
});

test("a settlement seen on both apps' validators, or naming both apps' parties, is between them and shown under each", () => {
  const filter = appFilterOf(apps, env, ["registry"]);
  const settlement = filter.appsOf({ units: ["bank-a", "market"], parties: ["alice::1220aa", "registry-admin::1220cc"] });
  assert.deepEqual(settlement, ["registry", "dex"]);
  assert.ok(filter.showsApps(settlement));
  assert.ok(appFilterOf(apps, env, ["dex"]).showsApps(settlement));
  assert.deepEqual(filter.appsOf({ units: ["bank-a"], parties: ["alice::1220aa"] }), [], "a transfer between traders is in no app");
  assert.ok(!filter.showsApps([]));
});

test("before the env is read, a party belongs to an app only through where it is hosted", () => {
  const filter = appFilterOf(apps, null, ["registry"]);
  assert.equal(filter.appOfParty("registry-admin::1220cc"), null);
  assert.ok(filter.showsParty("registry-admin::1220cc", ["issuer"]));
});

test("a snapshot narrowed to an app keeps its validators, their links and departed instances, and the hosts", () => {
  const unit = (id: string) => ({ id }) as UnitSnapshot;
  const snapshot: NetworkSnapshot = {
    name: "demo",
    instanceId: "nw-1",
    layout: "shared",
    specRevision: "r",
    appliedSpecRevision: "r",
    observedAt: "2026-12-02T00:00:00Z",
    hosts: [{ name: "canton", status: "running", units: ["global", "issuer", "market", "bank-a"], memoryMiB: null, limitMiB: null }],
    units: ["global", "issuer", "market", "bank-a"].map(unit),
    links: ["issuer", "market", "bank-a"].map((from) => ({ from, to: "global", state: "connected" as const })),
    departed: [
      { id: "market", instanceId: "old", participantId: null, removedAt: "2026-12-01T00:00:00Z" },
      { id: "bank-a", instanceId: "x", participantId: null, removedAt: "2026-12-01T00:00:00Z" },
    ],
    memory: null,
    apps,
  };
  const dex = snapshotOfApps(snapshot, ["dex"]);
  assert.deepEqual(
    dex.units.map((item) => item.id),
    ["market"],
  );
  assert.deepEqual(
    dex.links.map((link) => link.from),
    ["market"],
  );
  assert.deepEqual(
    dex.departed.map((item) => item.id),
    ["market"],
  );
  assert.deepEqual(
    dex.apps.map((app) => app.id),
    ["dex"],
  );
  assert.deepEqual(dex.hosts[0]?.units, ["market"]);
  assert.equal(snapshotOfApps(snapshot, []), snapshot);
  assert.deepEqual(snapshotOfApps(snapshot, ["nope"]).units, []);
});

test("a route's app filter is built from the snapshot and the env, and an app the network lacks is refused", async () => {
  const snapshot = { apps } as NetworkSnapshot;
  const network = { snapshot: async () => snapshot, env: async () => ({ ...env, version: 1, network: "demo", audience: "a", units: [] }) as never };
  assert.equal(await appFilterFor(network, undefined), null);
  assert.equal(await appFilterFor(network, " "), null);
  const filter = await appFilterFor(network, "dex,registry");
  assert.deepEqual(filter?.selected, ["registry", "dex"]);
  assert.equal(filter?.appOfParty("dex::1220dd"), "dex", "party ids from the env");
  await assert.rejects(
    appFilterFor(network, "dex,nope"),
    (error: unknown) => error instanceof RouteError && error.code === "invalid-request" && /no app nope: its apps are registry, dex/.test(error.message),
  );
  const unread = await appFilterFor({ snapshot: async () => snapshot, env: async () => Promise.reject(new Error("down")) }, "dex");
  assert.equal(unread?.appOfParty("dex::1220dd"), null, "without the env, no party id is known");
});
