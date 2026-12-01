// Text output for people. `--json` prints what the daemon answered instead.

import { shortRevision, type LogLine, type NetworkSnapshot, type Plan, type PlanStep } from "@sandtable/model";

function table(rows: string[][], indent = "  "): string[] {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, index) => (widths[index] = Math.max(widths[index] ?? 0, cell.length)));
  return rows.map((row) => `${indent}${row.map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index] ?? 0))).join("  ")}`.trimEnd());
}

export function formatStatus(snapshot: NetworkSnapshot): string {
  const lines: string[] = [];
  const applied =
    snapshot.appliedSpecRevision === null
      ? "never applied"
      : snapshot.appliedSpecRevision === snapshot.specRevision
        ? "applied"
        : `applied ${shortRevision(snapshot.appliedSpecRevision)}`;
  lines.push(
    `Network ${snapshot.name}${snapshot.instanceId === null ? "" : ` (${snapshot.instanceId})`}, spec ${shortRevision(snapshot.specRevision)}, ${applied}`,
  );
  if (snapshot.hosts.length > 0) {
    lines.push("Hosts");
    lines.push(
      ...table(
        snapshot.hosts.map((host) => [
          host.name,
          host.status,
          host.memoryMiB === null ? "" : `${host.memoryMiB} MiB${host.limitMiB === null ? "" : ` of ${host.limitMiB}`}`,
        ]),
      ),
    );
  }
  lines.push("Units");
  lines.push(
    ...table(
      snapshot.units.map((unit) => [
        unit.id,
        unit.kind,
        unit.activity === null ? unit.status : `${unit.status}, ${unit.activity}`,
        unit.portBase === null ? "" : `ports ${unit.portBase}`,
        [unit.inSpec ? "" : "not in spec", unit.statusDetail ?? ""].filter((part) => part !== "").join(". "),
      ]),
    ),
  );
  if (snapshot.departed.length > 0) {
    lines.push("Departed (license and parties remain on the synchronizer)");
    lines.push(...table(snapshot.departed.map((unit) => [unit.id, `removed ${unit.removedAt}`, unit.participantId ?? ""])));
  }
  if (snapshot.memory !== null) lines.push(`Memory: ${snapshot.memory.usedMiB} MiB used of ${snapshot.memory.dockerMiB} MiB for Docker`);
  return lines.join("\n");
}

// What steps interrupt and lose: printed before any of them is approved.
export function formatRisks(steps: PlanStep[]): string[] {
  const lines: string[] = [];
  for (const step of steps) {
    lines.push(`  ${step.id} (${step.class}): ${step.title}`);
    if (step.interrupts !== null) lines.push(`      interrupts: ${step.interrupts}`);
    if (step.loses !== null) lines.push(`      loses: ${step.loses}`);
  }
  return lines;
}

export function formatPlan(plan: Plan): string {
  const lines = [`Plan ${plan.id}: ${plan.title}`, `  state ${plan.state}, spec ${shortRevision(plan.specRevision)}`];
  if (plan.restart !== null) lines.push(`  restarts ${plan.restart.hosts.join(", ")}: every node is away for about ${plan.restart.expectedSeconds} seconds`);
  if (plan.memory !== null)
    lines.push(`  memory: about ${plan.memory.beforeMiB} MiB before, ${plan.memory.afterMiB} MiB after, ${plan.memory.limitMiB} MiB for Docker`);
  if (plan.steps.length === 0) lines.push("  nothing to do");
  for (const step of plan.steps) {
    lines.push(`  ${`[${step.state}]`.padEnd(20)} ${step.id.padEnd(28)} ${step.class.padEnd(11)} ${step.title}`);
    if (step.interrupts !== null) lines.push(`${" ".repeat(23)}interrupts: ${step.interrupts}`);
    if (step.loses !== null) lines.push(`${" ".repeat(23)}loses: ${step.loses}`);
    if (step.detail !== null) lines.push(`${" ".repeat(23)}${step.detail}`);
  }
  return lines.join("\n");
}

export function formatLogs(lines: LogLine[]): string {
  return lines.map((line) => `${line.at} ${line.host.padEnd(9)} ${line.text}`).join("\n");
}

export const waitingSteps = (plan: Plan): PlanStep[] => plan.steps.filter((step) => step.state === "awaiting-approval" || step.state === "uncertain");
