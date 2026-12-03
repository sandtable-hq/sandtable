import assert from "node:assert/strict";
import { test } from "node:test";
import { coreRoutes } from "@sandtable/model";
import { actionEffect, actionLines } from "./actions.ts";
import { cliCommands } from "./cli.ts";
import { estimateNetworkMiB, estimateReport, preflightVerdict, runningValidators } from "./estimate.ts";
import { sampleNetwork, sampleUnit } from "./fixtures.ts";
import { acceptedIds, checkNewValidatorIds, splitIds } from "./ids.ts";
import { AddValidatorsBodySchema, ConfirmBodySchema, isConfirmed, networkRoutes } from "./routes.ts";

const network = sampleNetwork();

test("the estimate is 4200 MiB plus 300 MiB per running validator", () => {
  assert.equal(estimateNetworkMiB(0), 4200);
  assert.equal(estimateNetworkMiB(3), 5100);
  assert.equal(estimateNetworkMiB(10), 7200);
  assert.equal(estimateNetworkMiB(-2), 4200, "never below the SV and the shared overhead");
});

test("running validators are those whose intent is running, whatever their status", () => {
  // bank-a running, bank-b degraded, market failed. issuer is parked.
  assert.equal(runningValidators(network), 3);
  const withJoining = { units: [...network.units, sampleUnit("bank-c", 20500, { status: "joining" })] };
  assert.equal(runningValidators(withJoining), 4);
  const withOrphan = { units: [...network.units, sampleUnit("old", 20600, { inSpec: false, status: "orphaned" })] };
  assert.equal(runningValidators(withOrphan), 4, "an orphaned validator keeps running until its removal is approved");
  const withOffline = { units: [...network.units, sampleUnit("quiet", 20700, { intent: "offline", status: "stopped" })] };
  assert.equal(runningValidators(withOffline), 4, "an offline validator keeps its place in the shared processes");
});

test("pre-flight compares the estimate with Docker's memory, and says unknown when it cannot be read", () => {
  assert.equal(preflightVerdict(5100, { usedMiB: 4000, dockerMiB: 7834 }), "fits");
  assert.equal(preflightVerdict(7200, { usedMiB: 4000, dockerMiB: 7834 }), "tight");
  assert.equal(preflightVerdict(7834, { usedMiB: 4000, dockerMiB: 7834 }), "tight");
  assert.equal(preflightVerdict(7835, { usedMiB: 4000, dockerMiB: 7834 }), "exceeds");
  assert.equal(preflightVerdict(5100, null), "unknown");
  assert.equal(preflightVerdict(5100, { usedMiB: 0, dockerMiB: 0 }), "unknown");
});

