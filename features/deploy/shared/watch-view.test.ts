import assert from "node:assert/strict";
import { test } from "node:test";
import type { WatchBuild, WatchedDar, WatchStatus } from "./watch.ts";
import {
  activityView,
  buildView,
  bumpApplies,
  describeBump,
  describeWatchStart,
  durationText,
  packageHref,
  refusalsOf,
  sourcesText,
  triggerText,
  unitResultView,
  watchHeadline,
} from "./watch-view.ts";

const ID = "07279af7560762b2492f00b12595decf093b00df9975da134d51a316047647d5";

function dar(overrides: Partial<WatchedDar> = {}): WatchedDar {
  return {
    dar: "./daml/sandtable-hello-0.1.0.dar",
    on: ["bank-a", "bank-b"],
    project: { dir: "./daml", name: "sandtable-hello", version: "0.1.0", sdkVersion: "3.4.11", source: "src" },
    problem: null,
    current: { name: "sandtable-hello", version: "0.1.0", packageId: ID },
    activity: "idle",
    pending: false,
    ...overrides,
  };
}

function status(overrides: Partial<WatchStatus> = {}): WatchStatus {
  return { on: false, since: null, dpm: { found: true, path: "/Users/me/.dpm/bin/dpm", from: "home" }, dars: [dar()], builds: [], notes: [], ...overrides };
}

function build(overrides: Partial<WatchBuild> = {}): WatchBuild {
  return {
    id: "b1",
    dar: "./daml/sandtable-hello-0.1.0.dar",
    project: "./daml",
    trigger: { kind: "change", files: ["src/Hello.daml"], more: 0 },
    startedAt: "2026-12-01T10:00:00.000Z",
    finishedAt: "2026-12-01T10:00:09.000Z",
    durationMs: 9200,
    outcome: "uploaded",
    summary: "Built sandtable-hello 0.1.0. Uploaded to bank-a and bank-b.",
    output: null,
    sha256: "f".repeat(64),
    mainPackage: { name: "sandtable-hello", version: "0.1.0", packageId: ID },
    units: [],
    bump: null,
    ...overrides,
  };
}

test("the headline says whether watch mode is on, what it watches, and where builds go", () => {
  assert.deepEqual(watchHeadline(status()), {
    badge: { tone: "neutral", glyph: "ring", word: "Off" },
    text: "Watch mode is off. Turned on, it builds the Daml project in ./daml with dpm whenever a source changes, and uploads the DAR to bank-a and bank-b.",
  });
  assert.deepEqual(watchHeadline(status({ on: true })), {
    badge: { tone: "ok", glyph: "dot", word: "On" },
    text: "Watching the Daml project in ./daml. When a source changes, Sandtable builds it with dpm and uploads the DAR to bank-a and bank-b.",
  });
  assert.equal(watchHeadline(status({ on: true, dars: [dar({ activity: "building" })] })).badge.word, "Building");
  assert.match(watchHeadline(status({ dars: [dar({ project: null, problem: "No daml.yaml" })] })).text, /no seed DAR has a Daml project/);
  assert.match(watchHeadline(status({ on: true, dars: [dar({ problem: "Watching its folder stopped" })] })).text, /nothing can be watched any more/);
});

test("turning it on says what will run, on which machine, and what it changes", () => {
  assert.equal(
    describeWatchStart(status()),
    "After every change to the Daml sources, runs dpm (/Users/me/.dpm/bin/dpm) on this machine, writes ./daml/sandtable-hello-0.1.0.dar, and uploads and vets it on bank-a and bank-b. Uploading adds packages and interrupts nothing; the spec is not changed. A failed build uploads nothing. Watch mode stays on until you turn it off or Sandtable stops.",
  );
});

test("each watched DAR shows what watch mode is doing with it", () => {
  assert.equal(activityView(dar(), false).word, "off");
  assert.equal(activityView(dar(), true).word, "watching");
  assert.equal(activityView(dar({ activity: "waiting" }), true).word, "change seen");
  assert.equal(activityView(dar({ activity: "building" }), true).glyph, "spinner");
  assert.deepEqual(activityView(dar({ project: null, problem: "x" }), false), { tone: "neutral", glyph: "ring", word: "no project" });
  assert.equal(activityView(dar({ project: null, problem: "x" }), true).word, "no project");
  assert.equal(activityView(dar({ problem: "Watching its folder stopped" }), true).tone, "warn");
  assert.equal(sourcesText(dar()), "daml.yaml and the .daml files in src/");
  assert.equal(
    sourcesText(dar({ project: { dir: ".", name: "a", version: "1", sdkVersion: null, source: "." } })),
    "daml.yaml and every .daml file in the folder",
  );
});

