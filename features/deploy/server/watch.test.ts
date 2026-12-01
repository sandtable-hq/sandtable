import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { NodeError, type NetworkSpec } from "@sandtable/model";
import { DEPLOY_TOPICS } from "../shared/routes.ts";
import { WATCH_HISTORY_LIMIT, type WatchStatus } from "../shared/watch.ts";
import { DeployError } from "./errors.ts";
import { harness, memoryDeps, specOf, temporaryDir, type Harness } from "./testing.ts";
import { WatchService } from "./watch.ts";
import { DPM_MISSING, findDpm } from "./watch-runner.ts";
import { copyExampleDaml, fails, fakeDpm, fakeFolders, held, makeDar, manualTimers, PACKAGE_A, PACKAGE_B, writesDar, type FakeDpm } from "./watch-testing.ts";

const DAR = "./daml/sandtable-hello-0.1.0.dar";
const BUILT = makeDar("sandtable-hello", "0.1.0", PACKAGE_A);

function helloSpec(on: string[] = ["bank-a", "bank-b"]): NetworkSpec {
  return specOf({ seed: { dars: [{ path: DAR, on }] } });
}

interface Setup {
  dir: string;
  project: string;
  h: Harness;
  folders: ReturnType<typeof fakeFolders>;
  timers: ReturnType<typeof manualTimers>;
  dpm: FakeDpm;
  service: WatchService;
  // What the committed DAR held before any build.
  original: Buffer;
  // Sends a change of `path` inside the project, lets the wait pass, and waits for the builds.
  change(...paths: string[]): Promise<void>;
  status(): Promise<WatchStatus>;
}

async function setup(t: { after(fn: () => Promise<void>): void }, options: { dpm?: FakeDpm; dpmFound?: boolean; spec?: NetworkSpec } = {}): Promise<Setup> {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  const project = await copyExampleDaml("hello", dir);
  const h = harness({ spec: options.spec ?? helloSpec() });
  const folders = fakeFolders();
  const timers = manualTimers();
  const dpm = options.dpm ?? fakeDpm(writesDar(BUILT));
  let ids = 0;
  const service = new WatchService(memoryDeps(dir), {
    runner: dpm.runner,
    findDpm: async () => (options.dpmFound === false ? null : { path: "/usr/local/bin/dpm", from: "PATH" }),
    watchFolder: folders.watchFolder,
    timers,
    newId: () => `build-${++ids}`,
  });
  const original = await readFile(join(dir, DAR));
  for (const node of Object.values(h.nodes))
    node.darContents.set(new TextDecoder().decode(BUILT), [{ packageId: PACKAGE_A, name: "sandtable-hello", version: "0.1.0" }]);
  return {
    dir,
    project,
    h,
    folders,
    timers,
    dpm,
    service,
    original,
    async change(...paths) {
      for (const path of paths) folders.emit(project, path);
      timers.flush();
      await service.settled();
    },
    status: () => service.status(h.ctx),
  };
}

function published(h: Harness): WatchStatus[] {
  return h.events.filter((event) => event.topic === DEPLOY_TOPICS.watch).map((event) => event.data as WatchStatus);
}

test("watch mode is off until turned on, and says what it would watch", async (t) => {
  const s = await setup(t);
  const status = await s.status();
  assert.equal(status.on, false);
  assert.equal(status.since, null);
  assert.deepEqual(status.dpm, { found: true, path: "/usr/local/bin/dpm", from: "PATH" });
  assert.deepEqual(status.dars, [
    {
      dar: DAR,
      on: ["bank-a", "bank-b"],
      project: { dir: "./daml", name: "sandtable-hello", version: "0.1.0", sdkVersion: "3.4.11", source: "src" },
      problem: null,
      current: { name: "sandtable-hello", version: "0.1.0", packageId: "07279af7560762b2492f00b12595decf093b00df9975da134d51a316047647d5" },
      activity: "idle",
      pending: false,
    },
  ]);
  assert.deepEqual(status.builds, []);
  assert.deepEqual(s.folders.open(), []);
  s.folders.emit(s.project, "src/Hello.daml");
  assert.equal(s.timers.pending(), 0);
});

