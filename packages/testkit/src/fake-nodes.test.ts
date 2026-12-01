import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError, partyHint, type LedgerApi } from "@sandtable/model";
import { FakeClock } from "./clock.ts";
import { ADMIN_USER, FakeNodeAccess } from "./fake-nodes.ts";

const admin = { userId: ADMIN_USER };
const reader = { userId: "st-reader" };

function world(): FakeNodeAccess {
  return new FakeNodeAccess({ clock: new FakeClock(undefined, { stepMs: 1000 }) });
}

async function rejectsWith(promise: Promise<unknown>, reason: NodeError["reason"], code?: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof NodeError, `expected a NodeError, got ${String(error)}`);
    assert.equal(error.reason, reason);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

// Spike E6 (docs/spike-findings.md, F19): a tap between bank-a and the DSO party, and a transfer
// offer from bank-a to bank-b, read from bank-a, bank-b, an idle issuer, and the SV.
test("the fake reproduces what E6 observed on a real network", async () => {
  const nodes = world();
  for (const unit of ["bank-a", "bank-b", "issuer"]) nodes.addValidator(unit);
  for (const unit of ["global", "bank-a", "bank-b", "issuer"]) nodes.createUser(unit, "st-reader", [{ kind: "readAsAnyParty" }]);
  const partyA = nodes.operatorPartyOf("bank-a")!;
  const partyB = nodes.operatorPartyOf("bank-b")!;
  nodes.lag("issuer");
  const tap = nodes.submitAs("bank-a", {
    actAs: [partyA],
    commands: [{ kind: "create", templateId: "splice:Amulet", arguments: { dso: nodes.dsoParty, owner: partyA } }],
  });
  const offer = nodes.submitAs("bank-a", {
    actAs: [partyA],
    commands: [{ kind: "create", templateId: "splice:TransferOffer", arguments: { sender: partyA, receiver: partyB } }],
  });

  const seen = async (unit: string, updateId: string): Promise<string> => {
    const found = await nodes.ledger(unit, reader).updateById(updateId, { kind: "any-party" });
    return found ? `found ${found.header.offset}` : "UPDATE_NOT_FOUND";
  };
  const units = ["bank-a", "bank-b", "issuer", "global"];
  const tapRow = await Promise.all(units.map((unit) => seen(unit, tap.header.updateId)));
  const offerRow = await Promise.all(units.map((unit) => seen(unit, offer.header.updateId)));
  assert.match(tapRow[0]!, /^found/);
  assert.deepEqual(tapRow.slice(1, 3), ["UPDATE_NOT_FOUND", "UPDATE_NOT_FOUND"]);
  assert.match(tapRow[3]!, /^found/);
  assert.match(offerRow[0]!, /^found/);
  assert.match(offerRow[1]!, /^found/);
  assert.deepEqual(offerRow.slice(2), ["UPDATE_NOT_FOUND", "UPDATE_NOT_FOUND"]);

  // Same update id and record time, different offsets.
  const onA = await nodes.ledger("bank-a", reader).updateById(offer.header.updateId, { kind: "any-party" });
  const onB = await nodes.ledger("bank-b", reader).updateById(offer.header.updateId, { kind: "any-party" });
  assert.equal(onA?.header.recordTime, onB?.header.recordTime);
  assert.notEqual(onA?.header.offset, onB?.header.offset);
  assert.deepEqual(onB?.header.witnesses, [partyB]);

  // Record-time conversion.
  const convert = (unit: string, time: string): ReturnType<LedgerApi["recordTimeToOffset"]> =>
    nodes.ledger(unit, reader).recordTimeToOffset(nodes.synchronizerId, time);
  assert.deepEqual(await convert("bank-a", offer.header.recordTime), { kind: "offset", offset: onA!.header.offset });
  assert.deepEqual(await convert("issuer", offer.header.recordTime), { kind: "not-observed-yet" });
  const tapOnSv = await nodes.ledger("global", reader).updateById(tap.header.updateId, { kind: "any-party" });
  assert.deepEqual(await convert("global", offer.header.recordTime), { kind: "offset", offset: tapOnSv!.header.offset });
  assert.deepEqual(await convert("bank-a", "2000-01-01T00:00:00Z"), { kind: "offset", offset: 1 });
  assert.deepEqual(await convert("bank-a", "2100-01-01T00:00:00Z"), { kind: "not-observed-yet" });
  nodes.catchUp("issuer");
  assert.equal((await convert("issuer", offer.header.recordTime)).kind, "offset");

  // The paid cost reaches a participant-wide read and a read for the submitting party on bank-a only.
  assert.ok(onA?.header.paidTrafficCost);
  const forParty = await nodes
    .ledger("bank-a", admin)
    .updateById(offer.header.updateId, { kind: "parties", parties: [partyA] })
    .catch(() => null);
  assert.equal(forParty, null, "the admin user has no read rights");
  nodes.createUser("bank-a", "wallet", [{ kind: "readAs", party: partyA }]);
  const forA = await nodes.ledger("bank-a", { userId: "wallet" }).updateById(offer.header.updateId, { kind: "parties", parties: [partyA] });
  assert.equal(forA?.header.paidTrafficCost, onA?.header.paidTrafficCost);
  assert.equal(onB?.header.paidTrafficCost, null);

  // Vetting of every participant is readable from one, departed included.
  nodes.removeParticipant("issuer");
  const vetting = await nodes.ledger("bank-a", admin).vetting();
  assert.equal(vetting.length, 4);
  assert.deepEqual(vetting.map((entry) => entry.unit).sort(), [null, "bank-a", "bank-b", "global"].sort());
});