test("the estimate report says what the network needs against what Docker has", () => {
  const report = estimateReport(network, 6);
  assert.deepEqual(
    { ...report, message: undefined },
    { validators: 6, runningValidators: 3, estimateMiB: 6000, dockerMiB: 7834, usedMiB: 4785, verdict: "fits", message: undefined },
  );
  assert.equal(report.message, "The SV and 6 validators need about 5.9 GiB of the 7.7 GiB Docker has.");
  const unknown = estimateReport({ ...network, memory: null }, 1);
  assert.equal(unknown.verdict, "unknown");
  assert.equal(unknown.dockerMiB, null);
  assert.match(unknown.message, /^The SV and 1 validator need about 4\.4 GiB\. Docker's memory cannot be read/);
  assert.match(estimateReport(network, 13).message, /more than the 7\.7 GiB Docker has\. Pre-flight refuses or warns/);
});

test("ids are split on commas and spaces", () => {
  assert.deepEqual(splitIds(" bank-c, bank-d  bank-e,,"), ["bank-c", "bank-d", "bank-e"]);
  assert.deepEqual(splitIds(["bank-c bank-d", "bank-e"]), ["bank-c", "bank-d", "bank-e"]);
  assert.deepEqual(splitIds(""), []);
});

test("new ids follow the model's naming rules and do not clash with the network", () => {
  const check = checkNewValidatorIds(["bank-c", "Bank-D", "bank-a", "sv", "banka", "bank-c", "x".repeat(21)], network);
  assert.deepEqual(check.ids, ["bank-c", "Bank-D", "bank-a", "sv", "banka", "x".repeat(21)]);
  assert.deepEqual(
    check.problems.map((p) => p.id),
    ["Bank-D", "bank-a", "sv", "banka", "bank-c", "x".repeat(21)],
  );
  assert.match(check.problems[0]!.message, /not a valid id\. A unit id is 1 to 20 lowercase letters/);
  assert.equal(check.problems[1]!.message, "A unit named bank-a exists already.");
  assert.match(check.problems[2]!.message, /Upstream uses the name sv for its own nodes/);
  assert.equal(check.problems[3]!.message, "banka and bank-a differ only by hyphens, which gives them the same party hint, st-banka-1.");
  assert.equal(check.problems[4]!.message, "bank-c is listed twice.");
});

test("two new ids that differ only by hyphens clash with each other", () => {
  const check = checkNewValidatorIds(["new-one", "newone"], network);
  assert.deepEqual(
    check.problems.map((p) => p.message),
    ["newone and new-one differ only by hyphens, which gives them the same party hint, st-newone-1."],
  );
});

test("a departed id may come back, with a note that it is a new identity", () => {
  const check = checkNewValidatorIds(["broker"], network);
  assert.deepEqual(check.problems, []);
  assert.deepEqual(
    check.notes.map((n) => n.id),
    ["broker"],
  );
  assert.match(check.notes[0]!.message, /new instance with a new identity, so the SV then lists two licenses/);
});

test("nothing to add, and port blocks past the ephemeral range, are problems of the whole request", () => {
  assert.deepEqual(
    checkNewValidatorIds([], network).problems.map((p) => [p.id, p.message]),
    [[null, "Name at least one validator."]],
  );
  const high = { ...network, units: network.units.map((u) => ({ ...u, portBase: (u.portBase ?? 0) + 28700 })) };
  const check = checkNewValidatorIds(["bank-c", "bank-d"], high);
  assert.deepEqual(
    check.problems.map((p) => [p.id, p.message]),
    [[null, "With these validators the port blocks reach 49400, past the start of the ephemeral port range at 49152."]],
  );
});

test("an orphaned unit's id is taken until its removal is approved", () => {
  const withOrphan = { ...network, units: [...network.units, sampleUnit("old", 20600, { inSpec: false, status: "orphaned" })] };
  assert.deepEqual(
    checkNewValidatorIds(["old"], withOrphan).problems.map((p) => p.message),
    ["A unit named old exists already, out of the spec but not removed yet."],
  );
});

test("each action states what it interrupts, and removal what it loses and what stays", () => {
  for (const action of ["add", "park", "resume"] as const) {
    const effect = actionEffect(action, { id: "bank-a" });
    assert.equal(effect.stepClass, "disruptive");
    assert.match(effect.interrupts, /restart once .* away for one to two minutes\. Data is kept\./);
    assert.equal(effect.loses, null);
  }
  assert.doesNotMatch(actionEffect("remove", { id: "bank-a" }).interrupts, /Data is kept/, "a removal does not say data is kept");
  const remove = actionEffect("remove", { id: "bank-a", portBase: 20100 });
  assert.equal(remove.stepClass, "destructive");
  assert.equal(
    remove.loses,
    "the two databases of bank-a, the participant's and the validator app's, with all its ledger data and keys; its onboarding secret; and its port block 20100–20199",
  );
  assert.match(remove.keeps ?? "", /license, topology transactions, and party hostings stay on the synchronizer/);
  assert.match(remove.keeps ?? "", /Adding bank-a again creates a new identity/);
  assert.equal(actionLines("remove", { id: "bank-a", portBase: 20100 }).length, 4);
  assert.match(actionEffect("park", { id: "issuer" }).keeps ?? "", /same identity/);
  for (const action of ["add", "park", "resume", "remove"] as const) assert.equal(actionEffect(action).restarts, true, action);
});

test("taking a validator offline is safe and restarts nothing, and says what it interrupts and that nothing is lost", () => {
  const offline = actionEffect("offline", { id: "bank-a" });
  assert.deepEqual([offline.stepClass, offline.restarts, offline.loses], ["safe", false, null]);
  assert.match(
    offline.does,
    /Disconnects bank-a's participant from its synchronizers through the Admin API\. Its processes keep running, and nothing restarts\./,
  );
  assert.match(offline.interrupts, /^bank-a stops seeing and confirming transactions, and its apps get errors, until it is brought online\./);
  assert.match(offline.interrupts, /No other node is interrupted\./);
  assert.match(offline.keeps ?? "", /^Nothing is lost/);
  assert.match(offline.keeps ?? "", /not known yet whether its validator app connects it again by itself/, "the open question is said");
  const online = actionEffect("online", { id: "bank-a" });
  assert.deepEqual([online.stepClass, online.restarts, online.loses], ["safe", false, null]);
  assert.match(online.interrupts, /^Nothing\./);
  assert.equal(actionLines("offline", { id: "bank-a" }).length, 3);
});

test("offline asks for confirmation from the command line, and online needs none", () => {
  const byName = new Map(cliCommands.map((c) => [c.name, c]));
  const offline = byName.get("offline");
  assert.ok(offline);
  assert.equal(offline.route, networkRoutes.offlineUnit);
  assert.deepEqual(
    offline.arguments.map((a) => [a.name, a.in, a.kind ?? null, a.required]),
    [
      ["id", "path", null, true],
      ["confirm", "body", "boolean", false],
    ],
  );
  assert.match(offline.summary, /Without --confirm it only says what that interrupts and changes nothing/);
  assert.match(offline.summary, /stops seeing and confirming transactions, and its apps get errors/);
  assert.match(offline.summary, /Nothing is lost/);
  const online = byName.get("online");
  assert.ok(online);
  assert.equal(online.route, networkRoutes.onlineUnit);
  assert.deepEqual(
    online.arguments.map((a) => a.name),
    ["id"],
  );
  assert.match(online.summary, /Interrupts nothing/);
  for (const body of [undefined, {}, { confirm: false }, { confirm: "false" }])
    assert.equal(isConfirmed(ConfirmBodySchema.parse(body)), false, JSON.stringify(body));
  for (const body of [{ confirm: true }, { confirm: "true" }]) assert.equal(isConfirmed(ConfirmBodySchema.parse(body)), true, JSON.stringify(body));
  assert.equal(ConfirmBodySchema.safeParse({ confirm: "yes" }).success, false);
  assert.equal(ConfirmBodySchema.safeParse({ confirm: true, other: 1 }).success, false);
});

test("CLI commands have unique names, and their arguments match their routes", () => {
  const names = cliCommands.map((c) => c.name);
  assert.equal(new Set(names).size, names.length);
  for (const command of cliCommands) {
    const pathParams = [...command.route.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]);
    const pathArgs = command.arguments.filter((a) => a.in === "path").map((a) => a.name);
    assert.deepEqual(pathArgs, pathParams, `${command.name}: path arguments match ${command.route.path}`);
    assert.ok(command.summary.length > 0);
    if (command.route.method === "GET") assert.ok(!command.arguments.some((a) => a.in === "body"), `${command.name}: a GET has no body`);
  }
});

