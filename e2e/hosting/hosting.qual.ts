// Qualification suite: hosting (PLAN.md sections 16 and 18, milestone B, B1's exit). Runs against a
// real network of its own, through the daemon's control API only:
//
//   1. three validators come up, and the seed hosts treasury-<run> on bank-a with submission, bank-b with
//      confirmation, and bank-c with observation, threshold 1
//   2. a transaction of treasury's, submitted on bank-a, reaches all three, and not the SV
//   3. auditor, a user on bank-b with readAs treasury, reads as treasury there
//   4. a submission as treasury from bank-b, its confirmation host, is refused by the node, by a
//      user whose rights allow it, so the refusal is the node's hosting rule
//   5. every host to confirmation and the threshold to 2: a plan of seed steps only, with no
//      restart, and treasury can no longer submit, from any host
//   6. back to bank-a alone: the seed puts the mapping back
//   7. bank-b as a host again: refused, because treasury now has contracts bank-b would not have
//
// Run with `npm run qualify -- hosting`. Needs Docker with about 6 GB free and apps/daemon. The DAR is
// the hello sample's, committed in samples/hello/daml. Assumptions about the nodes that nothing has
// checked yet are marked "Assumes"; experiment E21 asks the same questions with the Admin API alone.
//
// Submissions go through the deploy route as ledger-api-user, which the seed grants act-as for the
// parties it allocates. The first run (2026-12-02) had no such grant, and every submission got 403
// with code NA, so the refusals below must not be that one. The codes they expect are the ones
// experiments E21 and E22 got (spike findings F30, F31): a participant grants act-as for a party it
// hosts with Confirmation, and refuses the submission at once.
//
// Assumes:
//   - a participant that hosts a party with confirmation or observation lists it as local, so the
//     party has no alias there but the deploy route accepts its id for actAs

import assert from "node:assert/strict";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { coreRoutes, type Env, type NetworkSnapshot, type Plan, type SeedParty, type SeedUser, type VisibilityCell } from "@sandtable/model";
import { deployRoutes, type SubmitResponse } from "@sandtable/feature-deploy/shared";
import { ledgerRoutes } from "@sandtable/feature-ledger/shared";
import { permissionsRoutes } from "@sandtable/feature-permissions/shared";
import { topologyRoutes } from "@sandtable/feature-topology/shared";
import { buildNetworkFile, type SpecOptions } from "@sandtable/testkit";
import { bringUp, bringUpPlans, waitForNetwork, waitUntil } from "../harness/control.ts";
import { MINUTE, PLAN_TIMEOUT, openSuite, type Suite } from "../harness/suite.ts";

const NETWORK = "qual-hosting";
const PORT_BASE = 38000;
const VALIDATORS = ["bank-a", "bank-b", "bank-c"] as const;
const TOKEN = "#sandtable-hello:Hello:Token";
const SETTLE_MS = 3 * MINUTE;

let suite: Suite;
const run = Date.now().toString(36);
// A party of its own per run: the last run's has contracts, so hosting it elsewhere is refused, and a
// run on the same network would start with that refusal.
const TREASURY = `treasury-${run}`;
const party: Record<"treasury" | "alice", string> = { treasury: "", alice: "" };
const participantOf: Record<string, string> = {};
let firstUpdate = "";

// The spec, with treasury hosted as each step asks. The auditor reads as treasury on bank-b while
// bank-b hosts it.
function specWith(treasury: Omit<SeedParty, "alias" | "on">, auditor = true): SpecOptions {
  const users: SeedUser[] = auditor ? [{ id: "auditor", on: "bank-b", rights: [{ readAs: TREASURY }], primaryParty: TREASURY }] : [];
  return {
    name: NETWORK,
    portBase: PORT_BASE,
    validators: [...VALIDATORS],
    parties: [
      { alias: TREASURY, on: "bank-a", ...treasury },
      { alias: "alice", on: "bank-a" },
    ],
    users,
    dars: [{ path: "./hello.dar", on: [...VALIDATORS] }],
  };
}

const SPREAD = { alsoOn: { "bank-b": "confirmation", "bank-c": "observation" } } as const;

async function rewrite(spec: SpecOptions): Promise<void> {
  await writeFile(join(suite.ctx.workdir, "sandtable.json"), `${JSON.stringify(buildNetworkFile({ ...spec, stack: suite.ctx.stack }), null, 2)}\n`);
}

before(async () => {
  suite = await openSuite("hosting", specWith(SPREAD));
  await copyFile(join(suite.ctx.root, "samples", "hello", "daml", "sandtable-hello-0.1.0.dar"), join(suite.ctx.workdir, "hello.dar"));
});

after(async () => {
  await suite?.close();
});

