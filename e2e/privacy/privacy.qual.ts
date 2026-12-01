// Qualification suite: privacy (PLAN.md sections 8.3 and 16, M3 exit). Runs against a real network
// of its own, through the daemon's control API only:
//
//   1. three validators come up, with alice on bank-a, bob on bank-b, carol on bank-c, and the DAR
//   2. a two-party workflow between bank-a and bank-b: both see each transaction, and the uninvolved
//      bank-c and the SV show "no events"
//   3. a transaction in which carol is only an informee of a fetch: bank-c shows "no events"
//   4. while bank-c is parked its cell is "unknown"; once it is back it shows "no events" again
//   5. a validator added afterwards shows "not linked then" for the earlier transactions
//
// Run with `npm run qualify -- privacy`. Needs Docker with about 6 GB free, apps/daemon, and the DAR
// of the Daml model in e2e/privacy/daml. Build it with dpm in that folder, next to a daml.yaml that
// names the stack's Daml SDK (`damlSdk` in stacks/<id>.json) as its sdk-version, the package name
// below, `source: .`, and the dependencies daml-prim and daml-stdlib. Then point the suite at it:
//
//   SANDTABLE_QUAL_PRIVACY_DAR=/abs/path/st-privacy-qual-1.0.0.dar npm run qualify -- privacy
//
// Without the DAR every test is skipped with that reason, so the suite does not pass. Assumptions
// about the daemon and the nodes that nothing has checked yet are marked "Assumes".

import assert from "node:assert/strict";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { coreRoutes, type Env, type LedgerEvent, type NetworkSnapshot, type VisibilityCell } from "@sandtable/model";
import { deployRoutes, type SubmitResponse } from "@sandtable/feature-deploy/shared";
import { ledgerRoutes, presentCell, type PrivacyRow } from "@sandtable/feature-ledger/shared";
import { applyChanges, bringUp, unitOf, waitForNetwork } from "../harness/control.ts";
import { qualificationContext } from "../harness/context.ts";
import { MINUTE, PLAN_TIMEOUT, openSuite, type Suite } from "../harness/suite.ts";

const NETWORK = "qual-privacy";
const PORT_BASE = 32000;
const DAR = process.env["SANDTABLE_QUAL_PRIVACY_DAR"];
// The package name in the DAR's daml.yaml, for template ids by package name.
const PACKAGE = process.env["SANDTABLE_QUAL_PRIVACY_PACKAGE"] ?? "st-privacy-qual";
const ASSET = `#${PACKAGE}:Privacy:Asset`;
const REFERENCE = `#${PACKAGE}:Privacy:Reference`;
// An idle participant reached a record time within a minute in the spike (E6).
const SETTLE_MS = 3 * MINUTE;
const skip = DAR === undefined ? "SANDTABLE_QUAL_PRIVACY_DAR is not set: build the DAR from e2e/privacy/daml" : false;

let suite: Suite;
// Unique per run, so command ids of an earlier run on the same network are not reused.
const run = Date.now().toString(36);
const party: Record<"alice" | "bob" | "carol", string> = { alice: "", bob: "", carol: "" };
// Update ids the tests share.
const tx: { create?: string; give?: string; rename?: string } = {};

before(async () => {
  if (DAR === undefined) return;
  // The spec names the DAR relative to itself, so it is copied into the suite's folder first.
  const workdir = qualificationContext("privacy").workdir;
  await mkdir(workdir, { recursive: true });
  await copyFile(DAR, join(workdir, "privacy.dar"));
  suite = await openSuite("privacy", {
    name: NETWORK,
    portBase: PORT_BASE,
    validators: ["bank-a", "bank-b", "bank-c"],
    parties: [
      { alias: "alice", on: "bank-a" },
      { alias: "bob", on: "bank-b" },
      { alias: "carol", on: "bank-c" },
    ],
    dars: [{ path: "./privacy.dar", on: ["bank-a", "bank-b", "bank-c"] }],
  });
});

after(async () => {
  await suite?.close();
});

const client = () => suite.daemon.client;
const allRunning = (snapshot: NetworkSnapshot): boolean =>
  snapshot.units.filter((unit) => unit.inSpec && unit.intent === "running").every((unit) => unit.status === "running" && unit.activity === null) &&
  snapshot.hosts.every((host) => host.status === "running");

async function submit(body: {
  on: string;
  actAs: string;
  templateId: string;
  arguments: unknown;
  choice?: string;
  contractId?: string;
  name: string;
}): Promise<Extract<SubmitResponse, { outcome: "committed" }>> {
  const { name, ...rest } = body;
  const response = await client().call(deployRoutes.submit, { body: { ...rest, commandId: `qp-${run}-${name}` } });
  assert.equal(response.outcome, "committed", JSON.stringify(response));
  if (response.outcome !== "committed") throw new Error("not committed");
  return response;
}

