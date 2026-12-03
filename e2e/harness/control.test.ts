// The suites' steps and checks, against the fixture daemon, and DaemonProcess starting the fixture
// daemon in place of the real one.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { coreRoutes, type NetworkSnapshot } from "@sandtable/model";
import { EventLog, FakeClock, buildNetworkSnapshot, buildSpec, buildUnitSnapshot, createControlClient, startFixtureDaemon } from "@sandtable/testkit";
import {
  applyChanges,
  bringUp,
  bringUpPlans,
  change,
  duplicateProblems,
  identities,
  restartEpisodes,
  stopAll,
  unitOf,
  waitForNetwork,
  waitForPlan,
  waitUntil,
} from "./control.ts";
import { DaemonProcess } from "./daemon.ts";
import { freePort } from "./faults.ts";

async function fixture(t: TestContext) {
  const network = buildNetworkSnapshot({ spec: buildSpec({ validators: ["bank-a"] }) });
  const daemon = await startFixtureDaemon({ token: "t", clock: new FakeClock(), fixtures: { network, plans: [] } });
  t.after(() => daemon.close());
  return { daemon, client: createControlClient({ baseUrl: daemon.url, token: "t" }) };
}

test("bring up, change, approve, and wait: the steps the suites take", async (t) => {
  const { client } = await fixture(t);
  const log = await EventLog.open(client);
  t.after(() => log.close());
  assert.equal((await bringUp(client, 5000)).state, "done");
  const from = log.events.length;
  const added = await applyChanges(
    client,
    [
      { op: "add-validator", id: "q-a" },
      { op: "add-validator", id: "q-b" },
    ],
    5000,
  );
  assert.equal(added.state, "done");
  const network = await waitForNetwork(client, "q-a to run", (snapshot) => unitOf(snapshot, "q-a").status === "running", 5000);
  assert.deepEqual(duplicateProblems(network), []);
  assert.equal(restartEpisodes(log.all<NetworkSnapshot>("network").slice(from)), 1);
  assert.deepEqual(Object.keys(identities(network)), ["global", "bank-a", "q-a", "q-b"]);

  const removal = await change(client, [{ op: "remove-unit", id: "q-b" }]);
  assert.equal(removal.state, "awaiting-approval");
  await assert.rejects(waitForPlan(client, removal.id, 300), /timed out after 0 s waiting for plan/);

  const stopped = await stopAll(client, 5000);
  assert.equal(stopped?.state, "done");
  const after = await client.call(coreRoutes.network);
  // q-b left the spec with the removal change, so it is not part of the network to stop.
  assert.ok(after.units.filter((unit) => unit.inSpec).every((unit) => unit.intent === "stopped"));
  assert.equal(await stopAll(client, 5000), null);
  assert.throws(() => unitOf(after, "nope"), /no unit nope/);
});

test("bring up starts a network an earlier run's close stopped, and leaves a unit parked on purpose", async (t) => {
  const { client } = await fixture(t);
  assert.equal((await bringUp(client, 5000)).state, "done");
  assert.equal((await stopAll(client, 5000))?.state, "done");
  // The next run: every unit is stopped, so bringing up starts them all, in a plan of its own first.
  const plans = await bringUpPlans(client, 5000);
  assert.equal(plans.length, 2);
  assert.ok(plans.every((plan) => plan.state === "done"));
  const started = await client.call(coreRoutes.network);
  assert.deepEqual(
    started.units.filter((unit) => unit.inSpec).map((unit) => [unit.id, unit.intent]),
    [
      ["global", "running"],
      ["bank-a", "running"],
    ],
  );
  // A suite parks bank-a in a network that runs: bringing up keeps it parked, in one plan.
  assert.equal((await applyChanges(client, [{ op: "set-intent", id: "bank-a", intent: "stopped" }], 5000)).state, "done");
  assert.equal((await bringUpPlans(client, 5000)).length, 1);
  assert.equal(unitOf(await client.call(coreRoutes.network), "bank-a").intent, "stopped");
});

test("duplicates and restarts are counted from snapshots", () => {
  const base = buildNetworkSnapshot();
  const twice: NetworkSnapshot = { ...base, units: [...base.units, base.units[1]!] };
  assert.deepEqual(duplicateProblems(twice), [
    "unit bank-a is listed twice",
    `participant ${base.units[1]!.participantId} belongs to two units`,
    `operator party ${base.units[1]!.operatorParty} belongs to two units`,
  ]);
  const departedToo: NetworkSnapshot = {
    ...base,
    departed: [{ id: "bank-a", instanceId: base.units[1]!.instanceId!, participantId: null, removedAt: base.observedAt }],
  };
  assert.deepEqual(duplicateProblems(departedToo), ["unit bank-a is also departed"]);
  const restarting = { ...base, units: base.units.map((unit) => buildUnitSnapshot({ ...unit, activity: "restarting" })) };
  assert.equal(restartEpisodes([base, restarting, restarting, base, restarting, base]), 2);
});

test("waiting retries while the daemon cannot be reached and gives up at the deadline", async () => {
  let calls = 0;
  const value = await waitUntil(
    "a value",
    async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("fetch failed");
      return calls === 3 ? "ready" : undefined;
    },
    { timeoutMs: 2000, intervalMs: 1 },
  );
  assert.equal(value, "ready");
  await assert.rejects(
    waitUntil("nothing", async () => undefined, { timeoutMs: 20, intervalMs: 5 }),
    /timed out after 0 s waiting for nothing/,
  );
  await assert.rejects(
    waitUntil(
      "a bug",
      async () => {
        throw new RangeError("not retried");
      },
      { timeoutMs: 1000 },
    ),
    RangeError,
  );
});

test("DaemonProcess starts a daemon, follows the URL it prints, and survives a kill", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sandtable-daemon-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const daemon = new DaemonProcess({
    command: [
      "node",
      "--disable-warning=ExperimentalWarning",
      join(import.meta.dirname, "..", "..", "packages", "testkit", "src", "fixture-daemon-main.ts"),
      "--step-ms",
      "0",
    ],
    cwd: dir,
    specPath: join(dir, "sandtable.json"),
    port: await freePort(),
    token: "given-token",
    logFile: join(dir, "daemon.log"),
    readyTimeoutMs: 20_000,
  });
  t.after(() => daemon.kill());
  await daemon.start();
  assert.ok(daemon.running);
  assert.notEqual(daemon.token, "given-token", "the token printed in the URL fragment wins");
  assert.equal((await daemon.client.call(coreRoutes.network)).name, "demo");
  await assert.rejects(daemon.start(), /already running/);
  await daemon.kill("SIGKILL");
  assert.equal(daemon.running, false);
  await daemon.start();
  assert.ok((await daemon.client.call(coreRoutes.plans)).length > 0);
  await daemon.restart();
  assert.ok(daemon.running);
  await daemon.stop();
  assert.match(daemon.output, /#token=/);
  assert.match(await readFile(join(dir, "daemon.log"), "utf8"), /Fixture daemon on/);

  const broken = new DaemonProcess({
    command: ["node", "-e", "process.exit(3)"],
    cwd: dir,
    specPath: "x",
    port: await freePort(),
    token: "t",
    readyTimeoutMs: 5000,
  });
  await assert.rejects(broken.start(), /exited before it was ready/);
});