const client = () => suite.daemon.client;
const allRunning = (snapshot: NetworkSnapshot): boolean =>
  snapshot.units.filter((unit) => unit.inSpec && unit.intent === "running").every((unit) => unit.status === "running" && unit.activity === null) &&
  snapshot.hosts.every((host) => host.status === "running");
const failedSteps = (plan: Plan): string =>
  JSON.stringify(plan.steps.filter((step) => step.state !== "done").map((step) => [step.id, step.state, step.detail]));

// Treasury's mapping in effect, as the hosts' units and permissions, and its threshold. Null while
// no reader reports one.
async function hosting(): Promise<{ threshold: number; hosts: string[] } | null> {
  const topology = await client().call(topologyRoutes.adminRefresh);
  const entry = topology.timeline.entries.find(
    (candidate) => candidate.mapping === "party-to-participant" && candidate.key === party.treasury && candidate.validUntil === null,
  );
  if (entry === undefined || entry.content.kind !== "party-to-participant") return null;
  const unitOf = (participant: string): string => Object.entries(participantOf).find(([, id]) => id === participant)?.[0] ?? participant;
  return {
    threshold: entry.content.threshold,
    hosts: entry.content.participants.map((host) => `${unitOf(host.participant)} ${host.permission}`).sort(),
  };
}

// Waits until treasury is hosted as expected, and fails with the last mapping read when it is not.
async function hostingBecomes(expected: { threshold: number; hosts: string[] }): Promise<void> {
  let last: Awaited<ReturnType<typeof hosting>> = null;
  await waitUntil(
    "treasury's hosting",
    async () => {
      last = await hosting();
      return JSON.stringify(last) === JSON.stringify(expected) ? last : undefined;
    },
    { timeoutMs: SETTLE_MS, intervalMs: 3000 },
  ).catch(() => undefined);
  assert.deepEqual(last, expected);
}

async function submitAs(on: string, name: string): Promise<SubmitResponse> {
  return client().call(deployRoutes.submit, {
    body: {
      on,
      actAs: [party.treasury],
      templateId: TOKEN,
      arguments: { issuer: party.treasury, owner: party.alice, description: `hosting ${name}` },
      commandId: `qh-${run}-${name}`,
    },
  });
}

const sees = (cell: VisibilityCell | undefined): boolean => cell?.kind === "sees";

// A refusal by the node's hosting rules, with the code the experiments got, not by the user's rights.
const NO_SUBMISSION_HOST = "NO_SYNCHRONIZER_ON_WHICH_ALL_SUBMITTERS_CAN_SUBMIT";

function refusedByNode(response: SubmitResponse, what: string, code: string): void {
  assert.equal(response.outcome, "rejected", JSON.stringify(response));
  if (response.outcome !== "rejected") return;
  console.log(`${what}: ${response.code ?? "no code"}, ${response.message.slice(0, 200)}`);
  assert.notEqual(response.reason, "unauthorized", `refused for the user's rights, not by the hosting: ${JSON.stringify(response)}`);
  assert.equal(response.code, code, JSON.stringify(response));
}

test("three validators come up, and the seed hosts treasury on all three with their permissions", async () => {
  // A network a previous run left stopped is started in a plan of its own, which applies the spec
  // too: the hosting step is in whichever plan ran it.
  const plans = await bringUpPlans(client(), PLAN_TIMEOUT);
  for (const plan of plans) assert.equal(plan.state, "done", failedSteps(plan));
  assert.ok(
    plans.some((plan) => plan.steps.some((step) => step.id === "bank-a:seed-hosting" && step.state === "done")),
    `bank-a's hosting step ran: ${plans.map((plan) => plan.steps.map((step) => step.id).join(", ")).join(" | ")}`,
  );
  const network = await waitForNetwork(client(), "every unit to run", allRunning, 5 * MINUTE);
  for (const unit of VALIDATORS) {
    const id = network.units.find((item) => item.id === unit)?.participantId;
    assert.ok(id, `${unit} has a participant id`);
    participantOf[unit] = id.replace(/^PAR::/, "");
  }
  const env: Env = await client().call(coreRoutes.env);
  party.treasury = env.units.find((unit) => unit.id === "bank-a")?.parties[TREASURY] ?? "";
  party.alice = env.units.find((unit) => unit.id === "bank-a")?.parties["alice"] ?? "";
  assert.ok(party.treasury !== "" && party.alice !== "", "treasury and alice are allocated on bank-a");
  await hostingBecomes({ threshold: 1, hosts: ["bank-a submission", "bank-b confirmation", "bank-c observation"] });
});

