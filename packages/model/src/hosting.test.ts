// A seed party hosted on several validators (PLAN.md milestone B, phase B1): the hosting the spec
// asks for, Canton's rules on it, and what a user on each host may do. Both spec versions report
// these, at the party's and the user's paths.

import assert from "node:assert/strict";
import { test } from "node:test";
import { hostingOf, hostingProblems, isMultiHosted, rightProblem } from "./hosting.ts";
import { parseSpec, type NetworkSpecInput } from "./spec.ts";
import { APP_API_VERSION, NETWORK_API_VERSION, parseNetworkFile, resolveNetwork, type AppFileInput } from "./spec-v2.ts";

const treasury = { on: "bank-a", alsoOn: { "bank-b": "confirmation", "bank-c": "observation" } } as const;

test("hosting defaults: its own validator with submission, threshold 1, then the others in spec order", () => {
  assert.deepEqual(hostingOf({ on: "bank-a" }), { threshold: 1, hosts: [{ unit: "bank-a", permission: "submission" }] });
  assert.deepEqual(hostingOf(treasury), {
    threshold: 1,
    hosts: [
      { unit: "bank-a", permission: "submission" },
      { unit: "bank-b", permission: "confirmation" },
      { unit: "bank-c", permission: "observation" },
    ],
  });
  assert.equal(isMultiHosted({ on: "bank-a" }), false);
  assert.equal(isMultiHosted(treasury), true);
  assert.equal(isMultiHosted({ on: "bank-a", threshold: 1, permission: "submission" }), false);
});

test("one validator submits and two confirm, at threshold 1: no problem", () => {
  assert.deepEqual(hostingProblems({ on: "bank-a", alsoOn: { "bank-b": "confirmation", "bank-c": "confirmation" } }), []);
});

test("a threshold above 1 needs that many confirming hosts, and no submission host", () => {
  assert.deepEqual(
    hostingProblems({ on: "bank-a", permission: "confirmation", alsoOn: { "bank-b": "confirmation", "bank-c": "confirmation" }, threshold: 2 }),
    [],
  );
  assert.deepEqual(hostingProblems({ on: "bank-a", alsoOn: { "bank-b": "confirmation" }, threshold: 2 }), [
    {
      field: "permission",
      message:
        "with threshold 2 the party cannot submit, and Canton refuses it from a submission host: host it with confirmation on bank-a (`permission` defaults to submission on bank-a)",
    },
  ]);
  assert.deepEqual(hostingProblems({ ...treasury, permission: "confirmation", threshold: 3 }), [
    { field: "threshold", message: "threshold 3 cannot be reached: only 2 hosts confirm (submission or confirmation)" },
  ]);
});

test("a party needs a host that confirms, and its own validator is set with permission, not alsoOn", () => {
  assert.deepEqual(hostingProblems({ on: "bank-a", permission: "observation" }), [
    { field: "permission", message: "no host confirms for the party: give one host submission or confirmation" },
  ]);
  assert.deepEqual(hostingProblems({ on: "bank-a", alsoOn: { "bank-a": "confirmation" } }), [
    { field: "alsoOn.bank-a", message: '"bank-a" is the party\'s own validator, `on`: set how it hosts the party with `permission`' },
  ]);
});

test("a user acts as a party only on a submission host, and reads it on any host", () => {
  assert.equal(rightProblem("treasury", treasury, "bank-a", "act"), null);
  assert.equal(rightProblem("treasury", treasury, "bank-b", "read"), null);
  assert.equal(rightProblem("treasury", treasury, "bank-c", "read"), null);
  assert.equal(rightProblem("treasury", treasury, "bank-b", "act"), '"treasury" is hosted on bank-b with confirmation: acting as it needs submission');
  assert.equal(rightProblem("treasury", treasury, "bank-d", "read"), '"treasury" is not hosted on bank-d: its hosts are bank-a, bank-b, bank-c');
  // A party with one host says what it always said.
  assert.equal(rightProblem("alice", { on: "bank-a" }, "bank-b", "read"), '"alice" is hosted on bank-a, not on bank-b');
});