test("onboarding: one license and one operator party per participant, even when resumed", async () => {
  const nodes = world();
  const secret = await nodes.svApp().issueOnboardingSecret();
  nodes.addParticipant("bank-a");
  assert.equal(await nodes.validatorApp("bank-a").ready(), false);
  await rejectsWith(nodes.validatorApp("bank-a").operatorParty(), "unreachable");
  assert.deepEqual(nodes.startValidator("bank-a", secret), { onboarded: true, reason: null });
  assert.deepEqual(nodes.startValidator("bank-a", secret), { onboarded: true, reason: null });
  assert.equal(await nodes.validatorApp("bank-a").ready(), true);
  const party = await nodes.validatorApp("bank-a").operatorParty();
  assert.ok(party.startsWith(`${partyHint("bank-a")}::`));
  assert.equal((await nodes.scan().validatorLicenses()).length, 1);

  // A secret the SV never issued, or one another participant used, leaves the app not ready.
  assert.equal(nodes.startValidator("bank-b", "made-up").onboarded, false);
  assert.equal(nodes.startValidator("bank-b", secret).onboarded, false);
  assert.equal(await nodes.validatorApp("bank-b").ready(), false);
});

test("the sv unit has its own validator app and cannot be onboarded", async () => {
  const nodes = world();
  assert.equal(await nodes.validatorApp("global").ready(), true);
  assert.ok((await nodes.validatorApp("global").operatorParty()).startsWith("sv::"));
  assert.throws(() => nodes.startValidator("global", nodes.issueSecret()), /sv unit/);
});

test("a removed validator keeps its license, and the same id comes back with a new identity", async () => {
  const nodes = world();
  const first = nodes.addValidator("c1");
  nodes.removeParticipant("c1");
  await rejectsWith(nodes.ledger("c1", admin).participantId(), "unreachable");
  const second = nodes.addValidator("c1");
  assert.notEqual(first.participantId, second.participantId);
  assert.ok(second.participantId.startsWith("c1::"));
  const licenses = await nodes.scan().validatorLicenses();
  assert.deepEqual(
    licenses.map((license) => license.validatorParty),
    [second.operatorParty, first.operatorParty],
  );
  // The old operator party is still known on the synchronizer, as not local.
  const parties = await nodes.ledger("global", admin).parties();
  assert.deepEqual(
    parties.filter((party) => party.party.startsWith("st-c1-1::")).map((party) => party.local),
    [false, false],
  );
});