test("a source change builds with dpm in the project's folder, writes the DAR the spec names, and uploads it to the entry's validators", async (t) => {
  const s = await setup(t);
  const started = await s.service.start(s.h.ctx);
  assert.equal(started.on, true);
  assert.equal(started.since, "2026-11-30T12:00:00.000Z");
  assert.deepEqual(s.folders.open(), [s.project]);

  s.folders.emit(s.project, "src/Hello.daml");
  assert.equal((await s.status()).dars[0]?.activity, "waiting");
  await s.change("src/Hello.daml");

  assert.equal(s.dpm.calls.length, 1);
  const [call] = s.dpm.calls;
  assert.equal(call?.dpm, "/usr/local/bin/dpm");
  assert.equal(call?.dir, s.project);
  assert.ok(call?.output.startsWith(join(s.dir, ".sandtable", "demo", "watch")));
  assert.deepEqual(await readFile(join(s.dir, DAR)), Buffer.from(BUILT));

  const status = await s.status();
  const [build] = status.builds;
  assert.ok(build);
  assert.equal(build.outcome, "uploaded");
  assert.equal(build.summary, "Built sandtable-hello 0.1.0. Uploaded to bank-a and bank-b.");
  assert.deepEqual(build.trigger, { kind: "change", files: ["src/Hello.daml"], more: 0 });
  assert.equal(build.project, "./daml");
  assert.deepEqual(build.mainPackage, { name: "sandtable-hello", version: "0.1.0", packageId: PACKAGE_A });
  assert.equal(build.output, null);
  assert.equal(build.bump, null);
  assert.match(build.sha256 ?? "", /^[0-9a-f]{64}$/);
  assert.ok((build.durationMs ?? -1) >= 0);
  assert.deepEqual(
    build.units.map((unit) => [unit.unit, unit.outcome, unit.refusal]),
    [
      ["bank-a", "uploaded", null],
      ["bank-b", "uploaded", null],
    ],
  );
  const [first] = build.units;
  assert.ok(first?.outcome === "uploaded");
  assert.deepEqual(first.vetting, [{ synchronizerId: "global::1220aaaa", vetted: 1, of: 1 }]);
  assert.equal(status.dars[0]?.activity, "idle");
  assert.equal(status.dars[0]?.current?.packageId, PACKAGE_A);
  // The upload went through the deploy feature's own path: probe, act, probe, and its event.
  assert.deepEqual(s.h.nodes["bank-a"]!.calls.slice(0, 3), ["packages", "uploadDar", "packages"]);
  assert.ok(s.h.events.some((event) => event.topic === DEPLOY_TOPICS.dars));
  // Each event carries the state when it is sent, so a step that passed quickly may be skipped.
  const activities = published(s.h).map((event) => event.dars[0]?.activity);
  for (const activity of ["building", "uploading"]) assert.ok(activities.includes(activity as never), `${activity} in ${activities.join(", ")}`);
  assert.equal(activities.at(-1), "idle");
  assert.equal(published(s.h).at(-1)?.builds[0]?.outcome, "uploaded");
  assert.equal(s.h.changes.length, 0, "the spec is not touched");
});

test("dpm's state, build output, editor files, and the nested test project start no build", async (t) => {
  const s = await setup(t);
  await s.service.start(s.h.ctx);
  for (const path of [".daml/dist/x.dar", "sandtable-hello-0.1.0.dar", "src/.#Hello.daml", "test/HelloTest.daml", "test/daml.yaml", "README.md"])
    s.folders.emit(s.project, path);
  s.folders.emit(s.project, null);
  assert.equal(s.timers.pending(), 0);
  await s.change();
  assert.equal(s.dpm.calls.length, 0);
  assert.deepEqual((await s.status()).builds, []);
});

test("a failed build uploads nothing, keeps the DAR on disk, and keeps dpm's output", async (t) => {
  const s = await setup(t, {
    dpm: fakeDpm(
      fails(
        "Compiling sandtable-hello to a DAR.\n\u001b[0;91msrc/Hello.daml:57:1: error:\n    parse error (possibly incorrect indentation)\u001b[0m\nERROR: Creation of DAR file failed.",
      ),
    ),
  });
  await s.service.start(s.h.ctx);
  await s.change("src/Hello.daml");
  const [build] = (await s.status()).builds;
  assert.equal(build?.outcome, "build-failed");
  assert.equal(
    build?.summary,
    "dpm build failed with exit code 1: src/Hello.daml:57:1: error: parse error (possibly incorrect indentation). Nothing was uploaded, and the DAR on disk is as it was.",
  );
  assert.match(build?.output ?? "", /parse error/);
  assert.ok(!(build?.output ?? "").includes("\u001b"));
  assert.equal(build?.sha256, null);
  assert.deepEqual(build?.units, []);
  assert.deepEqual(await readFile(join(s.dir, DAR)), s.original);
  assert.ok(!s.h.nodes["bank-a"]!.calls.includes("uploadDar"));
});

