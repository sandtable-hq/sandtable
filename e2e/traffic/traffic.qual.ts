// Qualification suite: traffic (PLAN.md section 17, milestone M5, phase T1's exit). Runs against a
// real network of its own, through the daemon's control API only:
//
//   1. two validators come up, and the synchronizer's traffic parameters are read from its topology
//   2. a transaction from bank-a to bob on bank-b: its envelopes add up to what bank-a paid, every
//      view the mediator saw is on one envelope, each view envelope's cost has a size for the
//      participants it went to, and its view went to both validators
//   3. a transaction of a party hosted on both validators: its view goes to both
//   4. every participant and the SV's mediator are listed, the SV's with unlimited traffic
//   5. after a burst of transactions, which lowers bank-a's free allowance enough for its spending to
//      be known: what bank-a spent beyond its transactions is never negative, and the burst's
//      transactions are counted for bank-a
//   6. the stack pins where the formula comes from, so a stack whose formula changed cannot pass
//
// The checks in 2 and 3 are the ones the copy of the formula must pass on every envelope: the
// sequencer reports only costs, so a copy that drifted gives a cost no size gives, or envelopes that
// do not add up.
//
// Run with `npm run qualify -- traffic`. Needs Docker with about 4 GB free and apps/daemon. The DAR is
// the hello sample's, committed in samples/hello/daml.
//
// Assumes: a burst of 12 transactions lowers bank-a's free allowance by more than a sample's refill
// (10,000 bytes at Splice's defaults), which E23's costs of 2,600 to 3,000 bytes each suggest.

import assert from "node:assert/strict";
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { coreRoutes, StackManifestSchema, type Env } from "@sandtable/model";
import { deployRoutes, type SubmitResponse } from "@sandtable/feature-deploy/shared";
import { microsOf, trafficRoutes, type MemberInterval, type MembersTraffic, type TransactionTraffic } from "@sandtable/feature-traffic/shared";
import type { SpecOptions } from "@sandtable/testkit";
import { bringUpPlans, waitForNetwork, waitUntil } from "../harness/control.ts";
import { MINUTE, PLAN_TIMEOUT, openSuite, type Suite } from "../harness/suite.ts";

const NETWORK = "qual-traffic";
const PORT_BASE = 37000;
const VALIDATORS = ["bank-a", "bank-b"] as const;
const TOKEN = "#sandtable-hello:Hello:Token";
const BURST = 12;

let suite: Suite;
const run = Date.now().toString(36);
const party: Record<"alice" | "bob" | "treasury", string> = { alice: "", bob: "", treasury: "" };
let bankA = "";
let burstFrom = "";

const SPEC: SpecOptions = {
  name: NETWORK,
  portBase: PORT_BASE,
  validators: [...VALIDATORS],
  parties: [
    { alias: "alice", on: "bank-a" },
    { alias: "bob", on: "bank-b" },
    { alias: "treasury", on: "bank-a", alsoOn: { "bank-b": "confirmation" } },
  ],
  dars: [{ path: "./hello.dar", on: [...VALIDATORS] }],
};

before(async () => {
  suite = await openSuite("traffic", SPEC);
  await copyFile(join(suite.ctx.root, "samples", "hello", "daml", "sandtable-hello-0.1.0.dar"), join(suite.ctx.workdir, "hello.dar"));
});

after(async () => {
  await suite?.close();
});

const client = () => suite.daemon.client;

async function token(actAs: string, owner: string, name: string): Promise<Extract<SubmitResponse, { outcome: "committed" }>> {
  const response = await client().call(deployRoutes.submit, {
    body: {
      on: "bank-a",
      actAs: [actAs],
      templateId: TOKEN,
      arguments: { issuer: actAs, owner, description: `traffic ${name}` },
      commandId: `qt-${run}-${name}`,
    },
  });
  assert.equal(response.outcome, "committed", JSON.stringify(response));
  if (response.outcome !== "committed") throw new Error("not committed");
  return response;
}

function checked(traffic: TransactionTraffic): void {
  console.log(
    `${traffic.updateId.slice(0, 16)}…: ${traffic.totalCost} bytes in ${traffic.envelopes.length} envelopes (${traffic.envelopes.map((envelope) => envelope.cost).join(", ")})${traffic.unknowns.length > 0 ? `; unknown: ${traffic.unknowns.join(" ")}` : ""}`,
  );
  assert.deepEqual(traffic.checks, { addsUp: true, everyViewOnce: true, sizesFit: true }, JSON.stringify(traffic));
}

const viewUnits = (traffic: TransactionTraffic): string[] =>
  [
    ...new Set(traffic.envelopes.flatMap((envelope) => (envelope.views.length === 0 ? [] : (envelope.recipients?.units ?? []).map((unit) => unit ?? "?")))),
  ].sort();

