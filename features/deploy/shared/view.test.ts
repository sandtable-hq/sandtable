import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerUpdate, NetworkSnapshot, PackageRef, UnitSnapshot } from "@sandtable/model";
import type { DarRow, PartyListResponse, PartyRow, SubmitResponse } from "./types.ts";
import {
  argumentsProblem,
  checkSubmitForm,
  checkUserForm,
  darAdoptTargets,
  darCell,
  darFileProblem,
  defaultPackage,
  packagesWithDar,
  describeAdopt,
  describeAllocation,
  describeMainPackage,
  describeOutcome,
  describeSubmission,
  describeUpload,
  emptySubmitForm,
  formatJson,
  groupPackages,
  isSystemPackage,
  joinNames,
  listSuggestions,
  mainPackageNote,
  packageLabel,
  partyIdHead,
  partySuggestions,
  presentEventKind,
  shortId,
  sortPackages,
  summarizeUpdate,
  uploadOutcomeLine,
  validatorChoices,
  vettingLine,
  withPackage,
  type SubmitForm,
} from "./view.ts";

function form(changes: Partial<SubmitForm>): SubmitForm {
  return { ...emptySubmitForm("bank-a"), commandId: "cmd-1", ...changes };
}

test("names join the way a sentence lists them", () => {
  assert.equal(joinNames([]), "");
  assert.equal(joinNames(["a"]), "a");
  assert.equal(joinNames(["a", "b"]), "a and b");
  assert.equal(joinNames(["a", "b", "c"]), "a, b, and c");
});

test("long ids are shortened for display, and short ones kept", () => {
  assert.equal(shortId(`alice::1220${"ab".repeat(32)}`), "alice::1220abab…abab");
  assert.equal(shortId("alice::1220"), "alice::1220");
  assert.equal(shortId("short"), "short");
});

test("only validators of the spec are offered, and ones not running are marked", () => {
  const unit = (id: string, kind: UnitSnapshot["kind"], status: UnitSnapshot["status"], inSpec = true) => ({ id, kind, status, inSpec }) as UnitSnapshot;
  const snapshot = {
    units: [
      unit("global", "sv", "running"),
      unit("bank-a", "validator", "running"),
      unit("bank-b", "validator", "stopped"),
      unit("old", "validator", "orphaned", false),
    ],
  };
  assert.deepEqual(validatorChoices(snapshot as NetworkSnapshot), [
    { id: "bank-a", running: true, label: "bank-a" },
    { id: "bank-b", running: false, label: "bank-b (stopped)" },
  ]);
  assert.deepEqual(validatorChoices(undefined), []);
});

test("an upload says what it changes before it runs", () => {
  assert.equal(
    describeUpload("app-1.0.0.dar", 2048, ["bank-a", "bank-b"], true),
    "Uploads app-1.0.0.dar (2.0 KB) to bank-a and bank-b and vets every package in it on their synchronizers. Nothing is interrupted, and the spec is not changed.",
  );
  assert.match(describeUpload("a.dar", 1, [], false), /to no validator yet, without vetting/);
  assert.equal(darFileProblem("a.dar", 10), null);
  assert.match(darFileProblem("a.zip", 10) ?? "", /not a \.dar/);
  assert.match(darFileProblem("a.dar", 0) ?? "", /empty/);
  assert.match(darFileProblem("a.dar", 64 * 1024 * 1024) ?? "", /largest DAR/);
});

test("upload outcomes and vetting read as sentences, with unknown never shown as nothing", () => {
  assert.deepEqual(vettingLine(null, "unreachable: down"), { tone: "unknown", text: "Vetting unknown: unreachable: down" });
  assert.deepEqual(vettingLine([], null), { tone: "warn", text: "Not vetted on any synchronizer yet" });
  assert.equal(vettingLine([{ synchronizerId: "global::1220", vetted: 2, of: 2 }], null).tone, "ok");
  const uploaded = uploadOutcomeLine({
    unit: "bank-a",
    outcome: "uploaded",
    added: [{ packageId: "p1", name: "app", version: "1.0.0" }],
    packageCount: 40,
    vetting: [{ synchronizerId: "global::1220", vetted: 1, of: 1 }],
    vettingUnknown: null,
  });
  assert.equal(uploaded.tone, "ok");
  assert.equal(uploaded.detail, "Added 1 package: app. 1 of 1 vetted on global::1220.");
  const unknownAdded = uploadOutcomeLine({ unit: "bank-a", outcome: "uploaded", added: null, packageCount: null, vetting: null, vettingUnknown: "x" });
  assert.match(unknownAdded.detail, /not known/);
  const failed = uploadOutcomeLine({ unit: "bank-b", outcome: "failed", reason: "unreachable", code: null, message: "down", mayHaveUploaded: true });
  assert.equal(failed.tone, "danger");
  assert.match(failed.detail, /Uploading again is safe/);
  assert.equal(describeMainPackage(null), "Main package not known");
  assert.equal(describeMainPackage({ packageId: "p1", name: "app", version: "1.0.0", basis: "file-name" }), "app 1.0.0, p1 (matched by file name)");
  // Under the id in the list: the name only when the file name does not already give it.
  assert.equal(mainPackageNote({ packageId: "p1", name: "app", version: "1.0.0", basis: "file-name" }), "matched by file name");
  assert.equal(mainPackageNote({ packageId: "p1", name: "app", version: "1.0.0", basis: "only-new-package" }), "app 1.0.0, the one package the upload added");
  assert.equal(mainPackageNote({ packageId: "p1", name: null, version: null, basis: "lock" }), "from the lock");
  assert.equal(failed.word, "failed");
  assert.equal(uploaded.word, "uploaded");
});