test("users: creating an existing user reports created false, and rights are granted and revoked", async () => {
  const nodes = world();
  nodes.addValidator("bank-a");
  const ledger = nodes.ledger("bank-a", admin);
  assert.deepEqual(await ledger.createUser({ id: "alice-app", rights: [{ kind: "readAsAnyParty" }] }), { created: true });
  assert.deepEqual(await ledger.createUser({ id: "alice-app", rights: [] }), { created: false });
  await ledger.grantRights("alice-app", [{ kind: "participantAdmin" }, { kind: "readAsAnyParty" }]);
  assert.deepEqual(await ledger.rights("alice-app"), [{ kind: "readAsAnyParty" }, { kind: "participantAdmin" }]);
  await ledger.revokeRights("alice-app", [{ kind: "readAsAnyParty" }]);
  assert.deepEqual(await nodes.ledger("bank-a", { userId: "alice-app" }).rights("alice-app"), [{ kind: "participantAdmin" }]);
  await rejectsWith(ledger.rights("nobody"), "not-found", "USER_NOT_FOUND");
  assert.deepEqual(
    (await ledger.users()).map((user) => user.id),
    [ADMIN_USER, "alice-app"],
  );
});

test("rights are enforced for every call", async () => {
  const nodes = world();
  nodes.addValidator("bank-a");
  const alice = nodes.allocate("bank-a", "alice");
  nodes.createUser("bank-a", "alice-app", [{ kind: "actAs", party: alice }]);
  nodes.createUser("bank-a", "nobody", []);
  await rejectsWith(nodes.ledger("bank-a", { userId: "ghost" }).participantId(), "unauthorized", "UNAUTHENTICATED");
  await rejectsWith(nodes.ledger("bank-a", { userId: "nobody" }).parties(), "unauthorized", "PERMISSION_DENIED");
  await rejectsWith(
    nodes.ledger("bank-a", { userId: "alice-app" }).updatesPage({ afterOffset: 0, maxPageSize: 10, filter: { kind: "any-party" } }),
    "unauthorized",
  );
  const asAlice = nodes.ledger("bank-a", { userId: "alice-app" });
  const page = await asAlice.updatesPage({ afterOffset: 0, maxPageSize: 10, filter: { kind: "parties", parties: [alice] } });
  assert.equal(page.updates[0]?.header.kind, "topology");
  const command = { kind: "create" as const, templateId: "pkg:Main:Asset", arguments: { owner: alice } };
  await rejectsWith(
    nodes.ledger("bank-a", { userId: "nobody" }).submit({ actAs: [alice], readAs: [], commandId: "c1", commands: [command], synchronizerId: null }),
    "unauthorized",
  );
  const created = await asAlice.submit({ actAs: [alice], readAs: [], commandId: "c1", commands: [command], synchronizerId: null });
  assert.equal(created.events[0]?.kind, "created");
  const permissive = new FakeNodeAccess({ enforceRights: false });
  permissive.addValidator("bank-a");
  assert.ok(await permissive.ledger("bank-a", { userId: "anyone" }).parties());
});