test("a transaction of treasury's reaches every host, and not the SV", async () => {
  const created = await submitAs("bank-a", "first");
  assert.equal(created.outcome, "committed", JSON.stringify(created));
  if (created.outcome !== "committed") return;
  firstUpdate = created.update.header.updateId;
  // Every host holds it, and the SV's participant has reached its record time, so its cell is
  // decided: the first run of this test asked while the SV was behind and got "unknown".
  const deadline = Date.now() + SETTLE_MS;
  let cells: Record<string, VisibilityCell> = {};
  const svDecided = (): boolean => Object.entries(cells).some(([unit, cell]) => !(VALIDATORS as readonly string[]).includes(unit) && cell.kind !== "unknown");
  for (;;) {
    const row = await client().call(ledgerRoutes.privacy, { params: { updateId: firstUpdate } });
    cells = Object.fromEntries(row.cells.map((cell) => [cell.unit, cell.cell]));
    if ((VALIDATORS.every((unit) => sees(cells[unit])) && svDecided()) || Date.now() > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  for (const unit of VALIDATORS) assert.ok(sees(cells[unit]), `${unit} holds treasury's transaction: ${JSON.stringify(cells)}`);
  const sv = Object.entries(cells).find(([unit]) => !(VALIDATORS as readonly string[]).includes(unit));
  assert.deepEqual(sv?.[1], { kind: "no-events" }, `the SV holds nothing of it: ${JSON.stringify(cells)}`);
});

test("the auditor on bank-b reads as treasury there", async () => {
  const answer = await client().call(permissionsRoutes.check, { body: { user: "auditor", on: "bank-b", ability: "readAs", party: TREASURY, prove: true } });
  assert.equal(answer.verdict, "allowed", answer.reason);
  assert.equal(answer.proof?.outcome, "allowed", JSON.stringify(answer.proof));
});

test("a submission as treasury from bank-b, its confirmation host, is refused by the node", async () => {
  // Rights are the participant's own: bank-b's ledger-api-user gets act-as treasury there, so only
  // the hosting can refuse.
  const granted = await client().call(permissionsRoutes.grant, { body: { user: "ledger-api-user", on: "bank-b", rights: [`actAs:${party.treasury}`] } });
  console.log(`bank-b grants ledger-api-user act-as treasury: ${JSON.stringify(granted).slice(0, 200)}`);
  refusedByNode(await submitAs("bank-b", "from-confirmation-host"), "bank-b's submission as treasury", NO_SUBMISSION_HOST);
});

test("every host to confirmation and threshold 2: seed steps only, no restart, and treasury cannot submit", async () => {
  await rewrite(specWith({ permission: "confirmation", alsoOn: { "bank-b": "confirmation", "bank-c": "confirmation" }, threshold: 2 }));
  const plan = await bringUp(client(), PLAN_TIMEOUT);
  assert.equal(plan.state, "done", failedSteps(plan));
  assert.equal(plan.restart, null, "a hosting change restarts nothing");
  assert.ok(
    plan.steps.every((step) => step.id.includes(":seed-")),
    `only seed steps: ${plan.steps.map((step) => step.id).join(", ")}`,
  );
  await hostingBecomes({ threshold: 2, hosts: ["bank-a confirmation", "bank-b confirmation", "bank-c confirmation"] });
  // Every host confirms only, so no host can submit; E22 got this code for the same hosting.
  refusedByNode(await submitAs("bank-a", "at-threshold-2"), "bank-a's submission as treasury at threshold 2", NO_SUBMISSION_HOST);
});

test("back to bank-a alone: the seed puts the mapping back", async () => {
  await rewrite(specWith({}, false));
  const plan = await bringUp(client(), PLAN_TIMEOUT);
  assert.equal(plan.state, "done", failedSteps(plan));
  await hostingBecomes({ threshold: 1, hosts: ["bank-a submission"] });
  const created = await submitAs("bank-a", "alone-again");
  assert.equal(created.outcome, "committed", JSON.stringify(created));
});

test("bank-b as a host again is refused: treasury has contracts it would not have", async () => {
  await rewrite(specWith({ alsoOn: { "bank-b": "confirmation" } }, false));
  const plan = await bringUp(client(), PLAN_TIMEOUT);
  assert.equal(plan.state, "failed", `the plan fails at the hosting step: ${failedSteps(plan)}`);
  const step = plan.steps.find((item) => item.id === "bank-a:seed-hosting");
  assert.equal(step?.state, "failed");
  assert.match(step?.detail ?? "", new RegExp(`${TREASURY} already has contracts, so bank-b cannot become a host`));
  await hostingBecomes({ threshold: 1, hosts: ["bank-a submission"] });
  // Leave the spec as the network is.
  await rewrite(specWith({}, false));
});
