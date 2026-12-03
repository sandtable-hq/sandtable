// The web app's TypeScript program checks this file, and its types have no Node built-ins. Tests run
// under Node, so they name Node's types themselves.

import assert from "node:assert/strict";
import { test } from "node:test";
import { appFilterOf, type NetworkSnapshot, type Plan } from "@sandtable/model";
import { sampleAddPlan, sampleNetwork, sampleRemovePlan, sampleUnit } from "../shared/fixtures.ts";
import {
  buildGraph,
  graphUnderFilter,
  departedNodeId,
  departedOnly,
  describeOpenEndpoints,
  endpointLabel,
  intentLabel,
  intentWord,
  isReplaced,
  isUnitStatus,
  locationPath,
  openEndpoints,
  parseLocation,
  plansTouching,
  portRange,
  restartingHosts,
  restartingUnits,
  specAhead,
  statusCounts,
  unitActionRequest,
  unitActions,
  unitDetail,
} from "./view-model.ts";

const network = sampleNetwork();
const plan = sampleAddPlan(["bank-c"]);

function unit(id: string) {
  const found = network.units.find((u) => u.id === id);
  assert.ok(found, id);
  return found;
}

test("the location is read from the path below /network and the plan kept in view", () => {
  assert.deepEqual(parseLocation("/", ""), { selection: { kind: "overview" }, planId: null });
  assert.deepEqual(parseLocation("/units/bank-a", "?plan=plan-0008"), { selection: { kind: "unit", id: "bank-a" }, planId: "plan-0008" });
  assert.deepEqual(parseLocation("/departed/in%2Fold", ""), { selection: { kind: "departed", instanceId: "in/old" }, planId: null });
  assert.deepEqual(parseLocation("/add", "?plan="), { selection: { kind: "add" }, planId: null });
  assert.deepEqual(parseLocation("/units/%E0%A4%A", ""), { selection: { kind: "overview" }, planId: null }, "a broken escape is ignored");
  assert.deepEqual(parseLocation("/units", ""), { selection: { kind: "overview" }, planId: null });
  for (const path of ["/units/bank-a?plan=plan-0008", "/departed/in%2Fold", "/add", "", "?plan=p%201"]) {
    const [rest, search = ""] = path.split("?");
    assert.equal(locationPath(parseLocation(rest ?? "", search === "" ? "" : `?${search}`)), path);
  }
});

test("an app is selected at /network/apps/<id>, and the address is written back", () => {
  assert.deepEqual(parseLocation("/apps/registry", ""), { selection: { kind: "app", id: "registry" }, planId: null });
  assert.deepEqual(parseLocation("/apps/my%20app", "?plan=plan-0002"), { selection: { kind: "app", id: "my app" }, planId: "plan-0002" });
  assert.deepEqual(parseLocation("/apps", ""), { selection: { kind: "overview" }, planId: null });
  assert.deepEqual(parseLocation("/apps/registry/extra", ""), { selection: { kind: "overview" }, planId: null });
  for (const path of ["/apps/registry", "/apps/my%20app?plan=plan-0002"]) {
    const [rest, search = ""] = path.split("?");
    assert.equal(locationPath(parseLocation(rest ?? "", search === "" ? "" : `?${search}`)), path);
  }
});

test("each app the network is composed of is a group of its validators, named by its title", () => {
  assert.deepEqual(buildGraph(network, [plan]).groups, [
    { id: "registry", label: "Token registry", members: ["issuer"] },
    { id: "dex", label: "DEX", members: ["market"] },
  ]);
  assert.deepEqual(buildGraph({ ...network, apps: [] }, []).groups, [], "a network with no app has no group");
});

test("the graph draws the SV first, validators after, the added validator as pending, and departed instances last", () => {
  const graph = buildGraph(network, [plan]);
  assert.deepEqual(
    graph.nodes.map((n) => [n.label ?? n.id, n.status, n.detail ?? null, n.pending ?? false]),
    [
      ["global", "running", null, false],
      ["bank-a", "running", null, false],
      ["bank-b", "degraded", null, false],
      ["issuer", "stopped", "parked", false],
      ["market", "failed", null, false],
      ["bank-c", "absent", "added by plan", true],
      ["bank-b", "departed", "old instance", false],
      ["broker", "departed", null, false],
    ],
  );
  assert.equal(new Set(graph.nodes.map((n) => n.id)).size, graph.nodes.length, "node ids are unique even when labels repeat");
  assert.deepEqual(
    graph.edges.map((e) => `${e.from}->${e.to}:${e.state}`),
    ["bank-a->global:up", "bank-b->global:up", "issuer->global:down", "market->global:up", "bank-c->global:pending"],
    "departed instances have no link",
  );
});