test("submissions: stakeholders see transactions, exercises archive, command ids are deduplicated", async () => {
  const nodes = world();
  nodes.addValidator("bank-a");
  nodes.addValidator("bank-b");
  nodes.addValidator("issuer");
  const alice = nodes.allocate("bank-a", "alice");
  const bob = nodes.allocate("bank-b", "bob");
  nodes.createUser("bank-a", "alice-app", [{ kind: "actAs", party: alice }]);
  nodes.createUser("bank-b", "bob-app", [{ kind: "actAs", party: bob }]);
  const asAlice = nodes.ledger("bank-a", { userId: "alice-app" });
  const submission = {
    actAs: [alice],
    readAs: [],
    commandId: "offer-1",
    synchronizerId: null,
    commands: [{ kind: "create" as const, templateId: "pkg:Main:Offer", arguments: { from: alice, to: bob } }],
  };
  const created = await asAlice.submit(submission);
  const again = await asAlice.submit(submission);
  assert.equal(again.header.updateId, created.header.updateId);
  assert.equal(created.header.commandId, "offer-1");
  const event = created.events[0];
  assert.ok(event?.kind === "created");
  assert.deepEqual(event.signatories, [alice]);
  assert.deepEqual(event.observers, [bob]);

  const asBob = nodes.ledger("bank-b", { userId: "bob-app" });
  const onB = await asBob.updateById(created.header.updateId, { kind: "parties", parties: [bob] });
  assert.equal(onB?.header.commandId, null, "the command id is the submitter's");
  const accepted = await asBob.submit({
    actAs: [bob],
    readAs: [],
    commandId: "accept-1",
    synchronizerId: null,
    commands: [{ kind: "exercise", templateId: "pkg:Main:Offer", contractId: event.contractId, choice: "Accept", argument: {} }],
  });
  assert.equal(accepted.events[0]?.kind, "exercised");
  const end = nodes.ledgerEndOf("bank-a");
  const acs = await asAlice.activeContracts({ atOffset: end, filter: { kind: "parties", parties: [alice] }, pageSize: 10, pageToken: null });
  assert.deepEqual(acs.contracts, []);
  const before = await asAlice.activeContracts({
    atOffset: created.header.offset,
    filter: { kind: "parties", parties: [alice] },
    pageSize: 10,
    pageToken: null,
  });
  assert.deepEqual(
    before.contracts.map((contract) => contract.contractId),
    [event.contractId],
  );
  await rejectsWith(
    asBob.submit({
      ...submission,
      actAs: [bob],
      commandId: "again",
      commands: [{ kind: "exercise", templateId: "pkg:Main:Offer", contractId: event.contractId, choice: "Accept", argument: {} }],
    }),
    "rejected",
    "CONTRACT_NOT_FOUND",
  );
  await rejectsWith(asAlice.submit({ ...submission, actAs: [bob], commandId: "other" }), "unauthorized");
  assert.equal(nodes.ledgerEndOf("issuer"), 1, "issuer saw only its own operator party's allocation");
});

test("pages: offsets increase, highestOffset lets a reader continue, pruned offsets are refused", async () => {
  const nodes = world();
  nodes.addValidator("bank-a");
  nodes.createUser("bank-a", "st-reader", [{ kind: "readAsAnyParty" }]);
  const alice = nodes.allocate("bank-a", "alice");
  for (let index = 0; index < 4; index++)
    nodes.submitAs("bank-a", { actAs: [alice], commands: [{ kind: "create", templateId: "pkg:Main:Asset", arguments: { owner: alice, index } }] });
  const ledger = nodes.ledger("bank-a", reader);
  const first = await ledger.updatesPage({ afterOffset: 0, maxPageSize: 3, filter: { kind: "any-party" } });
  assert.deepEqual(
    first.updates.map((update) => update.header.offset),
    [1, 2, 3],
  );
  assert.equal(first.highestOffset, 3);
  const second = await ledger.updatesPage({ afterOffset: 3, maxPageSize: 3, filter: { kind: "any-party" } });
  assert.deepEqual(
    second.updates.map((update) => update.header.offset),
    [4, 5, 6],
  );
  const last = await ledger.updatesPage({ afterOffset: 6, maxPageSize: 3, filter: { kind: "any-party" } });
  assert.deepEqual(last, { updates: [], highestOffset: 6 });
  const end = await ledger.ledgerEnd([nodes.synchronizerId]);
  assert.equal(end.offset, 6);
  assert.ok(end.recordTimes[nodes.synchronizerId]);
  assert.deepEqual((await ledger.ledgerEnd([])).recordTimes, {});

  nodes.prune("bank-a", 2);
  assert.equal(await nodes.ledger("bank-a", reader).latestPrunedOffset(), 2);
  await assert.rejects(ledger.updatesPage({ afterOffset: 2, maxPageSize: 3, filter: { kind: "parties", parties: [] } }), TypeError);
  await rejectsWith(ledger.updatesPage({ afterOffset: 0, maxPageSize: 3, filter: { kind: "any-party" } }), "rejected", "PARTICIPANT_PRUNED_DATA_ACCESSED");
  await rejectsWith(ledger.updateByOffset(2, { kind: "any-party" }), "rejected", "PARTICIPANT_PRUNED_DATA_ACCESSED");
  assert.equal((await ledger.updateByOffset(3, { kind: "any-party" }))?.header.offset, 3);
  assert.equal(await ledger.updateByOffset(99, { kind: "any-party" }), null);
});

