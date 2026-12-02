import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { recordFinding } from "../harness/findings.ts";
import { readFindings } from "../harness/findings.ts";
import { runChild, stepArgs, type ChildOutcome } from "./child.ts";
import { baseEnv } from "./env.ts";
import type { HostManager } from "./hosts.ts";
import { renderMarkdown, writeReport, type ReportData, type StepRecord } from "./report.ts";
import { createRunFolder, latestRun, newRunId, pointLatest, readJson, runPaths, type RunPaths } from "./run-folder.ts";
import { pendingRecord, runSteps, type RunnerDeps } from "./runner.ts";
import { NETWORKS, type HostId, type NetworkDef, type Step } from "./steps.ts";

// A token-shaped string, which must never reach a log, the report, or the terminal.
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhbGljZSJ9.c2lnbmF0dXJlc2ln";

const FILES: Record<string, string> = {
  "pass.qual.ts": `import { test } from "node:test";
test("one", () => { console.log("E13: reconnected after 30 s"); });
test("two", (t) => { t.diagnostic("read-as applied after 812 ms, token ${JWT}"); });
`,
  "fail.qual.ts": `import { test } from "node:test";
test("breaks", () => { throw new Error("the node said no to Bearer ${JWT}"); });
test("holds", () => {});
`,
  "skip.qual.ts": `import { test } from "node:test";
test("runs", () => {});
test("needs docker", { skip: "no docker here" }, () => {});
`,
  "slow.qual.ts": `import { test } from "node:test";
import { writeFileSync } from "node:fs";
test("waits", async () => {
  writeFileSync(new URL("./slow.started", import.meta.url), String(process.pid));
  await new Promise((resolve) => setTimeout(resolve, 60_000));
});
`,
};