test("two validators come up, and the synchronizer's traffic parameters are read from its topology", async () => {
  const plans = await bringUpPlans(client(), PLAN_TIMEOUT);
  for (const plan of plans) assert.equal(plan.state, "done", JSON.stringify(plan.steps.filter((step) => step.state !== "done")));
  const network = await waitForNetwork(
    client(),
    "every unit to run",
    (snapshot) => snapshot.units.filter((unit) => unit.inSpec).every((unit) => unit.status === "running" && unit.activity === null),
    5 * MINUTE,
  );
  bankA = network.units.find((unit) => unit.id === "bank-a")?.participantId?.replace(/^PAR::/, "") ?? "";
  const env: Env = await client().call(coreRoutes.env);
  party.alice = env.units.find((unit) => unit.id === "bank-a")?.parties["alice"] ?? "";
  party.treasury = env.units.find((unit) => unit.id === "bank-a")?.parties["treasury"] ?? "";
  party.bob = env.units.find((unit) => unit.id === "bank-b")?.parties["bob"] ?? "";
  assert.ok(party.alice !== "" && party.bob !== "" && party.treasury !== "", "alice, bob, and treasury are allocated");
  const view = await client().call(trafficRoutes.parameters);
  assert.equal(view.unknown, null);
  assert.ok(view.parameters !== null, "the synchronizer has traffic control");
  assert.ok(view.parameters.readVsWriteScalingFactor > 0);
  console.log(`parameters: ${JSON.stringify(view.parameters)}, protocol version ${view.protocolVersion ?? "not named"}`);
});

test("a transaction's envelopes add up to what its submitter paid, and its view went to both validators", async () => {
  const committed = await token(party.alice, party.bob, "two-validators");
  const traffic = await client().call(trafficRoutes.transaction, { params: { updateId: committed.update.header.updateId }, body: { unit: "bank-a" } });
  checked(traffic);
  const paid = committed.update.header.paidTrafficCost;
  if (paid !== null) assert.equal(traffic.totalCost, paid, "the sequencer's charge is the paid traffic cost");
  else console.log("the submitter's view did not report a paid traffic cost");
  assert.equal(traffic.submittingParticipant?.unit, "bank-a");
  assert.deepEqual(viewUnits(traffic), ["bank-a", "bank-b"]);
});

test("a party hosted on both validators: its view goes to both", async () => {
  const committed = await token(party.treasury, party.treasury, "multi-hosted");
  const traffic = await client().call(trafficRoutes.transaction, { params: { updateId: committed.update.header.updateId }, body: { unit: "bank-a" } });
  checked(traffic);
  assert.deepEqual(viewUnits(traffic), ["bank-a", "bank-b"]);
});

test("every participant and the SV's mediator are listed, the SV's with unlimited traffic", async () => {
  const members = await client().call(trafficRoutes.members);
  assert.equal(members.unknown, null);
  const participants = members.members.filter((member) => member.kind === "participant");
  for (const unit of VALIDATORS)
    assert.ok(
      participants.some((member) => member.unit === unit && !member.unlimited),
      `${unit}'s participant is listed`,
    );
  const sv = members.members.filter((member) => member.unit !== null && !(VALIDATORS as readonly string[]).includes(member.unit));
  assert.ok(
    sv.some((member) => member.kind === "participant" && member.unlimited),
    "the SV's participant has unlimited traffic",
  );
  assert.ok(
    sv.some((member) => member.kind === "mediator" && member.unlimited),
    "the SV's mediator has unlimited traffic",
  );
});

test("after a burst, what bank-a spent beyond its transactions is never negative, and the burst is counted", async () => {
  const before = await client().call(trafficRoutes.members);
  burstFrom = before.members[0]?.traffic.at ?? new Date().toISOString();
  const times: string[] = [];
  for (let i = 0; i < BURST; i += 1) times.push((await token(party.alice, party.bob, `burst-${i}`)).update.header.recordTime);
  const last = times.reduce((latest, time) => (microsOf(time) > microsOf(latest) ? time : latest));
  // Intervals are worked out one sample late: wait until one ends after the burst's last transaction.
  const of = (answer: MembersTraffic): MemberInterval[] => answer.intervals.find((entry) => entry.member === `PAR::${bankA}`)?.intervals ?? [];
  const answer = await waitUntil(
    "an interval of bank-a's that ends after the burst",
    async () => {
      const read = await client().call(trafficRoutes.members);
      return of(read).some((interval) => microsOf(interval.to) >= microsOf(last)) ? read : undefined;
    },
    { timeoutMs: 5 * MINUTE, intervalMs: 5000 },
  );
  const intervals = of(answer).filter((interval) => microsOf(interval.to) > microsOf(burstFrom));
  for (const interval of intervals)
    console.log(
      `${interval.from} to ${interval.to}: spent ${interval.spent ?? "unknown"}, ${interval.transactions} transactions of ${interval.transactionBytes} bytes, rest ${interval.unattributed ?? "unknown"}${interval.incomplete === null ? "" : `, ${interval.incomplete}`}`,
    );
  for (const interval of intervals)
    if (interval.unattributed !== null) assert.ok(interval.unattributed >= 0, `spent less than its transactions cost: ${JSON.stringify(interval)}`);
  const counted = intervals.filter((interval) => interval.incomplete === null).reduce((total, interval) => total + interval.transactions, 0);
  const complete = intervals.every((interval) => interval.incomplete === null);
  if (complete) assert.ok(counted >= BURST, `the burst's ${BURST} transactions are counted for bank-a: ${counted}`);
  assert.ok(
    intervals.some((interval) => interval.unattributed !== null),
    "after the burst, bank-a's free allowance is low enough for its spending to be known in some interval",
  );
});

test("the stack pins where the formula comes from", async () => {
  const manifest = StackManifestSchema.parse(JSON.parse(await readFile(join(suite.ctx.root, "stacks", `${suite.ctx.stack}.json`), "utf8")));
  assert.ok(manifest.trafficFormula !== undefined, `${suite.ctx.stack} does not say where its traffic formula comes from`);
  assert.ok(Object.keys(manifest.trafficFormula.files).length > 0);
});