test("parties: allocation needs a synchronizer when there are several, and is recorded as a topology update", async () => {
  const nodes = world();
  nodes.addValidator("bank-a");
  nodes.createUser("bank-a", "alice-app");
  const ledger = nodes.ledger("bank-a", admin);
  const alice = await ledger.allocateParty({ hint: "alice", grantActAsTo: "alice-app" });
  assert.deepEqual(await ledger.rights("alice-app"), [{ kind: "actAs", party: alice }]);
  await rejectsWith(ledger.allocateParty({ hint: "alice" }), "conflict");
  const other = nodes.addSynchronizer("private-1");
  nodes.connect("bank-a", "private-1");
  await rejectsWith(ledger.allocateParty({ hint: "bob" }), "rejected", "PARTY_ALLOCATION_CANNOT_DETERMINE_SYNCHRONIZER");
  const bob = await ledger.allocateParty({ hint: "bob", synchronizerId: other });
  const synchronizers = await ledger.connectedSynchronizers();
  assert.deepEqual(
    synchronizers.map((sync) => sync.alias),
    ["global", "private-1"],
  );
  nodes.createUser("bank-a", "st-reader", [{ kind: "readAsAnyParty" }]);
  const page = await nodes.ledger("bank-a", reader).updatesPage({ afterOffset: 0, maxPageSize: 10, filter: { kind: "any-party" } });
  const topology = page.updates.filter((update) => update.header.kind === "topology");
  assert.deepEqual(
    topology.map((update) => update.header.witnesses[0]),
    [nodes.operatorPartyOf("bank-a"), alice, bob],
  );
  assert.equal(topology[2]?.header.synchronizerId, other);
});

test("DARs: uploading vets on the connected synchronizers, and vetting is readable from any participant", async () => {
  const nodes = world();
  nodes.addValidator("bank-a");
  nodes.addValidator("bank-b");
  const dar = new TextEncoder().encode("a dar");
  nodes.registerDar(dar, [{ packageId: "pkg-main", name: "app", version: "1.0.0" }]);
  await nodes.ledger("bank-a", admin).uploadDar(dar, { vetAllPackages: true });
  assert.deepEqual(await nodes.ledger("bank-a", admin).packages(), [{ packageId: "pkg-main", name: "app", version: "1.0.0" }]);
  const vetting = await nodes.ledger("bank-b", admin).vetting();
  const bankA = vetting.find((entry) => entry.unit === "bank-a");
  assert.deepEqual(bankA?.packages, [{ packageId: "pkg-main", name: "app", version: "1.0.0" }]);
  assert.deepEqual(vetting.find((entry) => entry.unit === "bank-b")?.packages, []);
  await nodes.ledger("bank-b", admin).uploadDar(new TextEncoder().encode("other"), { vetAllPackages: false });
  assert.equal((await nodes.ledger("bank-b", admin).packages())[0]?.name, null);
});

