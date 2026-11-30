// Invokes Docker Compose for one project, always with the same arguments in the same order.

import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sleep } from "./probe.ts";
import { run, runOk, type RunOptions, type RunResult } from "./sh.ts";
import type { RenderedUnit } from "./units.ts";

// Everything needed to run Compose for one project. Both layouts render one.
export interface ComposeTarget {
  project: string;
  projectDirectory: string;
  // Where generated files and the merged config are written.
  dir: string;
  files: string[];
  envFiles: string[];
  profiles: string[];
  allProfiles: string[];
  // The only variables Compose sees on top of the minimal environment.
  env?: Record<string, string>;
}

function baseArgs(unit: ComposeTarget, profiles: string[]): string[] {
  return [
    "compose",
    "-p",
    unit.project,
    "--project-directory",
    unit.projectDirectory,
    ...unit.envFiles.flatMap((file) => ["--env-file", file]),
    ...unit.files.flatMap((file) => ["-f", file]),
    ...profiles.flatMap((profile) => ["--profile", profile]),
  ];
}

export function compose(unit: ComposeTarget, args: string[], options: RunOptions = {}): Promise<RunResult> {
  return run("docker", [...baseArgs(unit, unit.profiles), ...args], { ...options, env: { ...unit.env, ...options.env } });
}

// `stop` and `down` enable every profile so that nothing started earlier is left behind.
export function composeAll(unit: ComposeTarget, args: string[], options: RunOptions = {}): Promise<RunResult> {
  return run("docker", [...baseArgs(unit, unit.allProfiles), ...args], { ...options, env: { ...unit.env, ...options.env } });
}

export interface EffectivePort {
  host_ip?: string;
  published?: string;
  target: number;
}

export interface EffectiveService {
  image?: string;
  container_name?: string;
  labels?: Record<string, string>;
  restart?: string;
  ports?: EffectivePort[];
  profiles?: string[];
  networks?: Record<string, unknown>;
  environment?: Record<string, string | null>;
  deploy?: { resources?: { limits?: { memory?: string } } };
}

export interface EffectiveConfig {
  name: string;
  services: Record<string, EffectiveService>;
  networks?: Record<string, { name: string; external?: boolean }>;
  volumes?: Record<string, { name: string }>;
}

// Resolves the merged configuration without starting anything, and stores it next to the unit.
export async function effectiveConfig(unit: ComposeTarget): Promise<EffectiveConfig> {
  const out = await runOk("docker", [...baseArgs(unit, unit.profiles), "config", "--format", "json"], { env: unit.env ?? {} });
  // The merged config holds machine paths and the onboarding secret. It is local state.
  const target = join(unit.dir, "effective.json");
  await writeFile(target, out, { mode: 0o600 });
  await chmod(target, 0o600);
  return JSON.parse(out) as EffectiveConfig;
}

export interface ContainerState {
  service: string;
  state: string;
  exitCode: number;
}

export async function containerStates(unit: ComposeTarget): Promise<ContainerState[]> {
  const result = await composeAll(unit, ["ps", "--all", "--format", "json"]);
  return result.stdout
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line) as { Service: string; State: string; ExitCode: number })
    .map((row) => ({ service: row.Service, state: row.State, exitCode: row.ExitCode }));
}