test("a build that writes no DAR, or something that is not one, uploads nothing", async (t) => {
  const s = await setup(t, {
    dpm: fakeDpm(
      async () => ({ exitCode: 0, output: "done", timedOut: false, aborted: false, error: null }),
      writesDar(new TextEncoder().encode("PK\u0003\u0004 not really")),
    ),
  });
  await s.service.start(s.h.ctx);
  await s.change("src/Hello.daml");
  await s.change("src/Hello.daml");
  const [second, first] = (await s.status()).builds;
  assert.equal(first?.summary, "dpm finished without an error but wrote no DAR. Nothing was uploaded.");
  assert.equal(second?.outcome, "build-failed");
  assert.match(second?.summary ?? "", /^dpm wrote a file Sandtable cannot read as a DAR: it is not a DAR/);
  assert.deepEqual(await readFile(join(s.dir, DAR)), s.original);
  assert.ok(!s.h.nodes["bank-a"]!.calls.includes("uploadDar"));
});

test("without dpm, watch mode does not start and says how to get it", async (t) => {
  const s = await setup(t, { dpmFound: false });
  await assert.rejects(
    s.service.start(s.h.ctx),
    (error: unknown) => error instanceof DeployError && error.code === "invalid-request" && error.message === DPM_MISSING,
  );
  const status = await s.status();
  assert.equal(status.on, false);
  assert.deepEqual(status.dpm, { found: false, message: DPM_MISSING });
});

test("with nothing to watch, watch mode does not start, and says why", async (t) => {
  const none = await setup(t, { spec: specOf() });
  await assert.rejects(none.service.start(none.h.ctx), /seed names no DAR/);
  assert.match((await none.status()).notes.join(" "), /nothing to watch/);

  const lost = await setup(t);
  await writeFile(join(lost.project, "daml.yaml"), "name: renamed\nversion: 0.1.0\nsource: src\n");
  await assert.rejects(
    lost.service.start(lost.h.ctx),
    /No seed DAR has a Daml project watch mode can find\. No daml\.yaml in \.\/daml .* names the package sandtable-hello/,
  );
  assert.equal((await lost.status()).dars[0]?.project, null);
});

test("a refusal of a changed package with an unchanged version is explained, and the version bump is offered and never made by itself", async (t) => {
  const s = await setup(t);
  s.h.nodes["bank-b"]!.failures.uploadDar = new NodeError(
    "rejected",
    "KNOWN_DAR_VERSION(9,0a1b2c3d): A DAR with the same name and version and different contents exists",
    "KNOWN_DAR_VERSION",
  );
  await s.service.start(s.h.ctx);
  await s.change("src/Hello.daml");
  const [build] = (await s.status()).builds;
  assert.equal(build?.outcome, "partly-uploaded");
  assert.equal(build?.summary, "Built sandtable-hello 0.1.0. Uploaded to bank-a. bank-b refused it: it has sandtable-hello 0.1.0 with other contents.");
  assert.deepEqual(
    build?.units.map((unit) => [unit.unit, unit.outcome, unit.refusal]),
    [
      ["bank-a", "uploaded", null],
      ["bank-b", "failed", "same-version"],
    ],
  );
  assert.deepEqual(build?.bump, { file: "./daml/daml.yaml", from: "0.1.0", to: "0.1.1" });
  // Offered only: daml.yaml is as it was.
  assert.match(await readFile(join(s.project, "daml.yaml"), "utf8"), /^version: 0\.1\.0$/m);

  // The person makes it. The watcher sees daml.yaml change and builds again.
  const bumped = await s.service.bump(s.h.ctx, { dar: DAR, from: "0.1.0" });
  assert.deepEqual(bumped, { file: "./daml/daml.yaml", from: "0.1.0", to: "0.1.1", rebuilds: true });
  assert.match(await readFile(join(s.project, "daml.yaml"), "utf8"), /^version: 0\.1\.1$/m);
  assert.equal((await s.status()).dars[0]?.project?.version, "0.1.1");
  await assert.rejects(s.service.bump(s.h.ctx, { dar: DAR, from: "0.1.0" }), /says version 0\.1\.1 now, not 0\.1\.0/);

  delete s.h.nodes["bank-b"]!.failures.uploadDar;
  s.dpm.plan = [writesDar(makeDar("sandtable-hello", "0.1.1", PACKAGE_B))];
  await s.change("daml.yaml");
  const [rebuilt] = (await s.status()).builds;
  assert.equal(rebuilt?.outcome, "uploaded");
  assert.deepEqual(rebuilt?.mainPackage, { name: "sandtable-hello", version: "0.1.1", packageId: PACKAGE_B });
});