test("a unit a plan removes says so, and a unit the daemon lists already is not drawn twice", () => {
  const graph = buildGraph(network, [sampleRemovePlan("bank-a")]);
  assert.equal(graph.nodes.find((n) => n.id === "bank-a")?.detail, "removed by plan");
  const absent: NetworkSnapshot = { ...network, units: [...network.units, sampleUnit("bank-c", 20500, { status: "absent", instanceId: null, hosts: [] })] };
  const withAbsent = buildGraph(absent, [plan]);
  assert.equal(withAbsent.nodes.filter((n) => n.id === "bank-c").length, 1);
  assert.equal(withAbsent.nodes.find((n) => n.id === "bank-c")?.pending, undefined);
});

test("a unit's activity comes from the daemon and sits next to the status it keeps", () => {
  const running: Plan = { ...plan, state: "running", steps: plan.steps.map((s) => ({ ...s, state: s.id === plan.restart?.stepId ? "running" : "pending" })) };
  assert.deepEqual(restartingHosts(running), ["canton", "splice"]);
  assert.deepEqual(restartingHosts({ ...running, steps: running.steps.map((s) => ({ ...s, state: "done" })) }), []);
  assert.deepEqual(restartingHosts(plan), [], "a plan that waits restarts nothing");
  const restarting: NetworkSnapshot = { ...network, units: network.units.map((u) => (u.hosts.includes("canton") ? { ...u, activity: "restarting" } : u)) };
  assert.deepEqual(restartingUnits(restarting), ["global", "bank-a", "bank-b", "market"]);
  const byId = Object.fromEntries(buildGraph(restarting, [running]).nodes.map((n) => [n.id, `${n.status}/${n.activity ?? "-"}`]));
  assert.equal(byId["bank-b"], "degraded/restarting");
  assert.equal(byId["issuer"], "stopped/-");
});

test("the link of a unit that is joining is pending", () => {
  const joining: NetworkSnapshot = {
    ...network,
    units: [...network.units, sampleUnit("bank-c", 20500, { status: "joining" })],
    links: [...network.links, { from: "bank-c", to: "global", state: "disconnected" }],
  };
  assert.equal(buildGraph(joining, [{ ...plan, state: "running" }]).edges.find((e) => e.from === "bank-c")?.state, "pending");
});

test("a departed instance is drawn once, and is marked old when its id came back", () => {
  const [oldBankB, broker] = network.departed;
  assert.ok(oldBankB && broker);
  assert.equal(isReplaced(network, oldBankB), true);
  assert.equal(isReplaced(network, broker), false);
  const listedTwice: NetworkSnapshot = {
    ...network,
    units: [...network.units, sampleUnit("broker", 20600, { instanceId: broker.instanceId, status: "departed", hosts: [] })],
  };
  assert.deepEqual(
    departedOnly(listedTwice).map((d) => d.instanceId),
    [oldBankB.instanceId],
  );
  assert.equal(buildGraph(listedTwice, []).nodes.filter((n) => (n.label ?? n.id) === "broker").length, 1);
  assert.equal(departedNodeId(broker), "departed/in-broker");
});

test("parked is a shared-layout word, and units out of the spec say so", () => {
  const issuer = unit("issuer");
  assert.equal(unitDetail(issuer, "shared"), "parked");
  assert.equal(unitDetail(issuer, "isolated"), null);
  assert.equal(intentLabel(issuer, "shared"), "stopped (parked)");
  // One word for the units table, so the column never wraps; the meaning is its tooltip.
  assert.equal(intentWord(issuer, "shared").word, "parked");
  assert.equal(intentWord(issuer, "isolated").word, "stopped");
  assert.equal(intentWord({ ...issuer, intent: "offline" }, "shared").word, "offline");
  assert.match(intentWord(issuer, "shared").meaning, /databases are kept/);
  assert.equal(unitDetail({ ...issuer, inSpec: false }, "shared"), "not in spec");
  assert.equal(portRange(issuer), "20300–20399");
  assert.equal(portRange({ portBase: null }), "none yet");
});

