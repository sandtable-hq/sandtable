// Qualification scenario for the Admin API and the M3 topology views, against a real network. Needs
// a network that is up, with every unit running, and its daemon. Written, not run yet.
//
//   SANDTABLE_URL=http://127.0.0.1:<port> SANDTABLE_TOKEN=<token> [SANDTABLE_QUAL_STACK=<id>] \
//     node --disable-warning=ExperimentalWarning --test e2e/topology/admin.qual.ts
//
// It reads, except for one opt-in test: with SANDTABLE_QUAL_OFFLINE=<validator unit>, it takes that
// validator offline through the Admin API (its participant disconnects from its synchronizers; its
// data is kept, nothing restarts), records whether its validator app reconnects it (spike E13), and
// connects it again. Other units are not affected (PLAN.md section 6.7).
//
// The direct tests call the Admin API with packages/canton-client, so they check the client even
// before the daemon passes it the protos. They take the protos from SANDTABLE_QUAL_PROTOS, or copy
// them out of the local canton image with packages/runtime, which creates and removes one stopped
// temporary container. What each test checks is listed in packages/canton-client/README.md, "The
// Admin API". Facts that are recorded rather than asserted are printed as diagnostics.
//
// Not part of `npm test`, which runs *.test.ts only.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  coreRoutes,
  NodeError,
  pathOf,
  StackManifestSchema,
  TOKEN_HEADER,
  tokenHeaderValue,
  TOPOLOGY_MAPPING_KINDS,
  type AdminApi,
  type NetworkSnapshot,
  type NodeAccess,
  type RouteDef,
  type SynchronizerConnection,
  type TopologyStoreRef,
} from "@sandtable/model";
import { createNodeAccess } from "@sandtable/canton-client";
import { ensureProtoFiles } from "@sandtable/runtime";
import { topologyRoutes, uidOf, type AdminTopology } from "@sandtable/feature-topology/shared";

const root = join(import.meta.dirname, "..", "..");
const base = process.env["SANDTABLE_URL"];
const token = process.env["SANDTABLE_TOKEN"];
const offline = process.env["SANDTABLE_QUAL_OFFLINE"];
const skip = base === undefined || token === undefined ? "set SANDTABLE_URL and SANDTABLE_TOKEN to run against a daemon" : false;

async function call<Response>(route: RouteDef<unknown, unknown, Response>): Promise<Response> {
  const response = await fetch(`${base ?? ""}${pathOf(route)}`, {
    method: route.method,
    headers: { [TOKEN_HEADER]: tokenHeaderValue(token ?? ""), Accept: "application/json" },
  });
  assert.ok(response.ok, `${route.method} ${route.path} answered ${response.status}: ${await response.clone().text()}`);
  return (await response.json()) as Response;
}

// The stack to read the protos of: SANDTABLE_QUAL_STACK, or the only manifest that pins protos.
async function protosDir(): Promise<string> {
  const given = process.env["SANDTABLE_QUAL_PROTOS"];
  if (given !== undefined) return given;
  const names = (await readdir(join(root, "stacks"))).filter((name) => name.endsWith(".json") && !name.includes(".qualification."));
  const wanted = process.env["SANDTABLE_QUAL_STACK"];
  for (const name of names) {
    const manifest = StackManifestSchema.parse(JSON.parse(await readFile(join(root, "stacks", name), "utf8")));
    if (manifest.protos === undefined || (wanted !== undefined && manifest.id !== wanted)) continue;
    return (await ensureProtoFiles(manifest, join(root, ".sandtable", "cache", "protos"))).dir;
  }
  throw new Error("no stack manifest pins Admin API protos");
}

interface Direct {
  network: NetworkSnapshot;
  nodes: NodeAccess;
  admin(unit: string): AdminApi;
  running: NetworkSnapshot["units"];
  sv: NetworkSnapshot["units"][number];
}

let direct: Promise<Direct> | null = null;
function directAccess(): Promise<Direct> {
  direct ??= (async () => {
    const network = await call(coreRoutes.network);
    const nodes = createNodeAccess({
      endpoints: (unit) => network.units.find((entry) => entry.id === unit)?.endpoints ?? [],
      svUnit: network.units.find((unit) => unit.kind === "sv")?.id ?? "sv",
      adminProtos: await protosDir(),
      timeoutMs: 20_000,
    });
    const running = network.units.filter((unit) => (unit.kind === "sv" || unit.kind === "validator") && unit.status === "running");
    const sv = running.find((unit) => unit.kind === "sv");
    assert.ok(sv, "the sv unit is running");
    assert.ok(running.length >= 2, "the scenario needs the sv unit and at least one validator running");
    assert.ok(nodes.admin, "the client provides the Admin API");
    const admin = nodes.admin.bind(nodes);
    return { network, nodes, admin, running, sv };
  })();
  return direct;
}

function connected(connections: readonly SynchronizerConnection[]): SynchronizerConnection[] {
  return connections.filter((entry) => entry.connected);
}