test("a party id keeps its hint and the start of its fingerprint when cut", () => {
  assert.equal(partyIdHead(`alice::1220${"ab".repeat(32)}`), "alice::".length + 8);
  assert.equal(partyIdHead("no-hint"), 10);
});

test("DAR cells combine the node and the spec, and only stored DARs on a node outside the spec can be added", () => {
  assert.equal(darCell({ unit: "a", inSpec: false, onNode: "yes", reason: null }).label, "on node, not in spec");
  assert.equal(darCell({ unit: "a", inSpec: true, onNode: "no", reason: null }).tone, "warn");
  const unknown = darCell({ unit: "a", inSpec: true, onNode: "unknown", reason: "down" });
  assert.deepEqual([unknown.tone, unknown.title], ["unknown", "down"]);
  // The pill's word and shape say the node's answer; the line under it says the spec's.
  assert.deepEqual([unknown.node, unknown.glyph, unknown.spec], ["unknown", "question", "in spec"]);
  const missing = darCell({ unit: "a", inSpec: true, onNode: "no", reason: null });
  assert.deepEqual([missing.node, missing.glyph, missing.spec], ["not on node", "triangle", "in spec"]);
  const absent = darCell({ unit: "a", inSpec: false, onNode: "no", reason: null });
  assert.notEqual(absent.glyph, missing.glyph);
  assert.notEqual(absent.glyph, unknown.glyph);
  const row = {
    stored: {},
    units: [
      { unit: "a", inSpec: false, onNode: "yes", reason: null },
      { unit: "b", inSpec: true, onNode: "yes", reason: null },
      { unit: "c", inSpec: false, onNode: "unknown", reason: "down" },
    ],
  } as unknown as DarRow;
  assert.deepEqual(darAdoptTargets(row), ["a"]);
  assert.deepEqual(darAdoptTargets({ ...row, stored: null }), []);
});

test("allocation and user creation say what they do, and the user form is checked", () => {
  assert.match(describeAllocation("alice", "bank-a"), /^Allocates "alice" on bank-a .* lets ledger-api-user act as it\. .*The spec is not changed\.$/);
  const ok = checkUserForm({ id: "alice-app", unit: "bank-a", primaryParty: "", actAs: "alice", readAs: "" });
  assert.deepEqual(ok.request, { id: "alice-app", on: "bank-a", actAs: ["alice"] });
  const bad = checkUserForm({ id: "Alice", unit: "", primaryParty: "", actAs: "", readAs: "" });
  assert.equal(bad.request, null);
  assert.deepEqual(Object.keys(bad.problems).sort(), ["id", "unit"]);
});

test("packages sort by name, label with their id, and give template prefixes by name", () => {
  const refs = [
    { packageId: "c".repeat(64), name: null, version: null },
    { packageId: "b".repeat(64), name: "app", version: "1.10.0" },
    { packageId: "a".repeat(64), name: "app", version: "1.9.0" },
  ];
  assert.deepEqual(
    sortPackages(refs).map((ref) => ref.version),
    ["1.9.0", "1.10.0", null],
  );
  assert.equal(packageLabel(refs[1]!), "app 1.10.0 (bbbbbbbb…)");
  assert.equal(withPackage("Main:Iou", refs[1]!), "#app:Main:Iou");
  assert.equal(withPackage("#old:Main:Iou", refs[0]!), `${"c".repeat(64)}:Main:Iou`);
});

