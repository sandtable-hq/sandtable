// Qualification scenario for the topology feature: party hosting and the vetting matrix, read from a
// real network through a running daemon. Needs a network that is up, with every unit running.
// It changes nothing: it only reads.
//
//   SANDTABLE_URL=http://127.0.0.1:<port> SANDTABLE_TOKEN=<token> \
//     node --disable-warning=ExperimentalWarning --test e2e/topology/topology.qual.ts
//
// Not part of `npm test`, which runs *.test.ts only.

import assert from "node:assert/strict";
import { test } from "node:test";
import { coreRoutes, pathOf, TOKEN_HEADER, tokenHeaderValue, type RouteDef } from "@sandtable/model";
import { topologyRoutes, type TopologySnapshot } from "@sandtable/feature-topology/shared";

const base = process.env["SANDTABLE_URL"];
const token = process.env["SANDTABLE_TOKEN"];
const skip = base === undefined || token === undefined ? "set SANDTABLE_URL and SANDTABLE_TOKEN to run against a daemon" : false;

async function call<Response>(route: RouteDef<unknown, unknown, Response>): Promise<Response> {
  const response = await fetch(`${base ?? ""}${pathOf(route)}`, {
    method: route.method,
    headers: { [TOKEN_HEADER]: tokenHeaderValue(token ?? ""), Accept: "application/json" },
  });
  assert.ok(response.ok, `${route.method} ${route.path} answered ${response.status}: ${await response.clone().text()}`);
  return (await response.json()) as Response;
}

// A topology change can take a moment to reach every participant. Reads again until the two
// vetting sources agree, for up to a minute.
async function settledSnapshot(): Promise<TopologySnapshot> {
  let snapshot = await call(topologyRoutes.refresh);
  for (let tries = 0; tries < 12 && snapshot.vetting.disagreements.length > 0; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    snapshot = await call(topologyRoutes.refresh);
  }
  return snapshot;
}

test("every running unit is read, and hosts its own operator party and the parties seeded on it", { skip }, async () => {
  const network = await call(coreRoutes.network);
  const env = await call(coreRoutes.env);
  const { parties } = await settledSnapshot();
  const running = network.units.filter((unit) => unit.kind !== "synchronizer" && unit.status === "running");
  assert.ok(running.length >= 2, "the scenario needs the sv unit and at least one validator running");

  for (const unit of running) {
    const read = parties.units.find((u) => u.unit === unit.id);
    assert.equal(read?.parties.state, "ok", `${unit.id} was read: ${read?.parties.detail ?? "missing"}`);
    if (unit.participantId !== null) assert.equal(read?.participantId, unit.participantId, `${unit.id}'s participant id matches state`);
    if (unit.operatorParty !== null) {
      const row = parties.parties.find((p) => p.party === unit.operatorParty);
      assert.ok(row?.hostedOn.includes(unit.id), `${unit.id} hosts its operator party`);
    }
  }
  for (const unit of env.units) {
    if (!running.some((r) => r.id === unit.id)) continue;
    for (const [alias, party] of Object.entries(unit.parties)) {
      const row = parties.parties.find((p) => p.party === party);
      assert.ok(row?.hostedOn.includes(unit.id), `${alias} is hosted on ${unit.id}`);
      assert.equal(row?.alias, alias);
    }
  }
});

test("vetting is read from one participant, checked against another, and every running unit has vetted the network's own packages", { skip }, async () => {
  const network = await call(coreRoutes.network);
  const { vetting } = await settledSnapshot();
  assert.notEqual(vetting.source, null, "a participant gave its vetting");
  assert.notEqual(vetting.check, null, "a second participant checked it");
  assert.deepEqual(vetting.disagreements, [], "the two sources agree once topology has settled");
  assert.ok(vetting.synchronizers.length >= 1);

  const running = network.units.filter((unit) => unit.kind !== "synchronizer" && unit.status === "running").map((unit) => unit.id);
  for (const id of running) {
    const index = vetting.columns.findIndex((column) => column.unit === id && column.origin === "unit");
    assert.notEqual(index, -1, `${id} has a column`);
    const cells = vetting.rows.map((row) => row.cells[index]);
    assert.ok(
      cells.every((cell) => cell?.kind !== "unknown"),
      `no cell of ${id} is unknown`,
    );
    // Splice's own packages are uploaded and vetted on every participant of the network.
    const splice = vetting.rows.filter((row) => row.name?.startsWith("splice-") && row.uploadedTo.includes(id));
    assert.ok(splice.length > 0, `${id} holds Splice packages`);
    assert.ok(
      splice.some((row) => row.cells[index]?.kind === "vetted"),
      `${id} has vetted a Splice package it holds`,
    );
  }
});
