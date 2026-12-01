// Qualification suite: recovery (PLAN.md sections 7.5, 7.8, 16, and 18, M1 exit). Runs against a
// real network through the daemon's control API, with faults injected from outside:
//
//   1. the daemon is killed in the middle of a change, started again, and the change completes
//   2. a shared host is killed, and the network converges with the same identities
//   3. a parked validator stays parked across a daemon restart
//   4. Docker is restarted: nothing starts by itself, intent is kept, and the network resumes
//
// Every step checks that nothing was applied twice. Killing the daemon during seeding joins this
// suite with M2. Test 4 needs SANDTABLE_QUAL_DOCKER_RESTART, a command that restarts Docker; without
// it the test is skipped and the suite does not pass.
//
// Run with `npm run qualify -- recovery`. Assumptions about the daemon are marked "Assumes".

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { coreRoutes, type NetworkSnapshot, type Plan } from "@sandtable/model";
import { QUAL_ENV } from "../harness/context.ts";
import { applyChanges, approveWaiting, bringUp, change, duplicateProblems, identities, unitOf, waitForNetwork, waitForPlan } from "../harness/control.ts";
import { hostContainer, killContainer, restartDocker } from "../harness/faults.ts";
import { MINUTE, PLAN_TIMEOUT, openSuite, type Suite } from "../harness/suite.ts";

const NETWORK = "qual-recovery";
const PORT_BASE = 31000;

let suite: Suite;

before(async () => {
  suite = await openSuite("recovery", { name: NETWORK, portBase: PORT_BASE, validators: ["r-a"] });
  const up = await bringUp(suite.daemon.client, PLAN_TIMEOUT);
  if (up.state !== "done") throw new Error(`the network did not come up: ${JSON.stringify(up.steps.filter((step) => step.state !== "done"))}`);
  await waitForNetwork(suite.daemon.client, "the network to run", allRunning, 10 * MINUTE);
});

after(async () => {
  await suite?.close();
});

const client = () => suite.daemon.client;
const network = (): Promise<NetworkSnapshot> => client().call(coreRoutes.network);
function allRunning(snapshot: NetworkSnapshot): boolean {
  return (
    snapshot.units.filter((unit) => unit.inSpec && unit.intent === "running").every((unit) => unit.status === "running" && unit.activity === null) &&
    snapshot.hosts.every((host) => host.status === "running")
  );
}

test("the daemon is killed in the middle of a change and the change completes after it starts again", async () => {
  const before = identities(await network());
  const from = suite.events.events.length;
  const plan = await approveWaiting(client(), await change(client(), [{ op: "add-validator", id: "r-b" }]));
  // Kill it while the shared hosts restart: the step whose interruption matters most (spike E4, c6).
  await suite.events.waitFor<Plan>(
    "plan",
    (event) => event.id === plan.id && event.steps.some((step) => step.id === plan.restart?.stepId && step.state === "running"),
    { timeoutMs: 5 * MINUTE, from },
  );
  await suite.restartDaemon({ kill: true });

  // Assumes: on start, the daemon resumes the interrupted operation under the same plan id, probing
  // each step again (PLAN.md section 7.5).
  const resumed = await waitForPlan(client(), plan.id, PLAN_TIMEOUT);
  assert.equal(resumed.state, "done", JSON.stringify(resumed.steps.filter((step) => step.state !== "done")));
  const after = await waitForNetwork(client(), "r-b to run", allRunning, 10 * MINUTE);
  assert.equal(unitOf(after, "r-b").status, "running");
  for (const [id, participant] of Object.entries(before)) assert.equal(unitOf(after, id).participantId, participant, `${id} kept its identity`);
  assert.deepEqual(duplicateProblems(after), []);
});

test("a killed shared host is restarted and the network converges with the same identities", async () => {
  const before = identities(await network());
  await killContainer(hostContainer(NETWORK, "canton"));
  // Assumes: the daemon notices the exit and restarts the host itself, a bounded number of times
  // (PLAN.md section 7.8), and reports the host as not running meanwhile.
  await waitForNetwork(
    client(),
    "the canton host to be reported down",
    (snapshot) => snapshot.hosts.some((host) => host.name === "canton" && host.status !== "running"),
    2 * MINUTE,
  );
  const after = await waitForNetwork(client(), "the network to run again", allRunning, 10 * MINUTE);
  assert.deepEqual(identities(after), before);
  assert.deepEqual(duplicateProblems(after), []);
});

test("a parked validator stays parked across a daemon restart", async () => {
  const before = identities(await network());
  assert.equal((await applyChanges(client(), [{ op: "set-intent", id: "r-b", intent: "stopped" }], PLAN_TIMEOUT)).state, "done");
  await suite.restartDaemon();
  const after = await waitForNetwork(client(), "the daemon to report the network", (snapshot) => snapshot.units.length > 0, MINUTE);
  assert.equal(unitOf(after, "r-b").intent, "stopped");
  assert.equal(unitOf(after, "r-b").status, "stopped");
  assert.ok(allRunning(after), "every other unit runs");
  assert.equal((await applyChanges(client(), [{ op: "set-intent", id: "r-b", intent: "running" }], PLAN_TIMEOUT)).state, "done");
  const back = await waitForNetwork(client(), "r-b to run again", allRunning, 10 * MINUTE);
  assert.deepEqual(identities(back), before);
});

const dockerRestart = process.env[QUAL_ENV.dockerRestart]?.trim();

test(
  "after a Docker restart nothing starts by itself, intent is kept, and the network resumes",
  { skip: dockerRestart ? false : `set ${QUAL_ENV.dockerRestart} to a command that restarts Docker` },
  async () => {
    const before = identities(await network());
    assert.equal((await applyChanges(client(), [{ op: "set-intent", id: "r-b", intent: "stopped" }], PLAN_TIMEOUT)).state, "done");
    await restartDocker(dockerRestart!);
    // Under restart "no", Docker starts nothing, and units whose intent is running show their hosts
    // as interrupted (PLAN.md section 7.8, E3).
    const interrupted = await waitForNetwork(
      client(),
      "the shared hosts to be reported interrupted",
      (snapshot) => snapshot.hosts.some((host) => host.status === "interrupted"),
      5 * MINUTE,
    );
    assert.ok(
      interrupted.hosts.every((host) => host.status !== "running"),
      "no host started by itself",
    );
    // Assumes: resuming is a plan from the spec, approved like any other.
    const resumed = await bringUp(client(), PLAN_TIMEOUT);
    assert.equal(resumed.state, "done");
    const after = await waitForNetwork(client(), "the network to run again", allRunning, 10 * MINUTE);
    assert.equal(unitOf(after, "r-b").intent, "stopped", "the parked validator is still parked");
    assert.deepEqual(identities(after), before);
    assert.equal((await applyChanges(client(), [{ op: "set-intent", id: "r-b", intent: "running" }], PLAN_TIMEOUT)).state, "done");
    assert.deepEqual(duplicateProblems(await waitForNetwork(client(), "r-b to run again", allRunning, 10 * MINUTE)), []);
  },
);