test("each participant answers status, its connected synchronizers, and its traffic", { skip }, async (t: TestContext) => {
  const { admin, running } = await directAccess();
  for (const unit of running) {
    const participant = admin(unit.id).participant;
    const status = await participant.status();
    assert.equal(status.state, "running", `${unit.id} is initialized`);
    if (unit.participantId !== null) assert.equal(uidOf(status.uid ?? ""), uidOf(unit.participantId), `${unit.id}'s uid matches its participant id`);
    t.diagnostic(`${unit.id}: version ${status.version}, ${status.components.length} components, synchronizers ${JSON.stringify(status.synchronizers)}`);

    const links = connected(await participant.synchronizers());
    assert.ok(links.length >= 1, `${unit.id} is connected to a synchronizer`);
    for (const link of links) {
      assert.notEqual(link.synchronizerId, null, `${unit.id}'s connection to ${link.alias} has an id`);
      assert.equal(link.healthy, true, `${unit.id}'s connection to ${link.alias} is healthy`);
      t.diagnostic(`${unit.id}: ${link.alias} = ${link.synchronizerId}, physical ${link.physicalSynchronizerId}, sequencers ${link.sequencers.join(" ")}`);
      try {
        const traffic = await participant.traffic(link.synchronizerId ?? "");
        // Checks that the timestamp is microseconds since the epoch: within a day of now.
        assert.ok(Math.abs(Date.parse(traffic.at) - Date.now()) < 86_400_000, `${unit.id}'s traffic time ${traffic.at} is near now`);
        t.diagnostic(`${unit.id}: traffic on ${link.alias} ${JSON.stringify(traffic)}`);
      } catch (error) {
        // SV participants have unlimited traffic (PLAN.md section 4); what they answer is recorded.
        if (!(error instanceof NodeError) || unit.kind !== "sv") throw error;
        t.diagnostic(`${unit.id}: traffic answered ${error.reason} ${error.code ?? ""}: ${error.message}`);
      }
    }
  }
});

test("Canton's error id reaches NodeError.code", { skip }, async (t: TestContext) => {
  const { admin, running } = await directAccess();
  const unit = running[0]!;
  try {
    // An alias no participant has: nothing is disconnected.
    await admin(unit.id).participant.disconnect("st-qual-no-such-alias");
    t.diagnostic("disconnecting an unknown alias succeeded without an error");
  } catch (error) {
    assert.ok(error instanceof NodeError, String(error));
    t.diagnostic(`unknown alias: ${error.reason} ${error.code ?? "(no code)"}: ${error.message}`);
    assert.notEqual(error.code, null, "the error carries Canton's error id");
  }
});

test("topology stores and history on every participant and on the SV's sequencer and mediator", { skip }, async (t: TestContext) => {
  const { admin, running, sv } = await directAccess();
  const readers: [string, AdminApi["participant"]["topology"]][] = [
    ...running.map((unit) => [`${unit.id}/participant`, admin(unit.id).participant.topology] as [string, AdminApi["participant"]["topology"]]),
    [`${sv.id}/sequencer`, admin(sv.id).sequencer.topology],
    [`${sv.id}/mediator`, admin(sv.id).mediator.topology],
  ];
  for (const [id, topology] of readers) {
    const stores = await topology.stores();
    t.diagnostic(`${id}: stores ${JSON.stringify(stores)}`);
    const synchronizerStores = stores.filter((store): store is Extract<TopologyStoreRef, { kind: "synchronizer" }> => store.kind === "synchronizer");
    assert.ok(synchronizerStores.length >= 1, `${id} holds a synchronizer's store`);
    for (const store of [{ kind: "authorized" } as const, ...synchronizerStores]) {
      for (const mapping of TOPOLOGY_MAPPING_KINDS) {
        const head = await topology.transactions({ store, mapping });
        const history = await topology.transactions({ store, mapping, time: "history" });
        assert.ok(history.length >= head.length, `${id} ${store.kind} ${mapping}: history holds at least the head`);
        assert.ok(
          head.every((row) => row.validUntil === null),
          `${id} ${store.kind} ${mapping}: the head state is in effect`,
        );
        if (history.length > head.length) t.diagnostic(`${id} ${store.kind} ${mapping}: ${head.length} in effect, ${history.length} in history`);
      }
    }
    const store = synchronizerStores[0]!;
    const sequencers = await topology.transactions({ store, mapping: "sequencer-state" });
    assert.ok(
      sequencers.some((row) => row.content.kind === "sequencer-state" && row.content.active.length >= 1),
      `${id} lists an active sequencer`,
    );
    const mediators = await topology.transactions({ store, mapping: "mediator-state" });
    assert.ok(
      mediators.some((row) => row.content.kind === "mediator-state" && row.content.active.length >= 1),
      `${id} lists an active mediator`,
    );
    const hosting = await topology.transactions({ store, mapping: "party-to-participant" });
    t.diagnostic(
      `${id}: party-to-participant states seen: ${[...new Set(hosting.flatMap((row) => (row.content.kind === "party-to-participant" ? row.content.participants.map((p) => p.state) : [])))].join(", ")}`,
    );
  }
});

