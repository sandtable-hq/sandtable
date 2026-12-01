import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError } from "@sandtable/model";
import { buildComposeProject } from "./builders.ts";
import { FakeClock } from "./clock.ts";
import { ADMIN_USER, FakeNodeAccess } from "./fake-nodes.ts";
import { FakeRuntimeDriver } from "./fake-runtime.ts";
import { linkFakes } from "./link.ts";

test("nodes answer while their hosts run, and go away when the hosts stop or crash", async () => {
  const clock = new FakeClock();
  const driver = new FakeRuntimeDriver({ clock });
  const nodes = new FakeNodeAccess({ clock });
  driver.defineServices("st-demo", [
    { name: "canton", containerName: "st-demo-canton" },
    { name: "splice", containerName: "st-demo-splice" },
  ]);
  const secret = nodes.issueSecret();
  nodes.addParticipant("bank-a");
  nodes.setAllStatus("down");
  // The test plays the layout's part: the Splice host starts with bank-a's secret.
  linkFakes(driver, nodes, {
    project: "st-demo",
    canton: "st-demo-canton",
    splice: "st-demo-splice",
    onSpliceStarted: () => nodes.startValidator("bank-a", secret),
  });
  const project = buildComposeProject({ project: "st-demo" });
  const ready = (): Promise<boolean> => nodes.ledger("bank-a", { userId: ADMIN_USER }).ready();

  await assert.rejects(ready(), NodeError);
  await driver.up(project);
  assert.equal(await ready(), true);
  assert.equal(await nodes.validatorApp("bank-a").ready(), true);
  assert.equal(await nodes.svApp().ready(), true);

  driver.exitContainer("st-demo-splice", 137);
  await assert.rejects(nodes.validatorApp("bank-a").ready(), NodeError);
  assert.equal(await ready(), true, "the Canton host still runs");
  await driver.stop(project);
  await assert.rejects(ready(), NodeError);
  await driver.up(project);
  assert.equal(await nodes.validatorApp("bank-a").ready(), true);
  assert.equal(nodes.licenses().length, 1, "onboarding again with the same secret grants no second license");
});
