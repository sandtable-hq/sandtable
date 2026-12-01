// The report of a run: report.json, the record `npm run a0 -- --resume` continues from, and report.md,
// the page the maintainer hands back to the lead agent. Both are redacted (redact from
// e2e/harness/findings.ts) and name paths relative to the repository: no tokens, no home folder, and
// no other project's containers, images, or volumes, which the runner never reads by name.

import { homedir } from "node:os";
import type { Finding } from "../harness/findings.ts";
import { redact, redactValue } from "../harness/findings.ts";
import type { SuiteCounts, TestOutcome } from "../harness/run.ts";
import { removeCommands, stopCommands } from "./cleanup.ts";
import { writeJson, writePrivate, type RunPaths } from "./run-folder.ts";
import { duration, markdownTable, size } from "./format.ts";
import type { Check } from "./preflight.ts";
import type { Prepared } from "./prepared.ts";
import type { NetworkDef, StepKind } from "./steps.ts";

export type StepStatus = "passed" | "failed" | "interrupted" | "not-run" | "pending";

export interface StepRecord {
  id: string;
  title: string;
  kind: StepKind;
  network: string | null;
  portBase: number | null;
  status: StepStatus;
  // Why it did not run, was interrupted, or failed without a test to say so.
  reason: string | null;
  attempts: number;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  counts: SuiteCounts | null;
  tests: TestOutcome[];
  notes: string[];
  log: string | null;
  // The qualification report it wrote, and whether a capability result was recorded.
  report: string | null;
  recorded: boolean;
}

export interface MachineRecord {
  dockerMemBytes: number | null;
  cpus: number | null;
  others: { count: number; memoryBytes: number } | null;
  freeBytes: number | null;
  dockerUsedBytes: number | null;
}

export interface AttemptRecord {
  startedAt: string;
  finishedAt: string | null;
  resumed: boolean;
  flags: string[];
  answers: Record<string, boolean>;
  checks: Check[];
  before: MachineRecord;
  after: MachineRecord | null;
  // Why the run stopped before its last step, when it did.
  stopped: string | null;
}

export interface NetworkRecord {
  name: string;
  portBase: number;
  spec: string;
  suite: string;
  running: number;
  stopped: number;
  volumesBytes: number | null;
  containersBytes: number | null;
}

export interface ReportData {
  runId: string;
  stack: { id: string; splice: string; canton: string; damlSdk: string };
  tools: Record<string, string>;
  attempts: AttemptRecord[];
  steps: StepRecord[];
  prepared: Prepared | null;
  findings: { experiment: string; title: string; findings: Finding[] }[];
  unreadableFindings: number;
  networks: NetworkRecord[];
  // Paths the report names, relative to the repository.
  paths: { reportMd: string; findings: string };
}

// Replaces the repository's path with nothing and the home folder with "~", so no absolute path is shown.
export function sanitize(text: string, root: string, home: string = homedir()): string {
  let out = redact(text);
  if (root !== "") out = out.split(`${root}/`).join("").split(root).join(".");
  if (home !== "" && home !== "/") out = out.split(home).join("~");
  return out;
}

export function sanitizeValue<T>(value: T, root: string, home: string = homedir()): T {
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return sanitize(item, root, home);
    if (Array.isArray(item)) return item.map(walk);
    if (item !== null && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, walk(entry)]));
    return item;
  };
  return walk(redactValue(value)) as T;
}

const STATUS_TEXT: Record<StepStatus, string> = {
  passed: "passed",
  failed: "not passed",
  interrupted: "interrupted",
  "not-run": "not run",
  pending: "not reached",
};

const countsText = (counts: SuiteCounts | null): string =>
  counts === null
    ? ""
    : `${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped${counts.todo ? `, ${counts.todo} todo` : ""}${counts.cancelled ? `, ${counts.cancelled} cancelled` : ""}`;

function machineLine(machine: MachineRecord): string {
  const parts: string[] = [];
  if (machine.freeBytes !== null) parts.push(`${size(machine.freeBytes)} free for Docker`);
  if (machine.dockerUsedBytes !== null) parts.push(`${size(machine.dockerUsedBytes)} used by Docker`);
  return parts.join(", ") || "unknown";
}