test("a package that is not a valid upgrade is explained, with no bump offered", async (t) => {
  const s = await setup(t);
  for (const unit of ["bank-a", "bank-b"])
    s.h.nodes[unit]!.failures.uploadDar = new NodeError(
      "rejected",
      "NOT_VALID_UPGRADE_PACKAGE(8,0): the template Hello drops a field",
      "NOT_VALID_UPGRADE_PACKAGE",
    );
  await s.service.start(s.h.ctx);
  await s.change("src/Hello.daml");
  const [build] = (await s.status()).builds;
  assert.equal(build?.outcome, "upload-failed");
  assert.deepEqual(
    build?.units.map((unit) => unit.refusal),
    ["not-upgrade", "not-upgrade"],
  );
  assert.equal(build?.bump, null);
  assert.equal(build?.summary, "Built sandtable-hello 0.1.0. bank-a and bank-b refused it: it is not a valid upgrade of the version already there.");
});

test("a change during a build is followed by exactly one more build with every changed file", async (t) => {
  const first = held(writesDar(BUILT));
  const s = await setup(t, { dpm: fakeDpm(first.step, writesDar(BUILT)) });
  await s.service.start(s.h.ctx);
  s.folders.emit(s.project, "src/Hello.daml");
  s.timers.flush();
  await first.started;
  assert.equal((await s.status()).dars[0]?.activity, "building");
  s.folders.emit(s.project, "src/A.daml");
  s.timers.flush();
  s.folders.emit(s.project, "src/B.daml");
  s.timers.flush();
  assert.equal((await s.status()).dars[0]?.pending, true);
  first.release();
  await s.service.settled();
  const builds = (await s.status()).builds;
  assert.equal(s.dpm.calls.length, 2);
  assert.deepEqual(
    builds.map((build) => build.trigger),
    [
      { kind: "change", files: ["src/A.daml", "src/B.daml"], more: 0 },
      { kind: "change", files: ["src/Hello.daml"], more: 0 },
    ],
  );
  assert.equal((await s.status()).dars[0]?.pending, false);
});

test("turning watch mode off stops watching and stops a running build, which uploads nothing", async (t) => {
  const build = held(writesDar(BUILT));
  const s = await setup(t, { dpm: fakeDpm(build.step) });
  await s.service.start(s.h.ctx);
  s.folders.emit(s.project, "src/Hello.daml");
  s.timers.flush();
  await build.started;
  const stopped = await s.service.stop(s.h.ctx);
  assert.equal(stopped.on, false);
  assert.deepEqual(s.folders.open(), []);
  assert.equal(stopped.builds[0]?.outcome, "cancelled");
  assert.deepEqual(await readFile(join(s.dir, DAR)), s.original);
  assert.ok(!s.h.nodes["bank-a"]!.calls.includes("uploadDar"));
  // Changes after it stopped do nothing.
  s.folders.emit(s.project, "src/Hello.daml");
  assert.equal(s.timers.pending(), 0);
});

test("build now needs watch mode on, and builds on request", async (t) => {
  const s = await setup(t);
  await assert.rejects(s.service.build(s.h.ctx, undefined), /Watch mode is off/);
  await s.service.start(s.h.ctx);
  await assert.rejects(s.service.build(s.h.ctx, "./other.dar"), (error: unknown) => error instanceof DeployError && error.code === "not-found");
  await s.service.build(s.h.ctx, "daml/sandtable-hello-0.1.0.dar");
  await s.service.settled();
  assert.deepEqual((await s.status()).builds[0]?.trigger, { kind: "request" });
});