test("a build says what started it, how long it took, and how it ended", () => {
  assert.equal(triggerText({ kind: "change", files: ["src/Hello.daml"], more: 0 }), "After src/Hello.daml changed");
  assert.equal(triggerText({ kind: "change", files: ["a.daml", "b.daml"], more: 3 }), "After a.daml, b.daml, and 3 more changed");
  assert.equal(triggerText({ kind: "request" }), "Built on request");
  assert.equal(durationText(null), "");
  assert.equal(durationText(420), "420 ms");
  assert.equal(durationText(9200), "9.2 s");
  assert.equal(durationText(65_400), "1 min 5 s");
  assert.deepEqual(buildView(build()), { tone: "ok", glyph: "dot", word: "uploaded" });
  assert.equal(buildView(build({ outcome: null, sha256: null })).word, "building");
  assert.equal(buildView(build({ outcome: null })).word, "uploading");
  assert.equal(buildView(build({ outcome: "build-failed" })).tone, "danger");
  assert.equal(buildView(build({ outcome: "partly-uploaded" })).tone, "warn");
  assert.equal(buildView(build({ outcome: "cancelled" })).word, "stopped");
  assert.equal(packageHref(ID), `/topology/vetting?package=${ID}`);
});

test("each validator's answer is a few words, and a refusal is explained once for the build", () => {
  const vetted = unitResultView({
    unit: "bank-a",
    outcome: "uploaded",
    added: [],
    packageCount: 30,
    vetting: [{ synchronizerId: "global::1220aaaa", vetted: 1, of: 1 }],
    vettingUnknown: null,
    refusal: null,
  });
  assert.deepEqual(vetted, { badge: { tone: "ok", glyph: "dot", word: "uploaded" }, detail: "Uploaded and vetted.", said: null });
  const notVetted = unitResultView({ unit: "bank-a", outcome: "uploaded", added: [], packageCount: 30, vetting: [], vettingUnknown: null, refusal: null });
  assert.equal(notVetted.badge.tone, "warn");
  const bump = { file: "./daml/daml.yaml", from: "0.1.0", to: "0.1.1" };
  const refusal = (unit: string) =>
    ({
      unit,
      outcome: "failed",
      reason: "rejected",
      code: "KNOWN_DAR_VERSION",
      message: "a DAR with the same name and version exists",
      mayHaveUploaded: false,
      refusal: "same-version",
    }) as const;
  assert.deepEqual(unitResultView(refusal("bank-b")), {
    badge: { tone: "danger", glyph: "cross", word: "refused" },
    detail: "Has this name and version with other contents (KNOWN_DAR_VERSION).",
    said: "a DAR with the same name and version exists (KNOWN_DAR_VERSION)",
  });
  assert.deepEqual(refusalsOf(build({ units: [refusal("bank-a"), refusal("bank-b")], bump })), [
    {
      refusal: "same-version",
      text: "A participant never replaces a package of the same name and version, so a changed package needs a new version: for example 0.1.1 in ./daml/daml.yaml. Sandtable never changes the version by itself.",
    },
  ]);
  assert.deepEqual(refusalsOf(build()), []);
  const unreachable = unitResultView({
    unit: "bank-b",
    outcome: "failed",
    reason: "unreachable",
    code: null,
    message: "connection refused",
    mayHaveUploaded: true,
    refusal: null,
  });
  assert.equal(unreachable.badge.word, "failed");
  assert.match(unreachable.detail, /^connection refused\. The node may have taken it/);
  assert.equal(unreachable.said, null);
});

test("the version bump is offered while daml.yaml still says the version it would change, and says what it writes", () => {
  const offer = { file: "./daml/daml.yaml", from: "0.1.0", to: "0.1.1" };
  assert.equal(bumpApplies(offer, dar()), true);
  assert.equal(bumpApplies(offer, dar({ project: { dir: "./daml", name: "sandtable-hello", version: "0.1.1", sdkVersion: null, source: "src" } })), false);
  assert.equal(bumpApplies(null, dar()), false);
  assert.equal(bumpApplies(offer, undefined), false);
  assert.equal(
    describeBump(offer, true),
    "Writes version 0.1.1 in place of 0.1.0 in ./daml/daml.yaml. Nothing else in the file changes, and the DAR keeps its file name, so the spec stays as it is. Watch mode sees daml.yaml change, builds the package with the new version, and uploads it.",
  );
  assert.match(describeBump(offer, false), /Watch mode is off/);
});
