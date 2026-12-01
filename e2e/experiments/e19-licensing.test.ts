import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHECKS,
  confirmSources,
  countVerdicts,
  currentSubmit,
  missingList,
  missingPackages,
  NEEDS,
  QUICKSTART,
  quickstartCreateUser,
  quickstartGrantRights,
  quickstartSubmit,
  REQUIRED_SPLICE_PACKAGES,
  verdictOf,
  verdictText,
  vettedByUnit,
  type Need,
} from "./e19-licensing.ts";

test("the table is complete: unique ids, sources for every need, and every kind the brief names", () => {
  const ids = NEEDS.map((need) => need.id);
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
  for (const need of NEEDS) {
    assert.ok(need.sources.length > 0, `${need.id} names where it was read`);
    for (const source of need.sources) assert.match(source.file, /^quickstart\//, `${need.id}: paths are inside the repository`);
    assert.ok(need.need.length > 20, `${need.id} says what is needed`);
    if (need.expected.status === "provided differently") assert.ok(need.expected.how.length > 20, `${need.id} says how`);
    if (need.expected.status === "missing") assert.ok(need.expected.what.length > 20, `${need.id} says what A5 must add`);
  }
  const kinds = new Set(NEEDS.map((need) => need.kind));
  for (const kind of ["service", "endpoint", "party", "user", "dar", "env", "auth", "step"]) assert.ok(kinds.has(kind as Need["kind"]), `a ${kind} need`);
  for (const id of [
    "backend-service",
    "frontend",
    "pqs",
    "keycloak",
    "grpc-ledger-api",
    "json-api",
    "validator-scan-proxy",
    "scan-registry",
    "provider-party",
    "user-party",
    "licensing-dar",
  ])
    assert.ok(ids.includes(id), `${id} is in the table`);
  assert.match(QUICKSTART.commit, /^[0-9a-f]{40}$/);
});

test("every check a need names is one the experiment runs", () => {
  const known = new Set<string>(Object.values(CHECKS));
  for (const need of NEEDS) if (need.check !== null) assert.ok(known.has(need.check), `${need.id}: ${need.check}`);
});

test("verdictOf keeps the expected verdict when the check passes, and makes it missing when it fails", () => {
  const need = NEEDS.find((entry) => entry.id === "scan-registry");
  assert.ok(need);
  assert.deepEqual(verdictOf(need, { [CHECKS.scanRegistry]: { ok: true, detail: "200" } }).verdict, need.expected);
  const failed = verdictOf(need, { [CHECKS.scanRegistry]: { ok: false, detail: "answered 404" } });
  assert.deepEqual(failed.verdict, { status: "missing", what: "answered 404 (live check scan-registry)" });
  assert.equal(failed.checked, "failed: answered 404");
  assert.equal(verdictOf(need, {}).checked, "not checked: the check did not run");
  assert.equal(verdictOf(need, { [CHECKS.scanRegistry]: { ok: null, detail: "no Docker" } }).checked, "not checked: no Docker");
});

test("a failed check can say how the need is still provided", () => {
  const need = NEEDS.find((entry) => entry.id === "app-install-request");
  assert.ok(need);
  const instead = { status: "provided differently" as const, how: "send userId instead of applicationId" };
  assert.deepEqual(verdictOf(need, { [CHECKS.submitShape]: { ok: false, detail: "400", instead } }).verdict, instead);
});

test("a need already missing stays missing whatever its check says", () => {
  const need = NEEDS.find((entry) => entry.id === "wallet-ui");
  assert.ok(need && need.expected.status === "missing");
  assert.equal(verdictOf(need, { [CHECKS.walletUi]: { ok: false, detail: "no web-ui" } }).verdict.status, "missing");
});

test("verdictText reads as the brief asks", () => {
  assert.equal(verdictText({ status: "provided" }), "provided");
  assert.equal(verdictText({ status: "provided", note: "same tokens" }), "provided (same tokens)");
  assert.equal(verdictText({ status: "provided differently", how: "from /api/env" }), "provided differently: from /api/env");
  assert.equal(verdictText({ status: "missing", what: "a wallet UI" }), "missing: a wallet UI");
});

test("countVerdicts and missingList summarize the table before any live check", () => {
  const rows = NEEDS.map((need) => verdictOf(need, {}));
  const counts = countVerdicts(rows);
  assert.equal(counts.provided + counts["provided differently"] + counts.missing, NEEDS.length);
  const missing = missingList(rows);
  assert.ok(missing.some((line) => line.startsWith("backend-service: ")));
  assert.ok(missing.some((line) => line.startsWith("wallet-ui: ")));
  assert.ok(!missing.some((line) => line.startsWith("keycloak: ")));
});

test("confirmSources counts lines a checkout confirms, and names mismatches and absent files", async () => {
  const files = new Map<string, string>();
  for (const need of NEEDS) for (const source of need.sources) files.set(source.file, `${files.get(source.file) ?? ""}\n${source.contains}`);
  const all = await confirmSources(async (file) => files.get(file) ?? null);
  assert.equal(all.mismatched.length, 0);
  assert.equal(all.absent.length, 0);
  assert.ok(all.confirmed >= NEEDS.length - 5);

  files.set("quickstart/.env", "SOMETHING_ELSE=1");
  files.delete("quickstart/Makefile");
  const some = await confirmSources(async (file) => files.get(file) ?? null);
  assert.deepEqual(some.absent, ["quickstart/Makefile"]);
  assert.deepEqual(some.mismatched, ['quickstart/.env does not contain "PQS_VERSION"']);
});

test("Quickstart's user and rights requests have the shape its utils.sh sends", () => {
  assert.deepEqual(quickstartCreateUser("u1", "u1", ""), {
    user: { id: "u1", isDeactivated: false, primaryParty: "", identityProviderId: "", metadata: { resourceVersion: "", annotations: { username: "u1" } } },
    rights: [],
  });
  assert.deepEqual(quickstartGrantRights("u1", "p::1", ["ReadAs", "ActAs"]), {
    userId: "u1",
    identityProviderId: "",
    rights: [{ kind: { CanReadAs: { value: { party: "p::1" } } } }, { kind: { CanActAs: { value: { party: "p::1" } } } }],
  });
});

test("the install request body has Quickstart's legacy fields, and the current one the pinned API's", () => {
  const legacy = quickstartSubmit({ templateId: "#pkg:M:T", createArguments: { a: 1 }, applicationId: "bank-b", commandId: "c1", party: "p::1" });
  assert.deepEqual(Object.keys(legacy).sort(), [
    "actAs",
    "applicationId",
    "commandId",
    "commands",
    "deduplicationPeriod",
    "disclosedContracts",
    "domainId",
    "packageIdSelectionPreference",
    "readAs",
    "submissionId",
    "workflowId",
  ]);
  assert.deepEqual(legacy.deduplicationPeriod, { Empty: {} });
  assert.equal(legacy.domainId, "");
  const current = currentSubmit({ templateId: "#pkg:M:T", createArguments: { a: 1 }, userId: "bank-b", commandId: "c2", party: "p::1" });
  assert.deepEqual(Object.keys(current).sort(), ["actAs", "commandId", "commands", "readAs", "userId"]);
  assert.deepEqual(current.commands, [{ CreateCommand: { templateId: "#pkg:M:T", createArguments: { a: 1 } } }]);
});

test("vettedByUnit groups names and versions by the unit a participant id starts with", () => {
  const json = {
    vettedPackages: [
      {
        participantId: "bank-a::1220aa",
        synchronizerId: "global-domain::1220ff",
        packages: [
          { packageId: "x", packageName: "splice-api-token-metadata-v1", packageVersion: "1.0.0" },
          { packageId: "y", packageName: "splice-api-token-holding-v1", packageVersion: "1.0.0" },
        ],
      },
      { participantId: "bank-ab::1220bb", synchronizerId: "s", packages: [{ packageId: "z", packageName: "splice-amulet", packageVersion: "0.1.25" }] },
      { participantId: "sv::1220cc", synchronizerId: "s", packages: [] },
    ],
  };
  const vetted = vettedByUnit(json, ["bank-a", "bank-b"]);
  assert.deepEqual([...(vetted["bank-a"] ?? [])].sort(), ["splice-api-token-holding-v1@1.0.0", "splice-api-token-metadata-v1@1.0.0"]);
  assert.deepEqual([...(vetted["bank-b"] ?? [])], []);
  assert.deepEqual(missingPackages(vetted["bank-a"] ?? new Set()), ["splice-api-token-allocation-v1@1.0.0", "splice-api-token-allocation-request-v1@1.0.0"]);
  assert.equal(REQUIRED_SPLICE_PACKAGES.length, 4);
  assert.deepEqual(vettedByUnit(null, ["bank-a"]), { "bank-a": new Set() });
});