test("pickers list the developer's packages first, Splice's next, and the Daml system packages last", () => {
  const ref = (name: string | null, id: string) => ({ packageId: id.padEnd(64, "0"), name, version: name === null ? null : "1.0.0" });
  const refs = [
    ref("daml-prim", "a1"),
    ref("daml-stdlib-DA-Time-Types", "a2"),
    ref("ghc-stdlib-DA-Internal-Any", "a3"),
    ref("daml-script", "a4"),
    ref("splice-util", "b1"),
    ref("demo-trade", "c1"),
    ref(null, "d1"),
    // Only the SDK's own names are system packages, not every name that starts the same way.
    ref("daml-primer", "c2"),
  ];
  const groups = groupPackages(refs);
  assert.deepEqual(
    groups.map((group) => [group.name, group.label, group.packages.map((p) => p.name)]),
    [
      ["own", "Your packages", ["daml-primer", "demo-trade", null]],
      ["splice", "Splice packages", ["splice-util"]],
      ["system", "Daml system packages", ["daml-prim", "daml-script", "daml-stdlib-DA-Time-Types", "ghc-stdlib-DA-Internal-Any"]],
    ],
  );
  assert.equal(isSystemPackage(refs[0]!), true);
  assert.equal(isSystemPackage(refs[7]!), false);
  assert.equal(defaultPackage(groups)?.name, "daml-primer");
  // Splice's packages are not the system's: with nothing of the developer's, the picker starts there.
  assert.equal(defaultPackage(groupPackages(refs.slice(0, 5)))?.name, "splice-util");
  // With only system packages, it starts on none and asks for one.
  assert.equal(defaultPackage(groupPackages(refs.slice(0, 4))), undefined);
  assert.deepEqual(groupPackages([]), []);
  // A package Sandtable holds a DAR for comes first, so its templates fill in a form.
  const splice = refs.find((ref) => ref.name === "splice-util")!;
  assert.equal(defaultPackage(groups, [splice.packageId])?.name, "splice-util");
  // A system package is never the default, even with a DAR.
  assert.equal(defaultPackage(groups, [refs[0]!.packageId])?.name, "daml-primer");
});

test("packages with a DAR: main packages only, those of the spec's DARs first", () => {
  const ref = (packageId: string): PackageRef => ({ packageId, name: null, version: null });
  const main = (packageId: string) => ({ packageId, name: null, version: null, basis: "file-name" });
  const dars = [
    { mainPackage: main("uploaded"), stored: { packages: [ref("dep-a")] }, specEntries: [] },
    { mainPackage: null, stored: null, specEntries: [] },
    { mainPackage: main("app"), stored: null, specEntries: [{ path: "./app.dar", on: ["bank-a"] }] },
  ] as unknown as DarRow[];
  assert.deepEqual(packagesWithDar(dars), ["app", "uploaded"]);
});

test("party fields suggest the chosen validator's parties, aliases first, and lists complete their last entry", () => {
  const id = (hint: string) => `${hint}::1220${"ab".repeat(32)}`;
  const party = (unit: string, hint: string, alias: string | null) =>
    ({ id: id(hint), unit, hint, alias, inSpec: true, adoptable: false, notAdoptable: null }) as unknown as PartyRow;
  const list: PartyListResponse = {
    units: [
      { unit: "bank-a", status: "ok", parties: [party("bank-a", "zed", null), party("bank-a", "bob", "bob"), party("bank-a", "alice", "alice")], missing: [] },
      { unit: "bank-b", status: "ok", parties: [party("bank-b", "carol", "carol")], missing: [] },
      { unit: "bank-c", status: "unknown", reason: "down" },
    ],
  };
  assert.deepEqual(partySuggestions(list, "bank-a", "submitters"), [
    { value: "alice", label: "alice::1220abab…abab" },
    { value: "bob", label: "bob::1220abab…abab" },
    { value: id("zed"), label: "" },
  ]);
  // Arguments take party ids: the validator's own first, then the others with where they are hosted.
  assert.deepEqual(partySuggestions(list, "bank-a", "arguments"), [
    { value: id("alice"), label: "alice" },
    { value: id("bob"), label: "bob" },
    { value: id("zed"), label: "zed" },
    { value: id("carol"), label: "carol on bank-b" },
  ]);
  // A validator that could not be read suggests nothing; typing is still open.
  assert.deepEqual(partySuggestions(list, "bank-c", "submitters"), []);
  assert.deepEqual(partySuggestions(undefined, "bank-a", "arguments"), []);

  const suggestions = partySuggestions(list, "bank-a", "submitters");
  assert.deepEqual(listSuggestions("al", suggestions), suggestions);
  assert.deepEqual(
    listSuggestions("alice ,b", suggestions).map((s) => s.value),
    ["alice, bob", `alice, ${id("zed")}`],
  );
  assert.deepEqual(
    listSuggestions(",", suggestions).map((s) => s.value),
    ["alice", "bob", id("zed")],
  );
});