async function workspace(t: TestContext): Promise<{ root: string; paths: RunPaths; id: string }> {
  const root = await mkdtemp(join(tmpdir(), "sandtable-a0-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(FILES)) await writeFile(join(root, name), text);
  const id = newRunId(new Date("2026-12-01T20:15:00Z"));
  return { root, paths: await createRunFolder(root, id), id };
}

function fakeStep(id: string, file: string | null, fields: Partial<Step> = {}): Step {
  return {
    id,
    kind: "suite",
    title: `Step ${id}`,
    proves: "something",
    files: file ? [file] : [],
    suite: id,
    capability: null,
    minutes: 1,
    memoryMiB: 0,
    network: null,
    host: null,
    downloads: [],
    env: [],
    needs: [],
    disruptive: null,
    requires: [],
    rerun: null,
    missing: null,
    ...fields,
  };
}

interface Harness {
  deps: RunnerDeps;
  lines: string[];
  events: string[];
  first: AbortController;
  hard: AbortController;
  report(): ReportData;
}

function harness(
  root: string,
  paths: RunPaths,
  id: string,
  steps: Step[],
  options: {
    check?: (step: Step) => string | null;
    failHost?: boolean;
    slowHost?: boolean;
    records?: Map<string, StepRecord>;
    // Replaces the child process, for outcomes a real one would take minutes to reach.
    child?: (step: Step) => ChildOutcome;
  } = {},
): Harness {
  const lines: string[] = [];
  const events: string[] = [];
  const first = new AbortController();
  const hard = new AbortController();
  const records = options.records ?? new Map(steps.map((step) => [step.id, pendingRecord(step)]));
  const held = new Set<HostId>();
  const hosts: HostManager = {
    async open(host, open) {
      events.push(`open ${host}`);
      if (options.failHost) throw new Error("the SV did not start");
      if (options.slowHost) {
        await new Promise((resolve) => open.signal?.addEventListener("abort", resolve, { once: true }));
        throw new Error(`starting ${host} was stopped by Ctrl-C`);
      }
      held.add(host);
      return { id: host, network: host, url: "http://127.0.0.1:1", token: JWT, projectDir: null };
    },
    async close(host) {
      events.push(`close ${host}`);
      held.delete(host);
      return null;
    },
    held: () => [...held],
    async kill() {
      events.push("kill hosts");
      held.clear();
    },
  };
  const report = (): ReportData => ({
    runId: id,
    stack: { id: "alpha", splice: "7.7.7", canton: "8.8.8", damlSdk: "9.3.0" },
    tools: { node: process.versions.node, docker: "29.7.2", compose: "5.3.1", sandtable: "0.0.0" },
    attempts: [],
    steps: steps.map((step) => records.get(step.id)).filter((record): record is StepRecord => record !== undefined),
    prepared: null,
    findings: [],
    unreadableFindings: 0,
    networks: [],
    paths: { reportMd: "report.md", findings: "findings" },
  });
  const deps: RunnerDeps = {
    root,
    logsDir: paths.logs,
    steps,
    records,
    out: (line) => lines.push(line),
    envFor: async (step, host) => ({
      env: { ...baseEnv(process.env), ...(host ? { SANDTABLE_TOKEN: host.token } : {}) },
      problem: step.id === "needs-dar" ? "there is no privacy DAR" : null,
    }),
    hostEnv: () => baseEnv(process.env),
    hosts,
    runStep: async (step, env, logFile, signal, onTest) =>
      options.child
        ? options.child(step)
        : runChild({ cwd: root, args: stepArgs(step.files.map((file) => join(root, file))), env, logFile, signal, onTest, graceMs: 2000 }),
    check: async (step) => options.check?.(step) ?? null,
    running: async (network) => {
      events.push(`running? ${network.name}`);
      return true;
    },
    networkBytes: async () => 123 * 1024 ** 2,
    stopNetwork: async (network: NetworkDef) => {
      events.push(`stop ${network.name}`);
      return null;
    },
    record: async (step, run) => ({ report: `reports/${step.id}.json`, recorded: run.counts.tests > 0 && step.capability !== null }),
    save: async () => writeReport(paths, report(), root),
    keep: false,
    signal: first.signal,
    hard: hard.signal,
    timeoutMs: () => 60_000,
  };
  return { deps, lines, events, first, hard, report };
}

test("steps run in child processes into the run folder: results, logs, notes, and a report without tokens", async (t) => {
  const { root, paths, id } = await workspace(t);
  const steps = [
    fakeStep("good", "pass.qual.ts", { capability: "lifecycle", network: NETWORKS.perm }),
    fakeStep("bad", "fail.qual.ts"),
    fakeStep("skips", "skip.qual.ts"),
    fakeStep("needs-dar", "pass.qual.ts"),
    fakeStep("unwritten", "nothing.qual.ts", { missing: "nothing.qual.ts is not written yet" }),
  ];
  const run = harness(root, paths, id, steps);
  const outcome = await runSteps(run.deps);
  assert.deepEqual(outcome, { stopped: null, interrupted: false });

  const status = Object.fromEntries([...run.deps.records.values()].map((record) => [record.id, record.status]));
  assert.deepEqual(status, { good: "passed", bad: "failed", skips: "failed", "needs-dar": "not-run", unwritten: "not-run" });
  const good = run.deps.records.get("good");
  assert.deepEqual(good?.counts, { tests: 2, passed: 2, failed: 0, cancelled: 0, skipped: 0, todo: 0 });
  assert.equal(good?.recorded, true);
  assert.ok(good?.notes.includes("E13: reconnected after 30 s"), JSON.stringify(good?.notes));
  assert.ok(good?.notes.some((note) => note.startsWith("read-as applied after 812 ms, token <token>")));
  const bad = run.deps.records.get("bad");
  assert.equal(bad?.tests.find((test) => test.name === "breaks")?.detail, "the node said no to Bearer <token>");
  assert.equal(run.deps.records.get("skips")?.tests.find((test) => test.status === "skipped")?.detail, "no docker here");
  assert.equal(run.deps.records.get("needs-dar")?.reason, "there is no privacy DAR");

  // The terminal: a line per finished test, and one per step.
  assert.ok(run.lines.includes("[1/5] good: Step good. About 1 min, on qual-perm (port base 33000)"), run.lines.join("\n"));
  assert.ok(run.lines.some((line) => /^ {2}passed +one \(\d+ s\)$/.test(line)));
  assert.ok(run.lines.some((line) => /^good: passed in \d+ s \(2 passed, 0 failed, 0 skipped\)\.$/.test(line)));
  assert.ok(run.lines.some((line) => /^bad: not passed in \d+ s \(1 passed, 1 failed, 0 skipped\)\. Log: \.sandtable\/a0\/[\d-]+\/logs\/bad\.log$/.test(line)));
  assert.ok(run.lines.includes("  qual-perm holds 123 MiB on disk"));
  assert.ok(run.lines.includes("[4/5] needs-dar: not run: there is no privacy DAR"));
  assert.ok(run.events.includes("stop qual-perm"), "a network left running after its step is stopped, keeping its data");

  // The run folder: owner-only, a log per step that ran, and the report.
  assert.equal((await stat(paths.dir)).mode & 0o777, 0o700);
  assert.deepEqual((await readdir(paths.logs)).sort(), ["bad.log", "good.log", "skips.log"]);
  const log = await readFile(join(paths.logs, "good.log"), "utf8");
  assert.match(log, /^# good, attempt 1, started /);
  assert.match(log, /\| E13: reconnected after 30 s/);
  assert.equal((await stat(join(paths.logs, "good.log"))).mode & 0o777, 0o600);
  const markdown = await readFile(paths.reportMd, "utf8");
  const json = await readFile(paths.reportJson, "utf8");
  for (const text of [markdown, json, log, await readFile(join(paths.logs, "bad.log"), "utf8"), run.lines.join("\n")]) {
    assert.ok(!text.includes("eyJ"), "no token");
    assert.ok(!text.includes(root), "no absolute path of the repository");
  }
  assert.match(markdown, /\| good \| passed \| 2 passed, 0 failed, 0 skipped \|/);
  assert.match(markdown, /### bad: not passed\n\n- failed \*\*breaks\*\*: the node said no to Bearer <token>/);
  assert.match(markdown, /### needs-dar: not run\n\nthere is no privacy DAR/);
  assert.match(markdown, /```text\nE13: reconnected after 30 s/);
  assert.match(markdown, /Give this file, `report\.md`, to the agent/);
  assert.equal((await stat(paths.reportMd)).mode & 0o777, 0o600);
});

test("a step stopped at its time limit, or ended without a result, says which tests had finished", async (t) => {
  const { root, paths, id } = await workspace(t);
  const finished = (count: number, failed = 0): ChildOutcome["finished"] =>
    Array.from({ length: count }, (_, index) => ({
      name: `question ${index + 1}`,
      file: "",
      status: index < failed ? "failed" : "passed",
      durationMs: 1000,
      detail: null,
    }));
  const steps = [
    fakeStep("e15", "pass.qual.ts", { kind: "experiment", network: NETWORKS.a0 }),
    fakeStep("stuck", "pass.qual.ts"),
    fakeStep("crashed", "pass.qual.ts"),
  ];
  const outcomes: Record<string, ChildOutcome> = {
    // E15's first live run: every question answered, then the process did not exit.
    e15: { result: null, interrupted: false, timedOut: true, exitCode: null, finished: finished(14), output: "" },
    stuck: { result: null, interrupted: false, timedOut: true, exitCode: null, finished: [], output: "" },
    crashed: { result: null, interrupted: false, timedOut: false, exitCode: 1, finished: finished(2, 1), output: "out of memory" },
  };
  const run = harness(root, paths, id, steps, { child: (step) => outcomes[step.id] as ChildOutcome });
  await runSteps(run.deps);

  const e15 = run.deps.records.get("e15");
  assert.equal(e15?.status, "failed", "a step that did not end is not passed: a test may not have finished");
  assert.deepEqual(e15?.counts, { tests: 14, passed: 14, failed: 0, cancelled: 0, skipped: 0, todo: 0 });
  assert.equal(
    e15?.reason,
    "It was stopped at its 1 min limit. 14 tests had finished: 14 passed, 0 failed, 0 skipped. Their findings are in the report. A test still running, or its process not exiting after the last one, held it up.",
  );
  assert.ok(
    run.lines.some((line) => line.startsWith("e15: not passed: It was stopped at its 1 min limit. 14 tests had finished")),
    run.lines.join("\n"),
  );
  assert.equal(run.deps.records.get("stuck")?.reason, "It was stopped at its 1 min limit. No test had finished.");
  assert.equal(run.deps.records.get("stuck")?.counts, null);
  assert.equal(
    run.deps.records.get("crashed")?.reason,
    "Its process ended with code 1 without a result. 2 tests had finished: 1 passed, 1 failed, 0 skipped. It printed: out of memory",
  );
  assert.match(await readFile(paths.reportMd, "utf8"), /\| e15 \| not passed \| 14 passed, 0 failed, 0 skipped \|/);
});

test("held networks open before their first step and close after their last, and a host that fails skips its steps", async (t) => {
  const { root, paths, id } = await workspace(t);
  const steps = [
    fakeStep("first", "pass.qual.ts", { host: "qual-a0", network: NETWORKS.a0 }),
    fakeStep("second", "pass.qual.ts", { host: "qual-a0", network: NETWORKS.a0 }),
    fakeStep("alone", "skip.qual.ts"),
  ];
  const run = harness(root, paths, id, steps);
  await runSteps(run.deps);
  assert.deepEqual(
    run.events.filter((event) => !event.startsWith("running?")),
    ["open qual-a0", "close qual-a0"],
  );
  assert.equal(run.deps.records.get("second")?.status, "passed");

  const broken = harness(root, paths, id, steps, { failHost: true });
  await runSteps(broken.deps);
  assert.equal(broken.events.filter((event) => event === "open qual-a0").length, 1, "a host that failed is not tried again");
  for (const stepId of ["first", "second"]) {
    assert.equal(broken.deps.records.get(stepId)?.status, "not-run");
    assert.match(
      broken.deps.records.get(stepId)?.reason ?? "",
      /^qual-a0 did not come up: the SV did not start\. Its log: \.sandtable\/a0\/[\d-]+\/logs\/host-qual-a0\.log$/,
    );
  }
  assert.equal(broken.deps.records.get("alone")?.status, "failed", "the others still run");
});

test("the run stops before a step the machine cannot take, and says why for every step left", async (t) => {
  const { root, paths, id } = await workspace(t);
  const steps = [fakeStep("one", "pass.qual.ts"), fakeStep("two", "pass.qual.ts"), fakeStep("three", "pass.qual.ts")];
  const run = harness(root, paths, id, steps, { check: (step) => (step.id === "two" ? "Docker does not answer" : null) });
  const outcome = await runSteps(run.deps);
  assert.equal(outcome.stopped, "Docker does not answer");
  assert.equal(run.deps.records.get("one")?.status, "passed");
  for (const stepId of ["two", "three"]) {
    assert.equal(run.deps.records.get(stepId)?.status, "not-run");
    assert.equal(run.deps.records.get(stepId)?.reason, "the run stopped before it: Docker does not answer");
  }
});

test("Ctrl-C stops the step's process group, stops its network keeping its data, and leaves a report to resume from", async (t) => {
  const { root, paths, id } = await workspace(t);
  await pointLatest(root, id);
  const steps = [
    fakeStep("before", "pass.qual.ts"),
    fakeStep("slow", "slow.qual.ts", { network: NETWORKS.life }),
    fakeStep("after", "pass.qual.ts", { host: "qual-net", network: NETWORKS.net }),
  ];
  const run = harness(root, paths, id, steps);
  const started = join(root, "slow.started");
  const watcher = (async () => {
    for (;;) {
      const pid = await readFile(started, "utf8").catch(() => "");
      if (pid !== "") {
        run.first.abort();
        return Number(pid);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  })();
  const outcome = await runSteps(run.deps);
  const pid = await watcher;
  assert.equal(outcome.interrupted, true);
  assert.equal(run.deps.records.get("before")?.status, "passed");
  assert.equal(run.deps.records.get("slow")?.status, "interrupted");
  assert.equal(run.deps.records.get("after")?.status, "not-run");
  assert.equal(run.deps.records.get("after")?.reason, "the run was stopped by Ctrl-C before it");
  assert.throws(() => process.kill(pid, 0), "the test process of the interrupted step is gone");
  assert.ok(run.events.includes("stop qual-life"), "its network is stopped, keeping its data");
  assert.ok(!run.events.includes("open qual-net"), "nothing new starts");
  const saved = await readJson<ReportData>(paths.reportJson);
  assert.equal(saved?.steps.find((step) => step.id === "slow")?.status, "interrupted");
  assert.equal(await latestRun(root), id);
  assert.match(await readFile(paths.reportMd, "utf8"), /To run again what did not pass, into this same folder: `npm run a0 -- --resume`/);

  // Resuming runs what did not pass, into the same records, and counts the attempt.
  const again = harness(
    root,
    paths,
    id,
    [steps[1]!, steps[2]!].map((step) => ({ ...step, files: ["pass.qual.ts"] })),
    { records: run.deps.records },
  );
  await runSteps(again.deps);
  assert.equal(again.deps.records.get("slow")?.status, "passed");
  assert.equal(again.deps.records.get("slow")?.attempts, 2);
  assert.equal(again.deps.records.get("before")?.attempts, 1, "what passed is kept as it was");
});

test("a second Ctrl-C leaves the networks as they are", async (t) => {
  const { root, paths, id } = await workspace(t);
  const steps = [fakeStep("slow", "slow.qual.ts", { network: NETWORKS.life, host: null })];
  const run = harness(root, paths, id, steps);
  const watcher = (async () => {
    while ((await readFile(join(root, "slow.started"), "utf8").catch(() => "")) === "") await new Promise((resolve) => setTimeout(resolve, 100));
    run.first.abort();
    run.hard.abort();
  })();
  await runSteps(run.deps);
  await watcher;
  assert.ok(!run.events.includes("stop qual-life"));
  assert.ok(run.lines.includes("Left qual-life as it is (second Ctrl-C)."));
});

test("findings an experiment records reach the report as a table, redacted", async (t) => {
  const { root, paths, id } = await workspace(t);
  await recordFinding(
    root,
    {
      experiment: "E15",
      question: "websocket-updates",
      asked: "Do WebSocket streams | pass the gateway?",
      answer: `Yes, with the subprotocol jwt.token.${JWT}, in 120 ms`,
      resolved: true,
      evidence: { status: 101 },
    },
    { SANDTABLE_QUAL_FINDINGS: paths.findings },
  );
  const found = await readFindings(paths.findings);
  const data: ReportData = {
    ...harness(root, paths, id, []).report(),
    findings: [...found.findings].map(([experiment, findings]) => ({ experiment, title: "Proxy", findings })),
  };
  const markdown = renderMarkdown(data);
  assert.match(
    markdown,
    /### E15: Proxy\n\n\| Question \| Answer \| Resolved \|\n\| --- \| --- \| --- \|\n\| websocket-updates: Do WebSocket streams \\\| pass the gateway\? \| Yes, with the subprotocol jwt\.token\.<token>, in 120 ms \| yes \|/,
  );
  assert.match(markdown, /\{"question":"websocket-updates","evidence":\{"status":101\}\}/);
  assert.ok(!markdown.includes("eyJ"));
  assert.deepEqual(runPaths(root, id).findings, paths.findings);
});

test("Ctrl-C while a held network is starting stops it, keeping its data", async (t) => {
  const { root, paths, id } = await workspace(t);
  const steps = [fakeStep("attached", "pass.qual.ts", { host: "qual-a0", network: NETWORKS.a0 }), fakeStep("later", "pass.qual.ts")];
  const run = harness(root, paths, id, steps, { slowHost: true });
  const running = runSteps(run.deps);
  while (!run.events.includes("open qual-a0")) await new Promise((resolve) => setTimeout(resolve, 10));
  run.first.abort();
  assert.equal((await running).interrupted, true);
  assert.equal(run.deps.records.get("attached")?.status, "interrupted");
  assert.equal(run.deps.records.get("attached")?.reason, "stopped by Ctrl-C while qual-a0 was starting");
  assert.equal(run.deps.records.get("later")?.status, "not-run");
  assert.ok(run.events.includes("stop qual-a0"));
});