test("every CLI command that changes the network says what it interrupts or loses", () => {
  const byName = new Map(cliCommands.map((c) => [c.name, c]));
  for (const name of ["add", "park", "resume", "remove"]) {
    const summary = byName.get(name)?.summary ?? "";
    assert.match(summary, /runs nothing until it is approved/, name);
    assert.match(summary, /away for one to two minutes/, name);
  }
  assert.match(byName.get("remove")?.summary ?? "", /deletes the validator's two databases .* onboarding secret, and its port block/);
  // logs and env are core commands; a feature must not declare them again.
  assert.equal(byName.has("logs"), false);
  assert.equal(byName.has("env"), false);
});

test("the feature's routes live under /api/network and do not take the core's paths", () => {
  const core = new Set(Object.values(coreRoutes).map((r) => `${r.method} ${r.path}`));
  for (const r of Object.values(networkRoutes)) {
    assert.ok(r.path.startsWith("/api/network/"), r.path);
    assert.ok(!core.has(`${r.method} ${r.path}`), r.path);
  }
  assert.equal(AddValidatorsBodySchema.safeParse({ ids: "bank-c,bank-d" }).success, true);
  assert.equal(AddValidatorsBodySchema.safeParse({ ids: ["bank-c"] }).success, true);
  assert.equal(AddValidatorsBodySchema.safeParse({ ids: [] }).success, false);
  assert.equal(AddValidatorsBodySchema.safeParse({ ids: "bank-c", extra: 1 }).success, false);
});

test("validators the spec adds already, in a change that has not run, are taken", () => {
  const check = checkNewValidatorIds(["bank-c", "bankc", "bank-d"], network, ["bank-c"]);
  assert.deepEqual(
    check.problems.map((p) => p.message),
    [
      "The spec already adds bank-c, in a change that has not run yet.",
      "bankc and bank-c differ only by hyphens, which gives them the same party hint, st-bankc-1.",
    ],
  );
  assert.deepEqual(acceptedIds(check), ["bank-d"]);
});