// Starts a unit and waits until `ready` holds. The restart policy is `no`, so this is
// where a container that crashed while starting gets started again, a bounded number of times.
// It never passes a flag that answers a Compose prompt.
export async function supervisedUp(
  unit: ComposeTarget,
  ready: () => Promise<boolean>,
  options: { timeoutMs: number; maxRestarts: number; label: string },
): Promise<{ seconds: number; restarts: { service: string; exitCode: number }[] }> {
  const started = Date.now();
  const restarts: { service: string; exitCode: number }[] = [];
  const up = await compose(unit, ["up", "-d", "--remove-orphans"], { live: true });
  if (up.code !== 0) throw new Error(`${options.label}: compose up failed`);
  let lastLog = 0;
  for (;;) {
    if (await ready()) return { seconds: Math.round((Date.now() - started) / 1000), restarts };
    const elapsed = Date.now() - started;
    if (elapsed > options.timeoutMs) throw new Error(`${options.label}: not ready after ${Math.round(elapsed / 1000)}s`);
    const crashed = (await containerStates(unit)).filter((row) => row.state === "exited" && row.exitCode !== 0);
    if (crashed.length > 0) {
      for (const row of crashed) restarts.push({ service: row.service, exitCode: row.exitCode });
      if (restarts.length > options.maxRestarts) {
        throw new Error(`${options.label}: gave up after ${restarts.length} crashes: ${JSON.stringify(restarts)}`);
      }
      console.log(`  ${options.label}: restarting ${crashed.map((row) => `${row.service} (exit ${row.exitCode})`).join(", ")}`);
      await compose(unit, ["up", "-d", "--remove-orphans"]);
    }
    if (elapsed - lastLog >= 30000) {
      console.log(`  waiting for ${options.label}: ${Math.round(elapsed / 1000)}s`);
      lastLog = elapsed;
    }
    await sleep(5000);
  }
}

// Checks the merged configuration against the rules every unit must keep.
// Returns a list of violations. An empty list means the unit may be started.
export function checkEffective(unit: RenderedUnit, config: EffectiveConfig): string[] {
  const problems: string[] = [];
  const allowed = new Set(Object.values(unit.ports).map(String));
  if (config.name !== unit.project) problems.push(`project name is ${config.name}, expected ${unit.project}`);
  for (const [name, service] of Object.entries(config.services)) {
    for (const port of service.ports ?? []) {
      if (port.host_ip !== "127.0.0.1") problems.push(`${name}: port ${port.published} is not bound to 127.0.0.1`);
      if (port.published === undefined || !allowed.has(String(port.published))) {
        problems.push(`${name}: host port ${port.published} is not one of this unit's ports`);
      }
    }
    if (service.restart !== undefined && service.restart !== "no") {
      problems.push(`${name}: restart policy is ${service.restart}, expected no`);
    }
  }
  for (const network of Object.values(config.networks ?? {})) {
    if (!network.external && !network.name.startsWith(`${unit.project}_`)) {
      problems.push(`network ${network.name} is not scoped to the unit`);
    }
  }
  problems.push(...checkLinkingRule(config));
  return problems;
}

interface NetworkAttachment {
  aliases?: string[];
}

// The static half of the linking rule (PLAN.md section 6.4):
// only uplink services join a foreign network, and no name is answered twice on one network.
export function checkLinkingRule(config: EffectiveConfig): string[] {
  const problems: string[] = [];
  const foreign = new Set(
    Object.entries(config.networks ?? {})
      .filter(([, network]) => network.external)
      .map(([key]) => key),
  );
  const answers = new Map<string, Map<string, string>>();
  for (const [name, service] of Object.entries(config.services)) {
    for (const [network, raw] of Object.entries(service.networks ?? {})) {
      if (foreign.has(network) && !name.startsWith("uplink-")) {
        problems.push(`${name} joins the foreign network ${network}, only uplinks may`);
      }
      // On a foreign network the uplink's own names are never dialed, so they are not checked.
      if (foreign.has(network)) continue;
      const attachment = (raw ?? {}) as NetworkAttachment;
      const onNetwork = answers.get(network) ?? new Map<string, string>();
      answers.set(network, onNetwork);
      for (const answered of [name, ...(attachment.aliases ?? [])]) {
        const other = onNetwork.get(answered);
        if (other !== undefined && other !== name) {
          problems.push(`on ${network} the name ${answered} is answered by both ${other} and ${name}`);
        }
        onNetwork.set(answered, name);
      }
    }
  }
  return problems;
}