test("endpoints get names for people, and the ones without auth are found", () => {
  assert.equal(endpointLabel({ name: "json-api" }), "JSON Ledger API");
  assert.equal(endpointLabel({ name: "admin-api" }), "Admin API (gRPC)");
  assert.equal(endpointLabel({ name: "sequencer-public-api" }), "Sequencer public API");
  assert.equal(endpointLabel({ name: "metrics" }), "metrics");
  const open = openEndpoints(network.units);
  assert.equal(open.length, network.units.length, "every unit's Admin API has no auth");
  assert.equal(describeOpenEndpoints(network.units), "5 endpoints answer without a token: Admin API (gRPC) on every unit.");
  const bankA = unit("bank-a");
  assert.equal(
    describeOpenEndpoints([unit("global"), { ...bankA, endpoints: bankA.endpoints.map((e) => ({ ...e, auth: "token" as const })) }]),
    "1 endpoint answers without a token: Admin API (gRPC) on global.",
  );
  assert.equal(describeOpenEndpoints([]), "");
});

test("status counts follow the model's order of unit statuses", () => {
  assert.deepEqual(
    statusCounts(network.units).map((c) => `${c.status}:${c.count}`),
    ["running:2", "degraded:1", "stopped:1", "failed:1"],
  );
  assert.equal(isUnitStatus("departed"), true);
  assert.equal(isUnitStatus("interrupted"), false, "in the shared layout only hosts are interrupted");
});

test("a running validator offers park, take offline, and remove, a parked one bring back and remove, the SV nothing", () => {
  const names = (id: string, plans: Plan[] = []) => unitActions(unit(id), plans).map((a) => `${a.name}:${a.blocked === null ? "ok" : "blocked"}`);
  assert.deepEqual(names("bank-a"), ["park:ok", "offline:ok", "remove:ok"]);
  assert.deepEqual(names("issuer"), ["resume:ok", "remove:ok"]);
  assert.deepEqual(names("global"), []);
  assert.deepEqual(unitActions({ ...unit("bank-a"), inSpec: false, status: "orphaned" }, []), [], "out of the spec: a plan from the spec removes it");
  assert.deepEqual(
    unitActions({ ...unit("bank-a"), instanceId: null, status: "absent" }, []).map((a) => a.blocked),
    ["bank-a has not been created yet.", "bank-a has not been created yet.", null],
  );
});

test("an offline validator offers park, bring online, and remove, and take offline again only when its node says it is connected", () => {
  const offline = sampleUnit("quiet", 20600, { intent: "offline", status: "stopped", statusDetail: "offline: its participant is disconnected" });
  assert.deepEqual(
    unitActions(offline, []).map((a) => [a.name, a.label]),
    [
      ["park", "Park"],
      ["online", "Bring online"],
      ["remove", "Remove"],
    ],
  );
  const reconnected = { ...offline, status: "running" as const };
  assert.deepEqual(
    unitActions(reconnected, []).map((a) => a.name),
    ["park", "online", "offline", "remove"],
  );
  assert.equal(unitActions(reconnected, []).find((a) => a.name === "offline")?.label, "Take offline again");
  assert.deepEqual(
    unitActions({ ...offline, status: "unknown" }, []).map((a) => a.name),
    ["park", "online", "offline", "remove"],
    "unknown is not offline",
  );
  const running: Plan = { ...plan, state: "running" };
  assert.ok(unitActions(offline, [running]).every((a) => a.blocked?.startsWith("Plan “Add validator bank-c” is running")));
});