function createdOf(events: readonly LedgerEvent[], entity: string): string {
  const created = events.find((event) => event.kind === "created" && event.templateId.endsWith(`:Privacy:${entity}`));
  assert.ok(created, `the transaction created a ${entity}`);
  return created.contractId;
}

// Asks for the row until `done` holds or the time is up, and returns the last row either way, so a
// failing assertion shows what the nodes said.
async function askUntil(updateId: string, done: (cells: Record<string, VisibilityCell>) => boolean, timeoutMs = SETTLE_MS): Promise<PrivacyRow> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = await client().call(ledgerRoutes.privacy, { params: { updateId } });
    if (done(cellsOf(row)) || Date.now() > deadline) return row;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

function cellsOf(row: PrivacyRow): Record<string, VisibilityCell> {
  return Object.fromEntries(row.cells.map((cell) => [cell.unit, cell.cell]));
}

function describeRow(row: PrivacyRow): string {
  return row.cells.map((cell) => `${cell.unit}: ${presentCell(cell.cell).label} (${presentCell(cell.cell).text})`).join("; ");
}

function svUnit(row: PrivacyRow): string {
  const sv = row.cells.find((cell) => cell.kind === "sv");
  assert.ok(sv, "the SV's participant has a column");
  return sv.unit;
}

const notWaiting = (cell: VisibilityCell | undefined): boolean => cell !== undefined && cell.kind !== "unknown";

test("three validators come up with the parties and the DAR", { skip }, async () => {
  const plan = await bringUp(client(), PLAN_TIMEOUT);
  assert.equal(plan.state, "done", JSON.stringify(plan.steps.filter((step) => step.state !== "done")));
  await waitForNetwork(client(), "every unit to run", allRunning, 5 * MINUTE);
  const env: Env = await client().call(coreRoutes.env);
  for (const [alias, unit] of [
    ["alice", "bank-a"],
    ["bob", "bank-b"],
    ["carol", "bank-c"],
  ] as const) {
    const id = env.units.find((entry) => entry.id === unit)?.parties[alias];
    assert.ok(id, `${alias} is allocated on ${unit}`);
    party[alias] = id;
  }
});

test("a two-party workflow: both validators see it, the uninvolved ones show no events", { skip }, async () => {
  const created = await submit({
    on: "bank-a",
    actAs: "alice",
    templateId: ASSET,
    arguments: { issuer: party.alice, owner: party.bob, name: "first" },
    name: "create",
  });
  tx.create = created.update.header.updateId;
  const given = await submit({
    on: "bank-b",
    actAs: "bob",
    templateId: ASSET,
    choice: "Give",
    contractId: createdOf(created.update.events, "Asset"),
    arguments: { newOwner: party.alice },
    name: "give",
  });
  tx.give = given.update.header.updateId;

  for (const [updateId, recordTime] of [
    [tx.create, created.update.header.recordTime],
    [tx.give, given.update.header.recordTime],
  ] as const) {
    const row = await askUntil(updateId, (cells) => notWaiting(cells["bank-c"]) && Object.values(cells).every((cell) => cell.kind !== "unknown"));
    const cells = cellsOf(row);
    const detail = describeRow(row);
    assert.equal(row.transaction?.recordTime, recordTime, "the record time is the one the submitter saw");
    assert.equal(cells["bank-a"]?.kind, "sees", detail);
    assert.equal(cells["bank-b"]?.kind, "sees", detail);
    assert.ok(cells["bank-a"]?.kind === "sees" && cells["bank-a"].parties.includes(party.alice), detail);
    assert.ok(cells["bank-b"]?.kind === "sees" && cells["bank-b"].parties.includes(party.bob), detail);
    assert.deepEqual(cells["bank-c"], { kind: "no-events" }, detail);
    assert.deepEqual(cells[svUnit(row)], { kind: "no-events" }, detail);
    // The events listed for a seeing participant are the node's, for its own parties only.
    for (const cell of row.cells.filter((item) => item.cell.kind === "sees")) {
      assert.ok(cell.events.length > 0, `${cell.unit} lists events`);
      assert.ok(cell.offset !== null, `${cell.unit} gives its offset`);
      assert.ok(!cell.events.some((event) => event.witnesses.includes(party.carol)), `carol witnesses nothing on ${cell.unit}`);
    }
  }
});