test("every running participant has a trust certificate and hosts its operator party, as the SV's sequencer sees it", { skip }, async () => {
  const { admin, running, sv } = await directAccess();
  const topology = admin(sv.id).sequencer.topology;
  const store = (await topology.stores()).find((entry) => entry.kind === "synchronizer");
  assert.ok(store, "the sequencer holds the synchronizer's store");
  const certificates = await topology.transactions({ store, mapping: "synchronizer-trust-certificate" });
  for (const unit of running) {
    if (unit.participantId === null) continue;
    const uid = uidOf(unit.participantId);
    assert.ok(
      certificates.some((row) => row.content.kind === "synchronizer-trust-certificate" && uidOf(row.content.participant) === uid),
      `${unit.id} has a trust certificate`,
    );
    if (unit.operatorParty === null) continue;
    const [mapping] = await topology.transactions({ store, mapping: "party-to-participant", filter: unit.operatorParty });
    assert.ok(
      mapping?.content.kind === "party-to-participant" && mapping.content.participants.some((p) => uidOf(p.participant) === uid),
      `${unit.id} hosts its operator party ${unit.operatorParty}`,
    );
  }
});

test("through the daemon: members and the timeline read every running node, with nothing unknown", { skip }, async () => {
  const topology = await call(topologyRoutes.adminRefresh);
  assertNoAdminGap(topology);
  const network = await call(coreRoutes.network);
  const running = network.units.filter((unit) => (unit.kind === "sv" || unit.kind === "validator") && unit.status === "running");
  for (const reader of topology.members.readers.filter((entry) => running.some((unit) => unit.id === entry.unit))) {
    assert.equal(reader.read.state, "ok", `${reader.id} was read: ${reader.read.detail ?? ""}`);
  }
  assert.deepEqual(topology.timeline.failures, [], "every list was read");
  assert.equal(topology.members.synchronizers.length >= 1, true);
  const synchronizer = topology.members.synchronizers[0]!;
  // One store per synchronizer: the participants and the SV's sequencer and mediator agree on its id.
  assert.ok(
    synchronizer.readers.length >= running.length + 2,
    `every running participant and the SV's sequencer and mediator hold ${synchronizer.synchronizerId}`,
  );
  assert.ok(synchronizer.sequencers.length >= 1 && synchronizer.mediators.length >= 1);
  for (const unit of running) {
    const row = synchronizer.participants.find((entry) => entry.unit === unit.id);
    assert.ok(row, `${unit.id} is a member`);
    assert.deepEqual(row.unknownAt, [], `${unit.id}'s membership is known on every node`);
  }
  assert.ok(
    topology.timeline.entries.every((entry) => entry.conflicting.length === 0),
    "no two nodes hold the same key and serial with different hashes",
  );
});

function assertNoAdminGap(topology: AdminTopology): void {
  const gap = topology.members.readers.find((reader) => /no Admin API|NO_PROTOS|adminProtos/.test(reader.read.detail ?? ""));
  assert.equal(
    gap,
    undefined,
    `the daemon reads no Admin API: ${gap?.read.detail ?? ""}. It must pass adminProtos to createNodeAccess (see packages/canton-client/README.md)`,
  );
}

test(
  "E13: a validator taken offline through the Admin API, and whether its validator app reconnects it",
  { skip: skip || (offline === undefined ? "set SANDTABLE_QUAL_OFFLINE=<validator unit> to take that validator offline" : false) },
  async (t: TestContext) => {
    const { admin, running } = await directAccess();
    const unit = running.find((entry) => entry.id === offline && entry.kind === "validator");
    assert.ok(unit, `${offline ?? ""} is a running validator`);
    const participant = admin(unit.id).participant;
    // Probe, act, probe.
    const before = connected(await participant.synchronizers());
    assert.ok(before.length >= 1, `${unit.id} is connected before`);
    for (const link of before) await participant.disconnect(link.alias);
    const after = await participant.synchronizers();
    for (const link of before)
      assert.equal(after.find((entry) => entry.alias === link.alias)?.connected, false, `${unit.id} is disconnected from ${link.alias}`);

    // Does the validator app reconnect it by itself? Recorded, not asserted (PLAN.md section 6.7).
    let reconnectedAfter: number | null = null;
    const started = Date.now();
    while (Date.now() - started < 120_000) {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      if (connected(await participant.synchronizers()).length === before.length) {
        reconnectedAfter = Date.now() - started;
        break;
      }
    }
    t.diagnostic(
      reconnectedAfter === null
        ? `${unit.id} stayed offline for 120 s`
        : `${unit.id} was reconnected by itself after about ${Math.round(reconnectedAfter / 1000)} s`,
    );

    for (const link of before) {
      const now = await participant.synchronizers();
      if (now.find((entry) => entry.alias === link.alias)?.connected === true) continue;
      assert.equal(await participant.reconnect(link.alias), true, `${unit.id} reconnects to ${link.alias}`);
    }
    assert.equal(connected(await participant.synchronizers()).length, before.length, `${unit.id} is back on every synchronizer`);
  },
);