test("offline is said next to the status, only when the node confirms it", () => {
  const offline = sampleUnit("quiet", 20600, { intent: "offline", status: "stopped" });
  assert.equal(unitDetail(offline, "shared"), "offline");
  assert.equal(unitDetail({ ...offline, status: "running" }, "shared"), "should be offline");
  assert.equal(unitDetail({ ...offline, status: "degraded" }, "shared"), "should be offline");
  assert.equal(unitDetail({ ...offline, status: "unknown" }, "shared"), null, "unknown stays unknown");
  assert.equal(intentLabel(offline, "shared"), "offline (disconnected)");
  const graph = buildGraph(
    { ...network, units: [...network.units, offline], links: [...network.links, { from: "quiet", to: "global", state: "disconnected" }] },
    [],
  );
  assert.equal(graph.nodes.find((n) => n.id === "quiet")?.detail, "offline");
  assert.equal(graph.edges.find((e) => e.from === "quiet")?.state, "down");
});

test("each action's dialog asks for its change, and offline and online say they run at once", () => {
  const bankA = unit("bank-a");
  const offline = unitActionRequest("offline", bankA);
  assert.deepEqual(offline.change, { op: "set-intent", id: "bank-a", intent: "offline" });
  assert.deepEqual(
    [offline.title, offline.confirmLabel, offline.interruptsTitle],
    ["Take bank-a offline?", "Take it offline", "Interrupts bank-a, and only bank-a"],
  );
  assert.match(offline.next, /runs as soon as it is made/);
  const online = unitActionRequest("online", bankA);
  assert.deepEqual(online.change, { op: "set-intent", id: "bank-a", intent: "running" });
  assert.equal(online.interruptsTitle, "Interrupts nothing");
  assert.deepEqual(unitActionRequest("park", bankA).change, { op: "set-intent", id: "bank-a", intent: "stopped" });
  assert.deepEqual(unitActionRequest("resume", bankA).change, { op: "set-intent", id: "bank-a", intent: "running" });
  assert.deepEqual(unitActionRequest("remove", bankA).change, { op: "remove-unit", id: "bank-a" });
  for (const action of ["park", "resume", "remove"] as const) assert.match(unitActionRequest(action, bankA).next, /Nothing runs until you approve the plan/);
  assert.equal(unitActionRequest("remove", bankA).interruptsTitle, "Interrupts every node in the shared processes");
});

test("while a plan runs, or one removes the unit, its actions say why they wait", () => {
  const running: Plan = { ...plan, state: "running" };
  const waits = "Plan “Add validator bank-c” is running. Try again when it is done.";
  assert.deepEqual(
    unitActions(unit("bank-a"), [running]).map((a) => a.blocked),
    [waits, waits, waits],
  );
  const removal = sampleRemovePlan("bank-a");
  const removes = "Plan “Remove validator bank-a” removes bank-a.";
  assert.deepEqual(
    unitActions(unit("bank-a"), [removal]).map((a) => a.blocked),
    [removes, removes, removes],
  );
  assert.deepEqual(
    plansTouching("bank-a", [removal, plan]).map((t) => [t.plan.id, t.what]),
    [["plan-0009", "removes"]],
  );
  assert.deepEqual(plansTouching("bank-a", [{ ...removal, state: "done" }]), [], "finished plans touch nothing");
});

test("the spec is ahead of the network when no plan waits or runs for its revision", () => {
  assert.equal(specAhead(network, []), true);
  assert.equal(specAhead(network, [plan]), false, "the waiting plan is for the current revision");
  assert.equal(specAhead(network, [{ ...plan, state: "cancelled" }]), true);
  assert.equal(specAhead({ ...network, appliedSpecRevision: network.specRevision }, []), false);
});

test("under the app filter the whole network is drawn, with other apps' validators and outlines faded, and never the SV", () => {
  const graph = buildGraph(network, []);
  const filter = appFilterOf(network.apps, null, ["dex"]);
  const filtered = graphUnderFilter(graph, filter);
  assert.equal(filtered.nodes.length, graph.nodes.length);
  assert.deepEqual(
    filtered.nodes.filter((node) => node.muted !== true).map((node) => node.id),
    ["global", "market"],
  );
  assert.deepEqual(
    filtered.groups.map((group) => [group.id, group.muted === true]),
    [
      ["registry", true],
      ["dex", false],
    ],
  );
  assert.equal(graphUnderFilter(graph, appFilterOf(network.apps, null, [])), graph, "no filter, the graph as it is");
});