test("the submit form checks every field and builds the request", () => {
  const create = checkSubmitForm(form({ templateId: " #app:Main:Iou ", argumentsText: '{"owner": "alice"}', actAs: "alice", readAs: "bob" }));
  assert.deepEqual(create.problems, {});
  assert.deepEqual(create.request, {
    on: "bank-a",
    actAs: ["alice"],
    readAs: ["bob"],
    templateId: "#app:Main:Iou",
    arguments: { owner: "alice" },
    commandId: "cmd-1",
  });

  const exercise = checkSubmitForm(
    form({ mode: "exercise", templateId: "#app:Main:Iou", contractId: "00cid", choice: "Archive", actAs: "alice::1220", userId: "alice-app" }),
  );
  assert.deepEqual(exercise.request, {
    on: "bank-a",
    actAs: ["alice::1220"],
    templateId: "#app:Main:Iou",
    arguments: {},
    commandId: "cmd-1",
    userId: "alice-app",
    contractId: "00cid",
    choice: "Archive",
  });

  const bad = checkSubmitForm(
    form({ unit: "", mode: "exercise", templateId: "Iou", argumentsText: "[", actAs: "", readAs: "no spaces", userId: "Upper", commandId: "" }),
  );
  assert.equal(bad.request, null);
  assert.deepEqual(Object.keys(bad.problems).sort(), ["actAs", "argumentsText", "choice", "commandId", "contractId", "readAs", "templateId", "unit", "userId"]);
  assert.equal(argumentsProblem("{}"), null);
  assert.match(argumentsProblem("{") ?? "", /not JSON/);
  assert.equal(formatJson('{"a":1}'), '{\n  "a": 1\n}');
  assert.equal(formatJson("{"), null);
});

test("a submission says who submits what before it runs", () => {
  assert.equal(
    describeSubmission(form({ templateId: "#app:Main:Iou", actAs: "alice, bob" })),
    "Creates a #app:Main:Iou contract through bank-a as the user ledger-api-user, acting as alice and bob. A committed transaction cannot be undone.",
  );
  assert.match(
    describeSubmission(form({ mode: "exercise", choice: "Archive", contractId: "00cid", userId: "alice-app" })),
    /^Exercises Archive on 00cid through .* as the user alice-app/,
  );
});

test("outcomes: committed with its events, rejected with the node's words, uncertain with the command id", () => {
  const update: LedgerUpdate = {
    header: {
      unit: "bank-a",
      offset: 7,
      updateId: "1220up",
      kind: "transaction",
      synchronizerId: "s",
      recordTime: "2026-11-30T12:00:00Z",
      commandId: "c",
      workflowId: null,
      templates: [],
      witnesses: [],
      paidTrafficCost: null,
    },
    events: [
      {
        kind: "exercised",
        eventId: "1",
        contractId: "00a",
        templateId: "T",
        interfaceId: null,
        choice: "Go",
        consuming: true,
        actingParties: [],
        witnesses: [],
        argument: {},
        result: null,
        children: ["2"],
      },
      { kind: "created", eventId: "2", contractId: "00b", templateId: "T", witnesses: [], signatories: [], observers: [], payload: {} },
      { kind: "archived", eventId: "3", contractId: "00a", templateId: "T", witnesses: [] },
    ],
  };
  assert.deepEqual(
    summarizeUpdate(update).map((event) => event.text),
    ["Exercised Go (consuming) on T 00a", "Created T 00b", "Archived T 00a"],
  );
  assert.deepEqual(
    summarizeUpdate(update).map((event) => event.what),
    ["Go (consuming) on T", "T", "T"],
  );
  // Each kind has its own word and shape.
  const kinds = (["created", "exercised", "archived"] as const).map(presentEventKind);
  assert.deepEqual(new Set(kinds.map((kind) => kind.glyph)).size, 3);
  assert.deepEqual(
    kinds.map((kind) => kind.label),
    ["created", "exercised", "archived"],
  );
  const facts = { unit: "bank-a", commandId: "c-1", userId: "ledger-api-user", actAs: ["alice::1220"], readAs: [] };
  const committed: SubmitResponse = { ...facts, outcome: "committed", update };
  assert.equal(describeOutcome(committed).tone, "ok");
  const rejected = describeOutcome({ ...facts, outcome: "rejected", reason: "unauthorized", code: "PERMISSION_DENIED", message: "no act-as" });
  assert.equal(rejected.tone, "danger");
  assert.match(rejected.detail, /^PERMISSION_DENIED: no act-as .*may lack the right to act as alice::1220/);
  const uncertain = describeOutcome({ ...facts, outcome: "uncertain", reason: "unreachable", message: "down." });
  assert.equal(uncertain.tone, "unknown");
  assert.match(uncertain.detail, /keeps the command id c-1/);
});

test("adding to the spec says where it goes and that the network waits for the plan", () => {
  assert.equal(
    describeAdopt("party", '"alice"', ["bank-a"]),
    'Adds "alice" on bank-a to seed.parties in sandtable.json, which creates a new spec revision and a plan. Nothing on the network changes until that plan runs.',
  );
});