export function renderMarkdown(data: ReportData): string {
  const lines: string[] = [];
  const first = data.attempts[0];
  const last = data.attempts.at(-1);
  lines.push(`# Phase A0 report, run ${data.runId}`, "");
  const passed = data.steps.filter((step) => step.status === "passed").length;
  lines.push(`${passed} of ${data.steps.length} steps passed.${last?.stopped ? ` The run stopped early: ${last.stopped}` : ""}`, "");

  lines.push("## When and with what", "");
  for (const attempt of data.attempts) {
    lines.push(
      `- ${attempt.resumed ? "Resumed" : "Started"} ${attempt.startedAt}, ${attempt.finishedAt ? `ended ${attempt.finishedAt}` : "did not end"}. Flags: ${attempt.flags.join(" ") || "none"}.${
        Object.keys(attempt.answers).length > 0
          ? ` Answers: ${Object.entries(attempt.answers)
              .map(([id, yes]) => `${id} ${yes ? "yes" : "no"}`)
              .join(", ")}.`
          : ""
      }`,
    );
  }
  lines.push("");
  lines.push(
    ...markdownTable(
      ["What", "Version"],
      [
        ["Node", data.tools["node"] ?? "unknown"],
        ["Docker", data.tools["docker"] ?? "unknown"],
        ["Compose", data.tools["compose"] ?? "unknown"],
        ["Sandtable", `${data.tools["sandtable"] ?? "unknown"}${data.tools["commit"] ? `, commit ${data.tools["commit"]}` : ""}`],
        ["Stack", `${data.stack.id}: Splice ${data.stack.splice}, Canton ${data.stack.canton}, Daml SDK ${data.stack.damlSdk}`],
      ],
    ),
    "",
  );
  if (first) {
    const others = first.before.others;
    lines.push(
      `Docker had ${first.before.dockerMemBytes === null ? "unknown" : size(first.before.dockerMemBytes)} of memory and ${first.before.cpus ?? "unknown"} CPUs. ${
        others === null ? "Other containers could not be read." : `${others.count} other running containers used ${size(others.memoryBytes)} at the start.`
      }`,
    );
    lines.push(`Disk before: ${machineLine(first.before)}. Disk after: ${last?.after ? machineLine(last.after) : "not measured"}.`, "");
  }
  if (last && last.checks.some((check) => check.level !== "ok")) {
    lines.push("Preflight said:", "");
    for (const check of last.checks.filter((item) => item.level !== "ok")) lines.push(`- ${check.level}: ${check.message}`);
    lines.push("");
  }

  lines.push("## Steps", "");
  lines.push(
    ...markdownTable(
      ["Step", "Result", "Tests", "Took", "Network"],
      data.steps.map((step) => [
        step.id,
        `${STATUS_TEXT[step.status]}${step.attempts > 1 ? ` (attempt ${step.attempts})` : ""}`,
        countsText(step.counts),
        step.durationMs === null ? "" : duration(step.durationMs),
        step.network ? `${step.network} (${step.portBase})` : "",
      ]),
    ),
    "",
  );

  const troubled = data.steps.filter((step) => step.status !== "passed");
  if (troubled.length > 0) {
    lines.push("## What did not pass", "");
    for (const step of troubled) {
      lines.push(`### ${step.id}: ${STATUS_TEXT[step.status]}`, "");
      if (step.reason) lines.push(step.reason, "");
      for (const test of step.tests.filter((item) => item.status !== "passed"))
        lines.push(`- ${test.status} **${test.name}**${test.detail ? `: ${test.detail.replace(/\s*\n\s*/g, " ")}` : ""}`);
      if (step.log) lines.push("", `Log: \`${step.log}\``);
      lines.push("");
    }
  }

  const noted = data.steps.filter((step) => step.notes.length > 0);
  if (noted.length > 0) {
    lines.push("## What the steps printed", "", "Diagnostics and output the tests wrote, such as the E13, watch, and timing lines, redacted.", "");
    for (const step of noted) lines.push(`### ${step.id}`, "", "```text", ...step.notes, "```", "");
  }

  lines.push("## Experiments' findings", "");
  if (data.findings.length === 0) lines.push("No experiment recorded a finding.", "");
  for (const experiment of data.findings) {
    lines.push(`### ${experiment.experiment}: ${experiment.title}`, "");
    if (experiment.findings.length === 0) {
      lines.push("No findings recorded.", "");
      continue;
    }
    lines.push(
      ...markdownTable(
        ["Question", "Answer", "Resolved"],
        experiment.findings.map((finding) => [`${finding.question}: ${finding.asked}`, finding.answer, finding.resolved ? "yes" : "no"]),
      ),
      "",
    );
    const evidence = experiment.findings.filter((finding) => finding.evidence !== undefined);
    if (evidence.length > 0) {
      lines.push("Evidence:", "", "```json");
      for (const finding of evidence) lines.push(JSON.stringify({ question: finding.question, evidence: finding.evidence }));
      lines.push("```", "");
    }
  }
  if (data.unreadableFindings > 0) lines.push(`${data.unreadableFindings} lines in the findings folder were not findings and were left out.`, "");
  lines.push(`Raw findings: \`${data.paths.findings}\`.`, "");

  if (data.prepared) {
    lines.push("## Prepared", "");
    const dar = data.prepared.privacyDar;
    lines.push(
      dar
        ? `- The privacy DAR was built with Daml SDK ${dar.sdk}${dar.sdk === data.stack.damlSdk ? ", the stack's" : `, not the stack's ${data.stack.damlSdk}`}: \`${dar.path}\`, sha256 ${dar.sha256}.`
        : `- No privacy DAR: ${data.prepared.privacyProblem ?? "prepare did not build one"}.`,
    );
    if (data.prepared.upstream) lines.push(`- The stack's upstream files were read from \`${data.prepared.upstream}\`.`);
    lines.push("");
  }

  lines.push("## Networks and their disk", "");
  if (data.networks.length === 0) lines.push("No network was made.", "");
  else {
    lines.push(
      ...markdownTable(
        ["Network", "Port base", "Containers", "Volumes", "Writable layers"],
        data.networks.map((network) => [
          network.name,
          String(network.portBase),
          network.running + network.stopped === 0 ? "none" : `${network.running} running, ${network.stopped} stopped`,
          network.volumesBytes === null ? "unknown" : size(network.volumesBytes),
          network.containersBytes === null ? "unknown" : size(network.containersBytes),
        ]),
      ),
      "",
    );
  }

  const left = data.networks.filter((network) => network.running + network.stopped > 0 || (network.volumesBytes ?? 0) > 0);
  lines.push("## What is left, and how to remove it", "");
  if (left.length === 0) lines.push("Nothing: no network of this run has containers or volumes.", "");
  else {
    lines.push(
      "The runner removes nothing. These are commands you run yourself when you no longer need a network; each line says what it deletes. A suite reuses its network's data when it runs again, so keep them while you may resume.",
      "",
      "```sh",
    );
    for (const network of left) {
      const def: NetworkDef = { name: network.name, portBase: network.portBase, validators: 0, blocks: 0, suite: network.suite, spec: network.spec };
      if (network.running > 0) lines.push(...stopCommands(network.name));
      lines.push(...removeCommands(def), "");
    }
    lines.push("```", "");
  }

  const resumable = data.steps.some((step) => step.status !== "passed");
  if (resumable) lines.push(`To run again what did not pass, into this same folder: \`npm run a0 -- --resume\`.`, "");
  lines.push(`Give this file, \`${data.paths.reportMd}\`, to the agent: it holds everything it needs from this run.`, "");
  return lines.join("\n");
}

export function finalCounts(steps: readonly StepRecord[]): Record<StepStatus, number> {
  const counts: Record<StepStatus, number> = { passed: 0, failed: 0, interrupted: 0, "not-run": 0, pending: 0 };
  for (const step of steps) counts[step.status] += 1;
  return counts;
}

// Writes report.json and report.md, both redacted and with paths relative to the repository.
export async function writeReport(paths: Pick<RunPaths, "reportJson" | "reportMd">, data: ReportData, root: string, home: string = homedir()): Promise<void> {
  await writeJson(paths.reportJson, sanitizeValue(data, root, home));
  await writePrivate(paths.reportMd, sanitize(renderMarkdown(data), root, home));
}