const v1 = (party: Record<string, unknown>, users: unknown[] = []): NetworkSpecInput =>
  ({
    apiVersion: "sandtable/v1",
    name: "hosting",
    stack: "splice-0.10.3",
    units: [
      { id: "sv", kind: "sv" },
      { id: "bank-a", kind: "validator" },
      { id: "bank-b", kind: "validator" },
      { id: "bank-c", kind: "validator" },
    ],
    seed: { parties: [{ alias: "treasury", on: "bank-a", ...party }], users },
  }) as NetworkSpecInput;

test("v1: hosts are validators, and the rules are reported at the party's and the user's paths", () => {
  assert.ok(
    parseSpec(v1({ alsoOn: { "bank-b": "confirmation", "bank-c": "observation" } }, [{ id: "reader", on: "bank-c", rights: [{ readAs: "treasury" }] }])).ok,
  );
  const result = parseSpec(
    v1({ alsoOn: { "bank-b": "confirmation", sv: "observation", "bank-z": "observation" }, threshold: 2 }, [
      { id: "actor", on: "bank-b", rights: [{ actAs: "treasury" }], primaryParty: "treasury" },
    ]),
  );
  assert.ok(!result.ok);
  const at = (path: string) => result.problems.filter((problem) => problem.path === path).map((problem) => problem.message);
  assert.deepEqual(at("seed.parties.0.alsoOn.sv"), ['"sv" is not a validator in this spec']);
  assert.deepEqual(at("seed.parties.0.alsoOn.bank-z"), ['"bank-z" is not a validator in this spec']);
  assert.equal(at("seed.parties.0.permission").length, 1);
  assert.deepEqual(at("seed.users.0.rights.0"), ['"treasury" is hosted on bank-b with confirmation: acting as it needs submission']);
  assert.deepEqual(at("seed.users.0.primaryParty"), []);
  // A permission the schema does not know.
  assert.ok(!parseSpec(v1({ alsoOn: { "bank-b": "voting" } })).ok);
});

test("v2: an app's party is hosted only on the app's own validators", () => {
  const net = parseNetworkFile({
    apiVersion: NETWORK_API_VERSION,
    name: "consortium",
    stack: "splice-0.10.3",
    synchronizer: { id: "global" },
    apps: [{ path: "sandtable.app.json" }],
    validators: [{ id: "wallet" }],
  });
  assert.ok(net.ok);
  const app = (alsoOn: Record<string, string>, users: unknown[] = []): AppFileInput => ({
    apiVersion: APP_API_VERSION,
    app: "treasury",
    synchronizer: "global",
    validators: [{ id: "node-a" }, { id: "node-b" }, { id: "node-c" }],
    seed: { parties: [{ alias: "treasury", on: "node-a", alsoOn } as never], users: users as never },
  });
  const ok = resolveNetwork(net.value, [
    { input: app({ "node-b": "confirmation", "node-c": "confirmation" }, [{ id: "auditor", on: "node-c", rights: [{ readAs: "treasury" }] }]) },
  ]);
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.deepEqual(ok.value.spec.seed.parties[0]?.alsoOn, { "node-b": "confirmation", "node-c": "confirmation" });

  const refused = resolveNetwork(net.value, [{ input: app({ wallet: "observation" }, [{ id: "actor", on: "node-b", rights: [{ actAs: "treasury" }] }]) }]);
  assert.ok(!refused.ok);
  const messages = refused.problems.map((problem) => `${problem.file} ${problem.path}: ${problem.message}`);
  assert.ok(
    messages.some((line) => line.includes("seed.parties.0.alsoOn.wallet") && line.includes("belongs to the network spec")),
    messages.join("\n"),
  );
  assert.ok(
    messages.some((line) => line.includes("seed.users.0.rights.0") && line.includes('"treasury" is not hosted on node-b')),
    messages.join("\n"),
  );
});