test("a fetch-only informee's participant shows no events", { skip }, async () => {
  const reference = await submit({
    on: "bank-c",
    actAs: "carol",
    templateId: REFERENCE,
    arguments: { keeper: party.carol, reader: party.alice, text: "renamed" },
    name: "reference",
  });
  const asset = await submit({
    on: "bank-a",
    actAs: "alice",
    templateId: ASSET,
    arguments: { issuer: party.alice, owner: party.bob, name: "second" },
    name: "create-second",
  });
  // Alice renames the asset after carol's reference. Carol is an informee of the fetch only: bank-c
  // confirms that part, and pays for it, but holds no ledger event of the transaction.
  const renamed = await submit({
    on: "bank-a",
    actAs: "alice",
    templateId: ASSET,
    choice: "Rename",
    contractId: createdOf(asset.update.events, "Asset"),
    arguments: { reference: createdOf(reference.update.events, "Reference") },
    name: "rename",
  });
  tx.rename = renamed.update.header.updateId;

  const row = await askUntil(tx.rename, (cells) => notWaiting(cells["bank-c"]));
  const cells = cellsOf(row);
  const detail = describeRow(row);
  assert.equal(cells["bank-a"]?.kind, "sees", detail);
  assert.equal(cells["bank-b"]?.kind, "sees", detail);
  // Assumes: the participant of a fetch-only informee answers UPDATE_NOT_FOUND for a participant-wide
  // read, as PLAN.md section 8.3 expects. If it returned the transaction with no events, this cell
  // would be "sees" with 0 events, and the wording of the view would need to change.
  assert.deepEqual(cells["bank-c"], { kind: "no-events" }, detail);
  for (const cell of Object.values(cells)) assert.ok(cell.kind !== "sees" || !cell.parties.includes(party.carol), detail);
  assert.match(presentCell({ kind: "no-events" }).text, /does not mean nothing of the transaction reached this participant/);

  // The reference itself is carol's and alice's: bank-c sees that one.
  const referenceRow = await askUntil(reference.update.header.updateId, (c) => notWaiting(c["bank-b"]));
  assert.equal(cellsOf(referenceRow)["bank-c"]?.kind, "sees", describeRow(referenceRow));
  assert.deepEqual(cellsOf(referenceRow)["bank-b"], { kind: "no-events" }, describeRow(referenceRow));
});

test("a parked validator is unknown, and shows no events again once it is back", { skip }, async () => {
  const updateId = tx.create;
  assert.ok(updateId, "the two-party workflow ran");
  const parked = await applyChanges(client(), [{ op: "set-intent", id: "bank-c", intent: "stopped" }], PLAN_TIMEOUT);
  assert.equal(parked.state, "done");
  await waitForNetwork(client(), "bank-c to be parked and the others to run", (n) => unitOf(n, "bank-c").status === "stopped" && allRunning(n), 5 * MINUTE);

  const away = await askUntil(updateId, (cells) => cells["bank-a"]?.kind === "sees");
  const cells = cellsOf(away);
  assert.equal(cells["bank-c"]?.kind, "unknown", describeRow(away));
  assert.match(cells["bank-c"]?.kind === "unknown" ? cells["bank-c"].reason : "", /parked/);
  assert.equal(cells["bank-a"]?.kind, "sees", describeRow(away));

  const back = await applyChanges(client(), [{ op: "set-intent", id: "bank-c", intent: "running" }], PLAN_TIMEOUT);
  assert.equal(back.state, "done");
  await waitForNetwork(client(), "every unit to run again", allRunning, 5 * MINUTE);
  const again = await askUntil(updateId, (c) => c["bank-c"]?.kind === "no-events");
  assert.deepEqual(cellsOf(again)["bank-c"], { kind: "no-events" }, describeRow(again));
});

test("a validator added afterwards was not linked then", { skip }, async () => {
  const updateId = tx.create;
  assert.ok(updateId, "the two-party workflow ran");
  const added = await applyChanges(client(), [{ op: "add-validator", id: "bank-d" }], PLAN_TIMEOUT);
  assert.equal(added.state, "done");
  await waitForNetwork(client(), "bank-d to run", (n) => unitOf(n, "bank-d").status === "running" && allRunning(n), 5 * MINUTE);
  // Assumes: the new participant's first update on the synchronizer, such as the topology
  // transaction that hosts its operator party, is returned by a participant-wide read.
  const row = await askUntil(updateId, (cells) => notWaiting(cells["bank-d"]));
  assert.deepEqual(cellsOf(row)["bank-d"], { kind: "not-linked-then" }, describeRow(row));
  assert.equal(cellsOf(row)["bank-a"]?.kind, "sees", describeRow(row));
});