export interface ContainerStat {
  name: string;
  memoryMiB: number;
  limitMiB: number;
  cpuPercent: number;
}

export function toMiB(text: string): number {
  const match = /^([\d.]+)\s*([KMGT]?i?B)$/.exec(text.trim());
  if (!match) return NaN;
  const value = Number(match[1]);
  const unit = match[2] ?? "B";
  const factor: Record<string, number> = { B: 1 / 1048576, KiB: 1 / 1024, MiB: 1, GiB: 1024, TiB: 1048576, kB: 1 / 1048.576, MB: 0.9537, GB: 953.7 };
  return value * (factor[unit] ?? NaN);
}

export async function containerStats(project: string): Promise<ContainerStat[]> {
  const ids = (await runOk("docker", ["ps", "-q", "--filter", `label=com.docker.compose.project=${project}`]))
    .split("\n")
    .filter(Boolean);
  if (ids.length === 0) return [];
  const out = await runOk("docker", ["stats", "--no-stream", "--format", "{{json .}}", ...ids]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const row = JSON.parse(line) as { Name: string; MemUsage: string; CPUPerc: string };
      const [used, limit] = row.MemUsage.split("/");
      return {
        name: row.Name,
        memoryMiB: Math.round(toMiB(used ?? "")),
        limitMiB: Math.round(toMiB(limit ?? "")),
        cpuPercent: Number(row.CPUPerc.replace("%", "")),
      };
    })
    .sort((a, b) => b.memoryMiB - a.memoryMiB);
}

export interface JvmMemory {
  liveHeapMiB: number;
  heapCommittedMiB: number;
  metaspaceMiB: number;
  residentMiB: number;
  threads: number;
}

// Live heap after a forced collection, class metadata, and resident memory of the
// Java process in a container, read with the JDK tools the images ship.
export async function jvmMemory(container: string): Promise<JvmMemory> {
  const script =
    'pid=$(jcmd -l 2>/dev/null | grep -v -i jcmd | head -1 | cut -d" " -f1); jcmd $pid GC.run >/dev/null 2>&1; jcmd $pid GC.heap_info 2>&1; grep -E "VmRSS|Threads" /proc/$pid/status';
  const out = (await run("docker", ["exec", container, "sh", "-c", script])).stdout;
  const kib = (pattern: RegExp): number => Math.round(Number(pattern.exec(out)?.[1] ?? NaN) / 1024);
  return {
    liveHeapMiB: kib(/heap\s+total\s+\d+K,\s+used\s+(\d+)K/),
    heapCommittedMiB: kib(/heap\s+total\s+(\d+)K/),
    metaspaceMiB: kib(/Metaspace\s+used\s+(\d+)K/),
    residentMiB: kib(/VmRSS:\s+(\d+)\s+kB/),
    threads: Number(/Threads:\s+(\d+)/.exec(out)?.[1] ?? NaN),
  };
}

export interface ContainerRun {
  id: string;
  startedAt: string;
  state: string;
  exitCode: number;
}

// Identity and start time of every container of a project. Two equal snapshots mean
// nothing was created, recreated, or restarted in between.
export async function snapshot(project: string): Promise<Record<string, ContainerRun>> {
  const ids = (await runOk("docker", ["ps", "-aq", "--filter", `label=com.docker.compose.project=${project}`])).split("\n").filter(Boolean);
  if (ids.length === 0) return {};
  const out = await runOk("docker", ["inspect", "--format", "{{.Name}}|{{.Id}}|{{.State.StartedAt}}|{{.State.Status}}|{{.State.ExitCode}}", ...ids]);
  const rows: Record<string, ContainerRun> = {};
  for (const line of out.split("\n").filter(Boolean)) {
    const [name, id, startedAt, state, exitCode] = line.split("|");
    rows[(name ?? "").replace(/^\//, "")] = { id: id ?? "", startedAt: startedAt ?? "", state: state ?? "", exitCode: Number(exitCode) };
  }
  return rows;
}