test("status and scripted faults", async () => {
  const nodes = world();
  nodes.addValidator("bank-a");
  nodes.setParticipantStatus("bank-a", "starting");
  assert.equal(await nodes.ledger("bank-a", admin).ready(), false);
  await rejectsWith(nodes.ledger("bank-a", admin).participantId(), "unreachable");
  nodes.setAllStatus("down");
  await rejectsWith(nodes.ledger("bank-a", admin).ready(), "unreachable");
  await rejectsWith(nodes.svApp().issueOnboardingSecret(), "unreachable");
  await rejectsWith(nodes.scan().validatorLicenses(), "unreachable");
  await rejectsWith(nodes.validatorApp("bank-a").ready(), "unreachable");
  nodes.setAllStatus("up");
  assert.equal(await nodes.validatorApp("bank-a").ready(), true);
  await rejectsWith(nodes.ledger("nowhere", admin).ready(), "unreachable");

  nodes.failNext({ api: "ledger", unit: "bank-a", method: "parties", reason: "protocol", code: "X", times: 2 });
  await rejectsWith(nodes.ledger("bank-a", admin).parties(), "protocol", "X");
  await rejectsWith(nodes.ledger("bank-a", admin).parties(), "protocol", "X");
  assert.ok(await nodes.ledger("bank-a", admin).parties());
  nodes.failNext({ api: "sv-app", reason: "unreachable" });
  await rejectsWith(nodes.svApp().ready(), "unreachable");
  assert.ok(nodes.callLog().includes("ledger bank-a parties"));
  assert.equal(nodes.calls.find((call) => call.method === "parties")?.actor, ADMIN_USER);
});

test("deleteUser removes a user and its rights; it needs an admin, and an unknown user is not-found", async () => {
  const nodes = world();
  nodes.addValidator("bank-a");
  nodes.createUser("bank-a", "alice-app", [{ kind: "readAsAnyParty" }]);
  nodes.createUser("bank-a", "plain", []);
  const ledger = nodes.ledger("bank-a", admin);
  await rejectsWith(nodes.ledger("bank-a", { userId: "plain" }).deleteUser("alice-app"), "unauthorized");
  await ledger.deleteUser("alice-app");
  assert.ok(!(await ledger.users()).some((user) => user.id === "alice-app"));
  await rejectsWith(ledger.rights("alice-app"), "not-found", "USER_NOT_FOUND");
  await rejectsWith(ledger.deleteUser("alice-app"), "not-found", "USER_NOT_FOUND");
  // Its token is no longer accepted.
  await rejectsWith(nodes.ledger("bank-a", { userId: "alice-app" }).participantId(), "unauthorized");
});

test("a hung call waits for its signal or its timeout, and a released one answers late", async () => {
  const nodes = world();
  nodes.addValidator("bank-a");
  const ledger = nodes.ledger("bank-a", admin);

  nodes.hangNext({ unit: "bank-a", method: "participantId" });
  const controller = new AbortController();
  const cancelled = ledger.participantId({ signal: controller.signal });
  await Promise.resolve();
  assert.equal(nodes.hungCalls, 1);
  const reason = new Error("gave up");
  controller.abort(reason);
  await assert.rejects(cancelled, (error: unknown) => error === reason);
  assert.equal(nodes.hungCalls, 0);

  nodes.hangNext({ method: "parties" });
  await rejectsWith(ledger.parties({ timeoutMs: 10 }), "unreachable", "TIMEOUT");

  nodes.hangNext({ times: 2 });
  const late = ledger.participantId();
  const other = ledger.users();
  await Promise.resolve();
  assert.equal(nodes.hungCalls, 2);
  nodes.releaseHung();
  assert.equal(await late, nodes.participantIdOf("bank-a"));
  assert.ok((await other).some((user) => user.id === ADMIN_USER));
  // Only the calls asked for hang, and an aborted signal sends nothing.
  assert.equal(await ledger.participantId(), nodes.participantIdOf("bank-a"));
  const before = nodes.calls.length;
  await assert.rejects(ledger.participantId({ signal: AbortSignal.abort(reason) }), (error: unknown) => error === reason);
  assert.equal(nodes.calls.length, before);
});