test("a DAR the spec no longer names is built and not uploaded, and the changed spec is noted", async (t) => {
  const s = await setup(t);
  await s.service.start(s.h.ctx);
  s.h.spec = specOf();
  await s.change("src/Hello.daml");
  const status = await s.status();
  assert.equal(status.builds[0]?.outcome, "no-validators");
  assert.match(status.notes.join(" "), /seed DARs changed since watch mode was turned on/);
  assert.ok(!s.h.nodes["bank-a"]!.calls.includes("uploadDar"));
});

test("the history keeps the newest builds only", async (t) => {
  const s = await setup(t);
  await s.service.start(s.h.ctx);
  for (let i = 0; i < WATCH_HISTORY_LIMIT + 2; i++) await s.change(`src/M${i}.daml`);
  const builds = (await s.status()).builds;
  assert.equal(builds.length, WATCH_HISTORY_LIMIT);
  assert.deepEqual(builds[0]?.trigger, { kind: "change", files: [`src/M${WATCH_HISTORY_LIMIT + 1}.daml`], more: 0 });
});

test("a folder that can no longer be watched is reported", async (t) => {
  const s = await setup(t);
  await s.service.start(s.h.ctx);
  s.folders.fail(s.project, new Error("EMFILE: too many open files"));
  await s.service.settled();
  const status = await s.status();
  assert.match(status.dars[0]?.problem ?? "", /Watching its folder stopped: EMFILE/);
  assert.deepEqual(s.folders.open(), []);
});

test("the version bump works while watch mode is off, and says that nothing rebuilds", async (t) => {
  const s = await setup(t);
  assert.deepEqual(await s.service.bump(s.h.ctx, { dar: DAR }), { file: "./daml/daml.yaml", from: "0.1.0", to: "0.1.1", rebuilds: false });
  await assert.rejects(s.service.bump(s.h.ctx, { dar: "./nope.dar" }), (error: unknown) => error instanceof DeployError && error.code === "not-found");
});

test("the daemon's stop ends watch mode and waits for a running build", async (t) => {
  const build = held(writesDar(BUILT));
  const s = await setup(t, { dpm: fakeDpm(build.step) });
  const daemon = new AbortController();
  const { stopped } = s.service.run(s.h.ctx, daemon.signal);
  await s.service.start(s.h.ctx);
  s.folders.emit(s.project, "src/Hello.daml");
  s.timers.flush();
  await build.started;
  daemon.abort();
  await stopped;
  assert.equal(s.service.on, false);
  assert.equal((await s.status()).builds[0]?.outcome, "cancelled");
});

test("with the real dpm: a change to a copy of examples/hello builds it and uploads it", { timeout: 300_000 }, async (t) => {
  const dpm = await findDpm();
  if (dpm === null) {
    t.skip("dpm is not installed");
    return;
  }
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  const project = await copyExampleDaml("hello", dir);
  const h = harness({ spec: helloSpec() });
  const folders = fakeFolders();
  const timers = manualTimers();
  const service = new WatchService(memoryDeps(dir), { watchFolder: folders.watchFolder, timers });
  await service.start(h.ctx);
  // The model gains a comment: the package is the same Daml, and dpm builds it as before.
  await writeFile(join(project, "src", "Hello.daml"), `${await readFile(join(project, "src", "Hello.daml"), "utf8")}\n-- changed by a test\n`);
  folders.emit(project, "src/Hello.daml");
  timers.flush();
  await service.settled();
  const [build] = (await service.status(h.ctx)).builds;
  assert.equal(build?.outcome, "uploaded", `${build?.summary}\n${build?.output ?? ""}`);
  assert.equal(build?.mainPackage?.name, "sandtable-hello");
  assert.equal(build?.mainPackage?.version, "0.1.0");
  assert.match(build?.mainPackage?.packageId ?? "", /^[0-9a-f]{64}$/);
  assert.equal(build?.sha256?.length, 64);
  await service.stop(h.ctx);
});

test("two requests to turn watch mode on at once watch each folder once", async (t) => {
  const s = await setup(t);
  const [first, second] = await Promise.all([s.service.start(s.h.ctx), s.service.start(s.h.ctx)]);
  assert.equal(first.on && second.on, true);
  assert.deepEqual(s.folders.open(), [s.project]);
  await Promise.all([s.service.stop(s.h.ctx), s.service.stop(s.h.ctx)]);
  assert.deepEqual(s.folders.open(), []);
});
