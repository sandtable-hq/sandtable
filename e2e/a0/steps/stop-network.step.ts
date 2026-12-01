// Stops a qualification network, keeping its data, through the daemon's control API, the way a suite's
// close does (e2e/harness/suite.ts): it starts the daemon on the network's spec, sets every running
// unit's intent to stopped through an approved plan, and stops the daemon. `npm run a0` runs it after
// the experiments for qual-a0, and after a step that was interrupted or left its network running.
// Nothing is removed.
//
//   SANDTABLE_A0_STOP_SPEC=<spec file> SANDTABLE_A0_STOP_SUITE=<qualification folder name>

import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { test, type TestContext } from "node:test";
import { qualificationContext } from "../../harness/context.ts";
import { stopAll, waitForNetwork } from "../../harness/control.ts";
import { MINUTE, PLAN_TIMEOUT, openSuiteAt } from "../../harness/suite.ts";

const suiteName = process.env["SANDTABLE_A0_STOP_SUITE"] ?? "";
const given = process.env["SANDTABLE_A0_STOP_SPEC"] ?? "";

test("the network is stopped, keeping its data", async (t: TestContext) => {
  assert.ok(suiteName !== "" && given !== "", "set SANDTABLE_A0_STOP_SPEC and SANDTABLE_A0_STOP_SUITE");
  const ctx = qualificationContext(suiteName);
  assert.equal(ctx.keep, false, "SANDTABLE_QUAL_KEEP is 1, so nothing is stopped");
  const spec = isAbsolute(given) ? given : join(ctx.root, given);
  const exists = await access(spec).then(
    () => true,
    () => false,
  );
  if (!exists) {
    t.diagnostic(`${given} does not exist: this network was never opened, so there is nothing to stop`);
    return;
  }
  const suite = await openSuiteAt(suiteName, spec);
  try {
    const client = suite.daemon.client;
    const plan = await stopAll(client, PLAN_TIMEOUT);
    if (plan !== null) assert.equal(plan.state, "done", `the plan that stops it ended ${plan.state}`);
    const network = await waitForNetwork(
      client,
      "every unit to be stopped",
      (snapshot) => snapshot.units.every((unit) => unit.status !== "running"),
      2 * MINUTE,
    );
    t.diagnostic(plan === null ? `${network.name} was already stopped` : `${network.name} stopped, its data kept`);
  } finally {
    await suite.close();
  }
});
