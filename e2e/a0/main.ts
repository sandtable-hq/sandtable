// npm run a0: phase A0 of PLAN.md section 18 in one command. It checks the machine, changing nothing, says
// what it will do and asks, then runs the experiments of e2e/experiments/catalog.ts on the shared
// qual-a0 network and every qualification suite under e2e/, one step at a time, each in its own child
// process, and writes one report the maintainer hands back: .sandtable/a0/<run id>/report.md.
//
//   npm run a0 -- [--list] [--preflight] [--dry-run] [--only <ids>] [--skip <ids>] [--resume] [--yes]
//                 [--restart-docker] [--ten-validators] [--keep] [--force]
//
// See docs/site/contributing/live-checks.md and e2e/README.md, "Phase A0 in one command".

import { execFile } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { readFile, stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { StackManifestSchema } from "@sandtable/model";
import { probeLoopbackPort } from "@sandtable/runtime";
import { readFindings, redact } from "../harness/findings.ts";
import { qualificationPath, recordQualification, resolveStack, toolVersions, writeAtomically, type CommandRunner } from "../harness/record.ts";
import { EXPERIMENTS } from "../experiments/catalog.ts";
import { checkBefore, networkBytes, networkRunning } from "./between.ts";
import { runChild, stepArgs } from "./child.ts";
import { diskAdvice } from "./cleanup.ts";
import { baseEnv, hostEnv, qualEnv, shellQuote, stepEnv, type EnvContext } from "./env.ts";
import { processHosts } from "./hosts.ts";
import { effectiveFree, others, readContainers, readDisk, readDocker, readMemory, readQualVolumes } from "./machine.ts";
import { listText, planText } from "./plan.ts";
import {
  DISK_FLOOR_BYTES,
  diskEstimate,
  evaluate,
  gatherFacts,
  helloSdkOf,
  newestSdk,
  preflightLines,
  probeImageOf,
  tenValidatorsFit,
  type Facts,
  type PreflightInput,
} from "./preflight.ts";
import { helloDar, helloDarEntry, readPrepared } from "./prepared.ts";
import { decide, type Question } from "./prompt.ts";
import { sanitize, writeReport, type AttemptRecord, type MachineRecord, type NetworkRecord, type ReportData, type StepRecord } from "./report.ts";
import { acquireLock, createRunFolder, latestRun, newRunId, pointLatest, readJson, runPaths, writeJson } from "./run-folder.ts";
import { pendingRecord, runSteps } from "./runner.ts";
import { parseIds, selectSteps } from "./select.ts";
import { HOSTS, buildSteps, networksOf, type NetworkDef, type Step } from "./steps.ts";
import { findVerifiedUpstream, upstreamCandidates } from "./upstream.ts";

const { values } = parseArgs({
  options: {
    list: { type: "boolean", default: false },
    preflight: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    only: { type: "string", multiple: true },
    skip: { type: "string", multiple: true },
    resume: { type: "boolean", default: false },
    yes: { type: "boolean", default: false },
    "restart-docker": { type: "boolean", default: false },
    "ten-validators": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    force: { type: "boolean", default: false },
    stack: { type: "string" },
    root: { type: "string" },
  },
});

const root = resolve(values.root ?? join(import.meta.dirname, "..", ".."));
const home = homedir();
const say = (...lines: string[]): void => {
  for (const line of lines.length === 0 ? [""] : lines) console.log(line);
};
// Resolves once what was written to stdout and stderr has left this process. process.exit drops
// whatever a pipe has not taken yet, which cut the --list output short when CI read it slowly, so
// every exit below waits for this first.
const flushed = (): Promise<void[]> =>
  Promise.all([process.stdout, process.stderr].map((stream) => new Promise<void>((resolve) => stream.write("", () => resolve()))));
const run: CommandRunner = (command, args) =>
  new Promise((done, fail) => {
    execFile(command, args, { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? fail(new Error(`${command} ${args.join(" ")}: ${stderr || error.message}`)) : done(stdout.trim()),
    );
  });

const flags = [
  ...(values.only ?? []).map((value) => `--only ${value}`),
  ...(values.skip ?? []).map((value) => `--skip ${value}`),
  ...(["resume", "yes", "restart-docker", "ten-validators", "keep", "force"] as const).filter((name) => values[name]).map((name) => `--${name}`),
];

const stackId = await resolveStack(root, values.stack);
const manifest = StackManifestSchema.parse(JSON.parse(await readFile(join(root, "stacks", `${stackId}.json`), "utf8")));
const exists = (path: string): boolean => existsSync(join(root, path));
let tenValidators = values["ten-validators"];
let catalog = buildSteps({ experiments: EXPERIMENTS, exists, tenValidators });

// Which steps: --resume continues the latest run's folder.
let runId: string | null = null;
let previous: ReportData | null = null;
let planned: string[] | null = null;
if (values.resume) {
  runId = await latestRun(root);
  if (runId === null) {
    console.error("There is no earlier run to resume. Start one with npm run a0.");
    await flushed();
    process.exit(2);
  }
  previous = await readJson<ReportData>(runPaths(root, runId).reportJson);
  planned = (await readJson<{ steps: string[] }>(runPaths(root, runId).plan))?.steps ?? null;
  if (previous === null || planned === null) {
    console.error(`The run ${runId} has no plan or report to resume from. Start a new one with npm run a0.`);
    await flushed();
    process.exit(2);
  }
}
const select = (steps: Step[]) =>
  selectSteps(steps, {
    only: parseIds(values.only),
    skip: parseIds(values.skip),
    resume:
      planned === null || previous === null
        ? null
        : { planned, passed: new Set(previous.steps.filter((step) => step.status === "passed").map((step) => step.id)) },
  });
let selection = select(catalog);
if (selection.problems.length > 0) {
  for (const problem of selection.problems) console.error(problem);
  await flushed();
  process.exit(2);
}

if (values.list) {
  for (const line of listText(values.only || values.skip ? selection.steps : catalog)) say(line);
  await flushed();
  process.exit(0);
}
if (selection.steps.length === 0) {
  say(values.resume ? `Every step of run ${runId ?? ""} passed: there is nothing to resume.` : "No step is selected.");
  await flushed();
  process.exit(0);
}

// Pre-flight: it changes nothing. One check runs a throwaway container to read Docker's free disk.
const helloSdk = await helloSdkOf(root);
const daemonDirs = [
  ...new Set([...networksOf(catalog), ...Object.values(HOSTS).map((host) => host.network)].map((network) => network.spec.split("/").slice(0, -1).join("/"))),
];
const upstream = (): Promise<string | null> => findVerifiedUpstream(manifest, upstreamCandidates(root, daemonDirs));
const diskDeps = {
  run,
  // Set once the checks know which stack images are here, so the checks between steps read Docker's
  // own free space too.
  probeImage: null as string | null,
  platform: process.platform,
  home,
  statfs: (path: string) => statfs(path),
  fileSize: async (path: string) => (await stat(path).catch(() => null))?.size ?? null,
};
const preflightInput = (steps: Step[]): PreflightInput => ({
  root,
  manifest,
  steps,
  restartDocker: values["restart-docker"],
  tenValidators,
  keep: values.keep,
  helloSdk,
});
const builtInRestart = [process.execPath, "--disable-warning=ExperimentalWarning", join(root, "e2e", "a0", "docker-restart.ts")].map(shellQuote).join(" ");
const gather = (steps: Step[]): Promise<Facts> =>
  gatherFacts(preflightInput(steps), {
    ...diskDeps,
    env: process.env,
    nodeVersion: process.versions.node,
    probe: probeLoopbackPort,
    findUpstream: upstream,
    readText: (path) => readFile(path, "utf8"),
    builtInRestart,
  });

say("Checking the machine. Nothing is changed; one throwaway container reads Docker's free disk.");
const facts = await gather(selection.steps);
diskDeps.probeImage = probeImageOf(facts.images);
if (tenValidators && !tenValidatorsFit(facts)) {
  tenValidators = false;
  catalog = buildSteps({ experiments: EXPERIMENTS, exists, tenValidators });
  selection = select(catalog);
}
// Judged with the flags as given, so a dropped --ten-validators is said.
const checks = evaluate(facts, { ...preflightInput(selection.steps), tenValidators: values["ten-validators"] });
for (const line of preflightLines(checks)) say(sanitize(line, root, home));
const free = effectiveFree(facts.disk);
if (checks.some((check) => check.id === "disk" && check.level !== "ok")) {
  for (const line of diskAdvice({
    freeBytes: free,
    floorBytes: DISK_FLOOR_BYTES,
    df: facts.disk.df,
    volumes: facts.volumes,
    networks: networksOf(selection.steps),
    next: null,
    addsBytes: diskEstimate(facts, selection.steps).bytes,
    then: "Then start it again.",
  }))
    say(`  ${line}`);
}
const blocking = checks.filter((check) => check.level === "blocking");
const warnings = checks.filter((check) => check.level === "warn");
if (values.preflight) {
  say(
    blocking.length > 0
      ? "Blocking problems: nothing can run until they are fixed."
      : warnings.length > 0
        ? "Warnings: npm run a0 starts only with --force."
        : "Ready.",
  );
  await flushed();
  process.exit(blocking.length > 0 ? 1 : 0);
}
// The plan, and the questions.
const others0 = facts.containers !== null && facts.memory !== null ? others(facts.containers, facts.memory) : null;
const estimate = diskEstimate(facts, selection.steps);
const hasData = (network: string): boolean => (facts.volumes ?? []).some((volume) => volume.name.startsWith(`st-${network}_`));
const planLines = planText({
  steps: selection.steps,
  added: selection.added,
  resume: values.resume,
  keep: values.keep,
  restartDocker: values["restart-docker"] && facts.restart !== null,
  facts: {
    dockerMiB: facts.docker.memTotalBytes === null ? null : facts.docker.memTotalBytes / 1024 ** 2,
    others: others0 === null ? null : { count: others0.count, bytes: others0.memoryBytes },
    freeBytes: free,
    floorBytes: DISK_FLOOR_BYTES,
    addsBytes: estimate.bytes,
    newNetworks: estimate.newNetworks,
    imagesToPull: estimate.imagesToPull,
    hasData,
  },
});
if (values["dry-run"]) {
  say("", ...planLines, "");
  say(
    blocking.length > 0
      ? "Dry run: nothing was asked or run. It would not start: fix the blocking problems first."
      : warnings.length > 0 && !values.force
        ? "Dry run: nothing was asked or run. It would start only with --force, because of the warnings."
        : "Dry run: nothing was asked or run.",
  );
  await flushed();
  process.exit(blocking.length > 0 ? 1 : 0);
}

// Only one run drives Docker at a time.
const lock = await acquireLock(root);
if ("heldBy" in lock) {
  console.error(`Another npm run a0 is running (process ${lock.heldBy}). Wait for it, or stop it with Ctrl-C in its terminal.`);
  await flushed();
  process.exit(1);
}
process.once("exit", () => lock.release());

if (blocking.length > 0) {
  say("", "Nothing ran: fix the blocking problems above first. --force does not start past them.");
  await flushed();
  process.exit(1);
}
if (warnings.length > 0 && !values.force) {
  say("", `Nothing ran: preflight has ${warnings.length} warning${warnings.length === 1 ? "" : "s"}. Fix them, or start anyway with --force.`);
  await flushed();
  process.exit(1);
}

say("", ...planLines, "");

const questions: Question[] = [];
const stackSdk = manifest.damlSdk;
const newest = newestSdk(facts.dpm.installed);
let sdk = facts.dpm.installed.includes(stackSdk) ? stackSdk : "";
if (selection.steps.some((step) => step.id === "prepare") && sdk === "" && newest !== null)
  questions.push({
    id: "sdk",
    text: `dpm has no Daml SDK ${stackSdk}, the stack's. Build the privacy DAR with ${newest}, the newest it has? (Installing ${stackSdk} instead is a download you run yourself: dpm install ${stackSdk}.)`,
    disruptive: false,
  });
// A download an experiment makes only when allowed: asked here unless the shell already allows it.
const allowable = selection.steps.flatMap((step) =>
  step.downloads.filter((download) => download.allowedBy !== undefined).map((download) => ({ step, download, variable: download.allowedBy ?? "" })),
);
const allowed = allowable.filter(({ variable }) => process.env[variable] === "1").map(({ variable }) => variable);
for (const { step, download, variable } of allowable) {
  if (allowed.includes(variable) || questions.some((question) => question.id === `allow:${variable}`)) continue;
  questions.push({
    id: `allow:${variable}`,
    text: `${step.id.toUpperCase()} downloads ${download.what}${download.approxMB === null ? "" : `, about ${download.approxMB} MB`}. Allow it? Without it, ${step.id.toUpperCase()} answers only what needs no download.`,
    disruptive: false,
  });
}
if (selection.steps.some((step) => step.id === "recovery") && values["restart-docker"] && facts.restart !== null)
  questions.push({
    id: "docker-restart",
    text: `Restart Docker during the recovery suite's last test? It stops every container on this machine, Sandtable's or not${others0 && others0.count > 0 ? ` (${others0.count} others run now)` : ""}; those with a restart policy start again, the others stay stopped until you start them.`,
    disruptive: true,
  });
const decision = await decide(
  { input: process.stdin, output: process.stdout, interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY) },
  questions,
  selection.steps.length,
  values.yes,
);
if (decision.refused) {
  say(decision.refused);
  await flushed();
  process.exit(1);
}
if (!decision.run) {
  say("Nothing ran.");
  await flushed();
  process.exit(0);
}
if (decision.answers["sdk"]) sdk = newest ?? "";
for (const [question, yes] of Object.entries(decision.answers)) if (yes && question.startsWith("allow:")) allowed.push(question.slice("allow:".length));
const dockerRestart = decision.answers["docker-restart"] && facts.restart?.command ? facts.restart.command : null;

// The run folder.
const id = runId ?? newRunId();
const paths = await createRunFolder(root, id);
await pointLatest(root, id);
// Every step of the run, in catalog order: what it planned first, and what a resume added.
const inPlan = new Set([...(planned ?? []), ...selection.steps.map((step) => step.id)]);
const planSteps = [
  ...catalog.map((step) => step.id).filter((stepId) => inPlan.has(stepId)),
  ...[...inPlan].filter((stepId) => !catalog.some((step) => step.id === stepId)),
];
await writeJson(paths.plan, { runId: id, stack: stackId, steps: planSteps, createdAt: new Date().toISOString() });
const runLog = createWriteStream(join(paths.logs, "run.log"), { flags: "a", mode: 0o600 });
const out = (line: string): void => {
  const clean = sanitize(line, root, home);
  console.log(clean);
  runLog.write(`${clean}\n`);
};

const machineNow = async (): Promise<MachineRecord> => {
  const docker = await readDocker(run);
  const containers = docker.reachable ? await readContainers(run) : null;
  const memory = docker.reachable ? await readMemory(run) : null;
  const disk = await readDisk(diskDeps, docker.rootDir, root);
  const other = containers !== null && memory !== null ? others(containers, memory) : null;
  return { dockerMemBytes: docker.memTotalBytes, cpus: docker.cpus, others: other, freeBytes: effectiveFree(disk), dockerUsedBytes: disk.dockerUsedBytes };
};
const attempt: AttemptRecord = {
  startedAt: new Date().toISOString(),
  finishedAt: null,
  resumed: values.resume,
  flags,
  answers: decision.answers,
  checks,
  before: {
    dockerMemBytes: facts.docker.memTotalBytes,
    cpus: facts.docker.cpus,
    others: others0,
    freeBytes: free,
    dockerUsedBytes: facts.disk.dockerUsedBytes,
  },
  after: null,
  stopped: null,
};
const attempts = [...(previous?.attempts ?? []), attempt];
const records = new Map<string, StepRecord>();
for (const stepId of planSteps) {
  const step = catalog.find((entry) => entry.id === stepId);
  const earlier = previous?.steps.find((entry) => entry.id === stepId);
  if (earlier) records.set(stepId, earlier);
  else if (step) records.set(stepId, pendingRecord(step));
}
for (const step of selection.steps) if (!records.has(step.id)) records.set(step.id, pendingRecord(step));

let tools: Record<string, string> = await toolVersions(root, run);
const commit = await run("git", ["rev-parse", "--short", "HEAD"]).catch(() => "");
const dirty = commit ? await run("git", ["status", "--porcelain"]).catch(() => "") : "";
if (commit) tools["commit"] = `${commit}${dirty ? " with uncommitted changes" : ""}`;

const planNetworks = (): NetworkDef[] =>
  networksOf(planSteps.map((stepId) => catalog.find((step) => step.id === stepId)).filter((step): step is Step => step !== undefined));
const measureNetworks = async (): Promise<NetworkRecord[]> => {
  const containers = await readContainers(run, { sizes: true });
  const volumes = await readQualVolumes(run);
  return planNetworks().map((network) => {
    const project = `st-${network.name}`;
    const mine = (containers ?? []).filter((container) => container.project === project);
    return {
      name: network.name,
      portBase: network.portBase,
      spec: network.spec,
      suite: network.suite,
      running: mine.filter((container) => container.running).length,
      stopped: mine.filter((container) => !container.running).length,
      volumesBytes:
        volumes === null ? null : volumes.filter((volume) => volume.name.startsWith(`${project}_`)).reduce((sum, volume) => sum + (volume.bytes ?? 0), 0),
      containersBytes: containers === null ? null : mine.reduce((sum, container) => sum + (container.sizeBytes ?? 0), 0),
    };
  });
};
const save = async (stopped: string | null): Promise<void> => {
  attempt.stopped = stopped;
  const found = await readFindings(paths.findings);
  const data: ReportData = {
    runId: id,
    stack: { id: manifest.id, splice: manifest.splice, canton: manifest.canton, damlSdk: manifest.damlSdk },
    tools,
    attempts,
    steps: planSteps.map((stepId) => records.get(stepId)).filter((record): record is StepRecord => record !== undefined),
    prepared: await readPrepared(paths.dir),
    findings: [...found.findings.entries()].map(([experiment, list]) => ({
      experiment,
      title: EXPERIMENTS.find((entry) => entry.id === experiment)?.title ?? "",
      findings: list,
    })),
    unreadableFindings: found.unreadable,
    networks: await measureNetworks().catch(() => []),
    paths: { reportMd: relative(root, paths.reportMd), findings: relative(root, paths.findings) },
  };
  await writeReport(paths, data, root, home);
};

const envContext: EnvContext = {
  root,
  stack: stackId,
  runDir: paths.dir,
  findingsDir: paths.findings,
  keep: values.keep,
  parent: process.env,
  node: process.execPath,
  sdk,
  allowed,
  tenValidators,
  dockerRestart,
  helloSdk: { version: helloSdk, installed: helloSdk !== null && facts.dpm.installed.includes(helloSdk) },
  helloDar: await helloDar(root),
  helloDarEntry: await helloDarEntry(root),
  daemonDirs,
  experiments: EXPERIMENTS,
  upstream: async () => {
    const prepared = await readPrepared(paths.dir);
    if (prepared?.upstream) return join(root, prepared.upstream);
    return upstream();
  },
  prepared: () => readPrepared(paths.dir),
};

// Ctrl-C: the first stops the current step and the run; a second leaves networks as they are. npm
// forwards the terminal's Ctrl-C too, so a second signal within a moment is the same press.
const first = new AbortController();
const hard = new AbortController();
let firstAt = 0;
const onSignal = (): void => {
  const now = Date.now();
  if (!first.signal.aborted) {
    firstAt = now;
    first.abort();
    out("");
    out("Stopping: the current step is ended, then its network is stopped keeping its data. Press Ctrl-C again to leave everything as it is.");
    return;
  }
  if (now - firstAt < 1500 || hard.signal.aborted) return;
  hard.abort();
  out("Leaving the networks as they are.");
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, onSignal);

const touched = new Set<string>();
const childEnv = (network: NetworkDef): NodeJS.ProcessEnv => ({
  ...baseEnv(process.env),
  ...qualEnv(envContext, network.suite, false),
  SANDTABLE_A0_STOP_SPEC: network.spec,
  SANDTABLE_A0_STOP_SUITE: network.suite,
});
const stopNetwork = async (network: NetworkDef, signal: AbortSignal): Promise<string | null> => {
  const outcome = await runChild({
    cwd: root,
    args: stepArgs([join(root, "e2e", "a0", "steps", "stop-network.step.ts")]),
    env: childEnv(network),
    logFile: join(paths.logs, `stop-${network.name}.log`),
    signal,
  });
  if (outcome.result?.passed) return null;
  return `${network.name} could not be stopped${outcome.interrupted ? " (Ctrl-C)" : ""}: see ${relative(root, join(paths.logs, `stop-${network.name}.log`))}`;
};

say(`Run ${id}. Its folder: ${relative(root, paths.dir)}`);
const outcome = await runSteps({
  root,
  logsDir: paths.logs,
  steps: selection.steps,
  records,
  out,
  envFor: (step, host) => stepEnv(envContext, step, host),
  hostEnv: (hostId) => hostEnv(envContext, hostId),
  hosts: processHosts(root),
  runStep: (step, env, logFile, signal, onTest) => {
    if (step.network) touched.add(step.network.name);
    return runChild({ cwd: root, args: stepArgs(step.files.map((file) => join(root, file))), env, logFile, signal, onTest, timeoutMs: stepTimeout(step) });
  },
  check: (step) =>
    checkBefore(step, {
      ...diskDeps,
      root,
      keep: values.keep,
      touched,
      networks: planNetworks(),
      stopNetwork: (network) => stopNetwork(network, hard.signal),
      out,
    }),
  running: (network) => networkRunning(run, network),
  networkBytes: async (network) => {
    const bytes = await networkBytes(run, network);
    return bytes.volumes === null && bytes.containers === null ? null : (bytes.volumes ?? 0) + (bytes.containers ?? 0);
  },
  stopNetwork,
  record: async (step, result, startedAt, finishedAt) => {
    tools = { ...(await toolVersions(root, run)), ...(tools["commit"] ? { commit: tools["commit"] } : {}) };
    const stamp = startedAt.toISOString().replace(/[:.]/g, "-");
    const reportPath = join(root, ".sandtable", "qualification", "reports", `${step.id}-${stamp}.json`);
    const { commit: _commit, ...recordedTools } = tools;
    await writeAtomically(
      reportPath,
      `${JSON.stringify({ suite: step.id, stack: stackId, passed: result.passed, startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), tools: recordedTools, counts: result.counts, tests: result.tests, run: id }, null, 2)}\n`,
    );
    let recorded = false;
    if (step.capability !== null && result.counts.tests > 0) {
      await recordQualification(qualificationPath(root, stackId), stackId, step.capability, {
        passed: result.passed,
        at: finishedAt.toISOString(),
        tools: recordedTools,
        report: relative(root, reportPath),
      });
      recorded = true;
      out(`  recorded ${step.capability} in ${relative(root, qualificationPath(root, stackId))}`);
    }
    return { report: relative(root, reportPath), recorded };
  },
  save,
  keep: values.keep,
  signal: first.signal,
  hard: hard.signal,
  timeoutMs: stepTimeout,
});

attempt.finishedAt = new Date().toISOString();
attempt.after = await machineNow().catch(() => null);
await save(outcome.stopped);
runLog.end();

const final = [...records.values()].filter((record) => planSteps.includes(record.id));
const passedCount = final.filter((record) => record.status === "passed").length;
say("");
if (outcome.stopped) say(`The run stopped before its last step: ${redact(outcome.stopped)}`);
say(`${passedCount} of ${final.length} steps passed. Report: ${relative(root, paths.reportMd)}`);
if (passedCount < final.length) say("To run again what did not pass, into the same folder: npm run a0 -- --resume");
say(`Give ${relative(root, paths.reportMd)} to the agent.`);
process.exitCode = outcome.interrupted ? 130 : passedCount === final.length ? 0 : 1;

function stepTimeout(step: Step): number {
  return Math.max(30, step.minutes * 3) * 60_000;
}
