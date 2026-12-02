// The demo daemon gives every screen something to show: it is started as `npm run demo` starts it,
// without the timers, and each screen's routes are read through HTTP.

import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { Env, NetworkSnapshot, Plan } from "@sandtable/model";
import { PARKED, startDemo, WAITING, type DemoHandle } from "./demo-daemon.ts";
import { REPO_ROOT } from "./project.ts";

interface Header {
  updateId: string;
  commandId: string | null;
  templates: string[];
}

function client(demo: DemoHandle) {
  const call = async <T>(path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${demo.url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${demo.token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = (await response.json()) as T;
    assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(answer)}`);
    return answer;
  };
  const updates = async (unit: string): Promise<Header[]> =>
    (await call<{ headers: Header[] }>(`/api/ledger/units/${unit}/updates/page`, { limit: 200 })).headers;
  const cells = async (updateId: string): Promise<Record<string, string>> => {
    const row = await call<{ cells: { unit: string; cell: { kind: string } }[] }>(`/api/ledger/privacy/updates/${updateId}`);
    return Object.fromEntries(row.cells.map((cell) => [cell.unit, cell.cell.kind]));
  };
  return { call, updates, cells };
}

test("the default demo: a running network, a ledger every validator sees part of, topology, users, and DARs", async () => {
  const demo = await startDemo({ port: 0, trickleMs: null, webDist: null, log: () => undefined });
  try {
    const { call, updates, cells } = client(demo);

    // Network: the SV and three validators run in the three shared hosts, with memory.
    const network = await call<NetworkSnapshot>("/api/network");
    assert.deepEqual(
      network.units.map((unit) => [unit.id, unit.status]),
      [
        // An app's validators come before the network spec's own (model resolveNetwork).
        ["global", "running"],
        ["issuer", "running"],
        ["bank-a", "running"],
        ["bank-b", "running"],
      ],
    );
    assert.deepEqual(
      network.apps.map((app) => [app.id, app.title, app.validators, app.parties, app.users]),
      [["registry", "Share registry", ["issuer"], ["carol"], ["carol-app", "auditor"]]],
    );
    assert.ok(network.hosts.every((host) => host.status === "running" && (host.memoryMiB ?? 0) > 0));
    assert.ok(network.links.every((link) => link.state === "connected"));
    const plans = await call<Plan[]>("/api/plans");
    assert.deepEqual(
      plans.map((plan) => [plan.title, plan.state]),
      [["Create network demo", "done"]],
    );
    const logs = await call<{ unit: string | null; text: string }[]>("/api/units/bank-a/logs");
    assert.ok(logs.some((line) => line.unit === "bank-a" && line.text.includes("transaction")));

    // Connect: the contract has every unit's parties and seeded users, and a token for any user.
    const env = await call<Env>("/api/env");
    assert.equal(env.version, 1);
    assert.deepEqual(
      env.units.map((unit) => [unit.id, Object.keys(unit.parties), unit.users]),
      [
        ["global", [], []],
        ["issuer", ["carol"], ["carol-app", "auditor"]],
        ["bank-a", ["alice"], ["alice-app"]],
        ["bank-b", ["bob"], ["bob-app"]],
      ],
    );
    assert.deepEqual(
      env.apps.map((app) => [app.id, app.validators, Object.keys(app.parties), app.users]),
      [["registry", ["issuer"], ["carol"], ["carol-app", "auditor"]]],
    );
    const minted = await call<{ token: string }>("/api/tokens", { unit: "bank-a", user: "alice-app" });
    assert.match(minted.token, /^eyJ/);

    // Ledger: every collector is live, and the trades show privacy at work.
    const collectors = await call<{ unit: string; state: string; lastOffset: number | null }[]>("/api/ledger/collectors");
    assert.ok(
      collectors.every((collector) => collector.state === "live" && (collector.lastOffset ?? 0) > 0),
      JSON.stringify(collectors),
    );
    assert.ok(demo.transactions() >= 40, `${demo.transactions()} transactions`);
    const issuer = await updates("issuer");
    const settle = issuer.find((header) => header.commandId?.includes("settle"));
    assert.ok(settle !== undefined);
    assert.deepEqual(await cells(settle.updateId), { global: "no-events", "bank-a": "sees", "bank-b": "sees", issuer: "sees" });
    const proposal = (await updates("bank-a")).find((header) => header.commandId?.includes("propose"));
    assert.ok(proposal !== undefined);
    assert.deepEqual(await cells(proposal.updateId), { global: "no-events", "bank-a": "sees", "bank-b": "sees", issuer: "no-events" });
    const sv = await updates("global");
    assert.ok(sv.some((header) => header.templates.some((template) => template.endsWith(":Splice.ValidatorOnboarding:ValidatorOnboarding"))));
    for (const unit of ["global", "bank-a", "issuer"]) {
      const acs = await call<{ contracts: unknown[] }>(`/api/ledger/units/${unit}/active-contracts/page`, {});
      assert.ok(acs.contracts.length > 0, `${unit} has active contracts`);
    }

    // Topology: hosting, vetting with gaps, and the Admin API's members and timeline.
    const hosting = await call<{ parties: { hint: string; hostedOn: string[] }[] }>("/api/topology/parties");
    const hosts = Object.fromEntries(hosting.parties.map((party) => [party.hint, party.hostedOn]));
    assert.deepEqual(
      ["alice", "bob", "carol", "dave"].map((hint) => hosts[hint]),
      [["bank-a"], ["bank-b"], ["issuer"], ["bank-b"]],
    );
    const vetting = await call<{ rows: { cells: { kind: string }[] }[] }>("/api/topology/vetting");
    const kinds = new Set(vetting.rows.flatMap((row) => row.cells.map((cell) => cell.kind)));
    assert.ok(kinds.has("vetted") && kinds.has("not-vetted"), [...kinds].join(", "));
    const members = await call<{ synchronizers: { sequencers: unknown[]; mediators: unknown[]; participants: unknown[] }[] }>("/api/topology/members");
    assert.equal(members.synchronizers.length, 1);
    assert.equal(members.synchronizers[0]?.sequencers.length, 1);
    assert.equal(members.synchronizers[0]?.mediators.length, 1);
    assert.equal(members.synchronizers[0]?.participants.length, 4);
    const timeline = await call<{ entries: { mapping: string }[] }>("/api/topology/transactions");
    assert.ok(timeline.entries.some((entry) => entry.mapping === "party-to-participant"));
    assert.ok(timeline.entries.some((entry) => entry.mapping === "vetted-packages"));

    // Permissions: users in the spec, users that are not, and a right the node lost.
    const users = await call<{ units: { unit: string; users: { id: string; inSpec: boolean; specOnly: unknown[] }[] }[] }>("/api/permissions/users");
    const user = (unit: string, id: string) => users.units.find((entry) => entry.unit === unit)?.users.find((entry) => entry.id === id);
    assert.equal(user("bank-a", "alice-app")?.inSpec, true);
    assert.equal(user("bank-a", "ops-dashboard")?.inSpec, false);
    assert.equal(user("bank-b", "bob-app")?.specOnly.length, 1);

    // Deploy: the seed's DAR on every validator, another not in the spec, and the seed's templates.
    const dars = await call<{ dars: { sha256: string; units: { unit: string; inSpec: boolean; onNode: string }[] }[] }>("/api/deploy/dars");
    assert.equal(dars.dars.length, 2);
    const seeded = dars.dars.find((dar) => dar.units.every((cell) => cell.inSpec && cell.onNode === "yes"));
    assert.ok(seeded !== undefined, JSON.stringify(dars.dars.map((dar) => dar.units)));
    assert.ok(dars.dars.some((dar) => dar.units.some((cell) => !cell.inSpec && cell.onNode === "yes")));
    const types = await call<{ status: string }>(`/api/deploy/dars/${seeded.sha256}/types`);
    assert.equal(types.status, "read");
  } finally {
    await demo.stop();
  }
  await assert.rejects(stat(demo.dir), "the project folder is removed");
});

test("the busy demo: a parked validator keeps its history, and a plan waits for approval", async () => {
  const demo = await startDemo({ scenario: "busy", port: 0, trickleMs: null, webDist: null, log: () => undefined });
  try {
    const { call, updates, cells } = client(demo);
    const network = await call<NetworkSnapshot>("/api/network");
    const unit = (id: string) => network.units.find((candidate) => candidate.id === id);
    assert.equal(unit(PARKED)?.status, "stopped");
    assert.equal(unit(PARKED)?.intent, "stopped");
    assert.equal(unit(WAITING)?.status, "absent");
    const plans = await call<Plan[]>("/api/plans");
    assert.deepEqual(plans.map((plan) => [plan.title, plan.state]).sort(), [
      [`Add ${WAITING}`, "awaiting-approval"],
      ["Create network demo", "done"],
      [`Park ${PARKED}`, "done"],
    ]);

    const collectors = await call<{ unit: string; state: string; lastOffset: number | null }[]>("/api/ledger/collectors");
    const parked = collectors.find((collector) => collector.unit === PARKED);
    assert.equal(parked?.state, "paused");
    assert.ok((parked?.lastOffset ?? 0) > 0, "the index kept what was read before the park");
    const settle = (await updates("bank-a")).find(
      (header) => header.commandId === null && header.templates.some((template) => template.endsWith("Trade.Dvp:Trade")),
    );
    assert.ok(settle !== undefined);
    assert.equal((await cells(settle.updateId))[PARKED], "unknown");
  } finally {
    await demo.stop();
  }
});

test("the demo with a Daml project: its DAR is seeded with its real packages, and watch mode finds the project", async () => {
  const daml = join(REPO_ROOT, "samples", "hello", "daml");
  const demo = await startDemo({ port: 0, trickleMs: null, webDist: null, daml, log: () => undefined });
  try {
    const { call } = client(demo);
    const watch = await call<{ on: boolean; dars: { dar: string; on: string[]; project: { dir: string; name: string } | null }[] }>("/api/deploy/watch");
    assert.equal(watch.on, false);
    const hello = watch.dars.find((dar) => dar.dar === "./daml/sandtable-hello-0.1.0.dar");
    assert.deepEqual(hello?.on, ["bank-a", "bank-b"]);
    assert.deepEqual([hello?.project?.dir, hello?.project?.name], ["./daml", "sandtable-hello"]);
    // The fake nodes list the DAR's packages by their real ids, as a participant would.
    const packages = await call<{ packages: { packageId: string; name: string | null }[] }>("/api/deploy/units/bank-b/packages");
    assert.ok(
      packages.packages.some((ref) => ref.name === "sandtable-hello" && ref.packageId === "07279af7560762b2492f00b12595decf093b00df9975da134d51a316047647d5"),
    );
  } finally {
    await demo.stop();
  }
});
