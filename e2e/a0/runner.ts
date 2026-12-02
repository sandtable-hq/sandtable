// Runs the selected steps one after another, each in its own child process (child.ts), and keeps the
// report up to date after every step, so a crash or Ctrl-C leaves a report of what ran. A step that
// fails does not stop the run; the run stops only when the machine is left in a state the next steps
// cannot use (Docker gone, the disk under its floor, memory held by a network that cannot be stopped),
// and says which. Ctrl-C stops the current step's process group, stops its network keeping its data
// (a second Ctrl-C skips that), closes the networks the runner holds, and writes the report.
//
// Everything that touches the machine comes in through RunnerDeps, so the order, the records, and
// the interruptions are tested with small test files and fakes.

import { writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { SuiteCounts, TestOutcome, TestStatus } from "../harness/run.ts";
import type { StepRun } from "./collect.ts";
import type { ChildOutcome } from "./child.ts";
import { duration, minutes, size } from "./format.ts";
import type { HostHandle, HostManager } from "./hosts.ts";
import type { StepRecord } from "./report.ts";
import { HOSTS, type HostId, type NetworkDef, type Step } from "./steps.ts";

export interface StepEnv {
  env: NodeJS.ProcessEnv;
  // Set when the step cannot run, with why: the runner records it as not run.
  problem: string | null;
}

export interface RunnerDeps {
  root: string;
  logsDir: string;
  // The steps of this attempt, in order.
  steps: readonly Step[];
  // Every step of the run, with what earlier attempts recorded.
  records: Map<string, StepRecord>;
  out(line: string): void;
  envFor(step: Step, host: HostHandle | null): Promise<StepEnv>;
  hostEnv(id: HostId): NodeJS.ProcessEnv;
  hosts: HostManager;
  runStep(step: Step, env: NodeJS.ProcessEnv, logFile: string, signal: AbortSignal, onTest: (line: string) => void): Promise<ChildOutcome>;
  // Before a step: null when it can go on, or why the run stops. It may stop this run's own networks
  // that are left running, which keeps their data.
  check(next: Step): Promise<string | null>;
  // Whether a network's containers run.
  running(network: NetworkDef): Promise<boolean>;
  // What a network holds on disk now, volumes and writable layers together.
  networkBytes(network: NetworkDef): Promise<number | null>;
  // Stops a network keeping its data. Says a problem, never throws.
  stopNetwork(network: NetworkDef, signal: AbortSignal): Promise<string | null>;
  // Writes the step's qualification report, and records a capability's result.
  record(step: Step, run: StepRun, startedAt: Date, finishedAt: Date): Promise<{ report: string | null; recorded: boolean }>;
  // Writes report.json and report.md as they are now.
  save(stopped: string | null): Promise<void>;
  keep: boolean;
  // The first Ctrl-C: stop the current step and stop running.
  signal: AbortSignal;
  // A second Ctrl-C: do not stop networks on the way out.
  hard: AbortSignal;
  timeoutMs(step: Step): number;
}

export interface RunOutcome {
  stopped: string | null;
  interrupted: boolean;
}

export function pendingRecord(step: Step): StepRecord {
  return {
    id: step.id,
    title: step.title,
    kind: step.kind,
    network: step.network?.name ?? null,
    portBase: step.network?.portBase ?? null,
    status: "pending",
    reason: null,
    attempts: 0,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    counts: null,
    tests: [],
    notes: [],
    log: null,
    report: null,
    recorded: false,
  };
}

const MAX_OUTPUT = 600;

const countsText = (counts: SuiteCounts): string => `${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`;

export function tally(tests: readonly TestOutcome[]): SuiteCounts {
  const count = (status: TestStatus): number => tests.filter((test) => test.status === status).length;
  return {
    tests: tests.length,
    passed: count("passed"),
    failed: count("failed"),
    cancelled: count("cancelled"),
    skipped: count("skipped"),
    todo: count("todo"),
  };
}

export async function runSteps(deps: RunnerDeps): Promise<RunOutcome> {
  const held = new Map<HostId, HostHandle>();
  const hostFailed = new Map<HostId, string>();
  let stopped: string | null = null;
  let interrupted = false;
  // The network an interrupted step, or a held network that was starting, may have left running.
  let leftRunning: NetworkDef | null = null;
  const rel = (path: string): string => relative(deps.root, path);
  const update = (step: Step, fields: Partial<StepRecord>): StepRecord => {
    const record = { ...(deps.records.get(step.id) ?? pendingRecord(step)), ...fields };
    deps.records.set(step.id, record);
    return record;
  };

  const closeHost = async (id: HostId): Promise<void> => {
    if (!held.has(id)) return;
    held.delete(id);
    const network = HOSTS[id].network.name;
    deps.out(deps.keep ? `  leaving ${network} running (--keep)` : `  stopping ${network}, keeping its data`);
    const problem = await deps.hosts.close(id, deps.hard);
    if (problem) deps.out(`  ${problem}`);
  };

  // This attempt's steps are not reached yet. What an earlier attempt found stays until they run.
  for (const step of deps.steps) update(step, { status: "pending", reason: null, startedAt: null, finishedAt: null });

  for (const [index, step] of deps.steps.entries()) {
    if (deps.signal.aborted) break;
    const attempts = (deps.records.get(step.id)?.attempts ?? 0) + 1;
    if (step.missing) {
      update(step, { status: "not-run", reason: step.missing, attempts });
      deps.out(`[${index + 1}/${deps.steps.length}] ${step.id}: not run: ${step.missing}`);
      continue;
    }
    // One network at a time: a host no longer needed is closed before anything else starts.
    for (const id of [...held.keys()]) if (id !== step.host) await closeHost(id);

    const blocked = await deps.check(step);
    if (blocked !== null) {
      stopped = blocked;
      break;
    }

    let host: HostHandle | null = null;
    if (step.host !== null) {
      const failed = hostFailed.get(step.host);
      if (failed) {
        update(step, { status: "not-run", reason: failed, attempts });
        deps.out(`[${index + 1}/${deps.steps.length}] ${step.id}: not run: ${failed}`);
        continue;
      }
      host = held.get(step.host) ?? null;
      if (host === null) {
        const network = HOSTS[step.host].network;
        deps.out(`  starting ${network.name} (port base ${network.portBase}) and holding it for the steps that attach to it`);
        try {
          host = await deps.hosts.open(step.host, {
            env: deps.hostEnv(step.host),
            logFile: join(deps.logsDir, `host-${network.name}.log`),
            signal: deps.signal,
          });
          held.set(step.host, host);
        } catch (error) {
          if (deps.signal.aborted) {
            interrupted = true;
            leftRunning = network;
            update(step, { status: "interrupted", reason: `stopped by Ctrl-C while ${network.name} was starting`, attempts });
            break;
          }
          const reason = `${network.name} did not come up: ${error instanceof Error ? error.message : String(error)}. Its log: ${rel(join(deps.logsDir, `host-${network.name}.log`))}`;
          hostFailed.set(step.host, reason);
          update(step, { status: "not-run", reason, attempts });
          deps.out(`[${index + 1}/${deps.steps.length}] ${step.id}: not run: ${reason}`);
          continue;
        }
      }
    }

    const { env, problem } = await deps.envFor(step, host);
    if (problem !== null) {
      update(step, { status: "not-run", reason: problem, attempts });
      deps.out(`[${index + 1}/${deps.steps.length}] ${step.id}: not run: ${problem}`);
      await deps.save(null);
      continue;
    }

    const logFile = join(deps.logsDir, `${step.id}.log`);
    const where = step.network ? `, on ${step.network.name} (port base ${step.network.portBase})` : "";
    deps.out(`[${index + 1}/${deps.steps.length}] ${step.id}: ${step.title}. About ${minutes(step.minutes)}${where}`);
    const names = Object.keys(env)
      .filter((name) => name.startsWith("SANDTABLE_"))
      .sort();
    await writeFile(
      logFile,
      `# ${step.id}, attempt ${attempts}, started ${new Date().toISOString()}\n# files: ${step.files.join(" ")}\n# environment set by the runner: ${names.join(" ")}\n`,
      { flag: "a", mode: 0o600 },
    );
    const startedAt = new Date();
    update(step, { status: "pending", reason: null, attempts, startedAt: startedAt.toISOString(), finishedAt: null, log: rel(logFile) });
    leftRunning = step.host === null ? step.network : null;
    const outcome = await deps.runStep(step, env, logFile, deps.signal, (line) => deps.out(`  ${line.trim()}`));
    const finishedAt = new Date();
    const took = finishedAt.getTime() - startedAt.getTime();

    if (outcome.interrupted) {
      interrupted = true;
      update(step, {
        status: "interrupted",
        reason: "Stopped by Ctrl-C while it ran. The tests listed finished before that.",
        finishedAt: finishedAt.toISOString(),
        durationMs: took,
        tests: outcome.finished,
      });
      deps.out(`${step.id}: interrupted after ${duration(took)}`);
      break;
    }
    if (outcome.result === null) {
      // What is known of a step that left no result: the tests that finished before it ended.
      const counts = outcome.finished.length > 0 ? tally(outcome.finished) : null;
      const finished =
        counts === null
          ? "No test had finished."
          : `${counts.tests} test${counts.tests === 1 ? "" : "s"} had finished: ${countsText(counts)}.${step.kind === "experiment" ? " Their findings are in the report." : ""}`;
      const reason = outcome.timedOut
        ? `It was stopped at its ${minutes(deps.timeoutMs(step) / 60_000)} limit. ${finished}${counts === null ? "" : " A test still running, or its process not exiting after the last one, held it up."}`
        : `Its process ended with code ${outcome.exitCode ?? "none"} without a result. ${finished}${outcome.output ? ` It printed: ${outcome.output.slice(-MAX_OUTPUT)}` : ""}`;
      update(step, { status: "failed", reason, finishedAt: finishedAt.toISOString(), durationMs: took, tests: outcome.finished, counts });
      deps.out(`${step.id}: not passed${outcome.timedOut ? "" : ` after ${duration(took)}`}: ${reason} Log: ${rel(logFile)}`);
    } else {
      const result = outcome.result;
      const recorded =
        step.kind === "suite" || step.kind === "experiment" ? await deps.record(step, result, startedAt, finishedAt) : { report: null, recorded: false };
      update(step, {
        status: result.passed ? "passed" : "failed",
        reason: result.counts.tests === 0 ? "No test ran, so nothing was proved." : null,
        finishedAt: finishedAt.toISOString(),
        durationMs: took,
        counts: result.counts,
        tests: result.tests,
        notes: result.notes,
        report: recorded.report,
        recorded: recorded.recorded,
      });
      deps.out(
        `${step.id}: ${result.passed ? "passed" : "not passed"} in ${duration(took)} (${countsText(result.counts)}).${result.passed ? "" : ` Log: ${rel(logFile)}`}`,
      );
    }
    leftRunning = null;

    // Leave nothing running that the next step does not use.
    const next = deps.steps[index + 1];
    if (step.host !== null && next?.host !== step.host) await closeHost(step.host);
    if (step.network !== null && step.host === null && !deps.keep && next?.network?.name !== step.network.name && (await deps.running(step.network))) {
      deps.out(`  ${step.network.name} is still running: stopping it, keeping its data`);
      const problem = await deps.stopNetwork(step.network, deps.hard);
      if (problem) deps.out(`  ${problem}`);
    }
    if (step.network !== null) {
      const bytes = await deps.networkBytes(step.network);
      if (bytes !== null) deps.out(`  ${step.network.name} holds ${size(bytes)} on disk`);
    }
    await deps.save(null);
  }

  if (interrupted && leftRunning !== null && !deps.keep) {
    if (deps.hard.aborted) deps.out(`Left ${leftRunning.name} as it is (second Ctrl-C).`);
    else if (await deps.running(leftRunning)) {
      deps.out(`Stopping ${leftRunning.name}, keeping its data. Ctrl-C again to leave it running.`);
      const problem = await deps.stopNetwork(leftRunning, deps.hard);
      if (problem) deps.out(problem);
    }
  }
  if (deps.hard.aborted) {
    if (held.size > 0) deps.out(`Left ${[...held.keys()].join(", ")} as they are (second Ctrl-C).`);
    await deps.hosts.kill();
    held.clear();
  } else {
    for (const id of [...held.keys()]) await closeHost(id);
  }

  const why =
    interrupted || deps.signal.aborted ? "the run was stopped by Ctrl-C before it" : stopped !== null ? `the run stopped before it: ${stopped}` : null;
  if (why !== null) {
    for (const step of deps.steps) if (deps.records.get(step.id)?.status === "pending") update(step, { status: "not-run", reason: why });
  }
  await deps.save(stopped);
  return { stopped, interrupted: interrupted || deps.signal.aborted };
}
