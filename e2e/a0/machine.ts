// What `npm run a0` reads about the machine, through the docker CLI and the file system, and nothing
// else: every command here only reads. Other projects' containers, images, and volumes are counted and
// their memory and disk summed, but their names are never kept, so they cannot reach a report.

import { dirname, join } from "node:path";
import type { CommandRunner } from "../harness/record.ts";
import { parseSize } from "./format.ts";

// Containers and volumes of the qualification networks are named st-qual-*: Sandtable's own.
export const QUAL_PREFIX = "st-qual-";
export const PROJECT_LABEL = "com.docker.compose.project";

export const isQual = (name: string | null | undefined): boolean => typeof name === "string" && name.startsWith(QUAL_PREFIX);

export interface DockerFacts {
  reachable: boolean;
  // Why it could not be read, in a sentence.
  problem: string | null;
  serverVersion: string | null;
  compose: string | null;
  memTotalBytes: number | null;
  cpus: number | null;
  rootDir: string | null;
  desktop: boolean;
}

async function attempt(run: CommandRunner, command: string, args: string[]): Promise<string | null> {
  try {
    return await run(command, args);
  } catch {
    return null;
  }
}

export async function readDocker(run: CommandRunner): Promise<DockerFacts> {
  const facts: DockerFacts = {
    reachable: false,
    problem: null,
    serverVersion: null,
    compose: null,
    memTotalBytes: null,
    cpus: null,
    rootDir: null,
    desktop: false,
  };
  const info = await attempt(run, "docker", ["info", "--format", "{{json .}}"]);
  if (info === null) {
    facts.problem = "The docker command did not run. Install Docker Desktop, or put docker on PATH.";
    return facts;
  }
  try {
    const row = JSON.parse(info) as Record<string, unknown>;
    const errors = Array.isArray(row["ServerErrors"]) ? row["ServerErrors"].filter((entry) => typeof entry === "string") : [];
    facts.serverVersion = typeof row["ServerVersion"] === "string" && row["ServerVersion"] !== "" ? row["ServerVersion"] : null;
    facts.reachable = errors.length === 0 && facts.serverVersion !== null;
    if (!facts.reachable) facts.problem = "Docker does not answer. Start Docker Desktop and wait until it says it is running.";
    facts.memTotalBytes = typeof row["MemTotal"] === "number" && row["MemTotal"] > 0 ? row["MemTotal"] : null;
    facts.cpus = typeof row["NCPU"] === "number" && row["NCPU"] > 0 ? row["NCPU"] : null;
    facts.rootDir = typeof row["DockerRootDir"] === "string" ? row["DockerRootDir"] : null;
    facts.desktop = typeof row["OperatingSystem"] === "string" && /docker desktop/i.test(row["OperatingSystem"]);
  } catch {
    facts.problem = "docker info printed something that is not JSON.";
  }
  facts.compose = (await attempt(run, "docker", ["compose", "version", "--short"]))?.split("\n")[0]?.trim() || null;
  return facts;
}

export interface ContainerRow {
  id: string;
  running: boolean;
  // Only for st-qual-* containers; null for every other one.
  name: string | null;
  project: string | null;
  // The writable layer, when sizes were asked for.
  sizeBytes: number | null;
}

// Every container, running or not. Null when Docker cannot be read.
export async function readContainers(run: CommandRunner, options: { sizes?: boolean } = {}): Promise<ContainerRow[] | null> {
  const format = `{{.ID}}\t{{.State}}\t{{.Label "${PROJECT_LABEL}"}}\t{{.Names}}${options.sizes ? "\t{{.Size}}" : ""}`;
  const text = await attempt(run, "docker", ["ps", "-a", ...(options.sizes ? ["--size"] : []), "--format", format]);
  if (text === null) return null;
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [id = "", state = "", project = "", name = "", sizeText = ""] = line.split("\t");
      const ours = isQual(project) || isQual(name);
      return {
        id: id.slice(0, 12),
        running: state === "running" || state === "restarting",
        name: ours ? name : null,
        project: ours ? project || null : null,
        sizeBytes: options.sizes ? parseSize(sizeText.split("(")[0] ?? "") : null,
      };
    });
}

// Memory each running container uses now, by id. Null when Docker cannot be read.
export async function readMemory(run: CommandRunner): Promise<Map<string, number> | null> {
  const text = await attempt(run, "docker", ["stats", "--no-stream", "--format", "{{.ID}}\t{{.MemUsage}}"]);
  if (text === null) return null;
  const usage = new Map<string, number>();
  for (const line of text.split("\n")) {
    const [id = "", mem = ""] = line.split("\t");
    if (id.trim() === "") continue;
    usage.set(id.trim().slice(0, 12), parseSize(mem.split("/")[0] ?? "") ?? 0);
  }
  return usage;
}

export interface Others {
  count: number;
  memoryBytes: number;
}

// Running containers that are not in the given st-qual-* projects: counted, with their memory summed.
export function others(containers: readonly ContainerRow[], memory: ReadonlyMap<string, number>, excludeProjects: readonly string[] = []): Others {
  const result = { count: 0, memoryBytes: 0 };
  for (const container of containers) {
    if (!container.running) continue;
    if (container.project !== null && excludeProjects.includes(container.project)) continue;
    result.count += 1;
    result.memoryBytes += memory.get(container.id) ?? 0;
  }
  return result;
}

export interface QualProject {
  project: string;
  running: number;
  stopped: number;
}

// The st-qual-* projects that have containers, with how many run.
export function qualProjects(containers: readonly ContainerRow[]): QualProject[] {
  const projects = new Map<string, QualProject>();
  for (const container of containers) {
    const project = container.project ?? (container.name !== null ? container.name : null);
    if (project === null || !isQual(project)) continue;
    const entry = projects.get(project) ?? { project, running: 0, stopped: 0 };
    if (container.running) entry.running += 1;
    else entry.stopped += 1;
    projects.set(project, entry);
  }
  return [...projects.values()].sort((a, b) => a.project.localeCompare(b.project));
}

export interface DfRow {
  type: string;
  bytes: number;
  reclaimableBytes: number | null;
}

// `docker system df`: what Docker stores, by kind. Null when it cannot be read.
export async function readSystemDf(run: CommandRunner): Promise<DfRow[] | null> {
  const text = await attempt(run, "docker", ["system", "df", "--format", "{{json .}}"]);
  if (text === null) return null;
  const rows: DfRow[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      const bytes = typeof row["Size"] === "string" ? parseSize(row["Size"]) : null;
      if (typeof row["Type"] !== "string" || bytes === null) continue;
      const reclaimable = typeof row["Reclaimable"] === "string" ? parseSize(row["Reclaimable"].split("(")[0] ?? "") : null;
      rows.push({ type: row["Type"], bytes, reclaimableBytes: reclaimable });
    } catch {
      // A line that is not JSON is left out.
    }
  }
  return rows;
}

export interface VolumeRow {
  name: string;
  bytes: number | null;
}

// The st-qual-* volumes and their sizes. Other volumes are not kept. Null when it cannot be read.
export async function readQualVolumes(run: CommandRunner): Promise<VolumeRow[] | null> {
  const text = await attempt(run, "docker", ["system", "df", "-v", "--format", "{{json .Volumes}}"]);
  if (text === null) return null;
  try {
    const rows = JSON.parse(text) as unknown;
    if (!Array.isArray(rows)) return null;
    return rows
      .filter((row): row is Record<string, unknown> => row !== null && typeof row === "object")
      .filter((row) => isQual(typeof row["Name"] === "string" ? row["Name"] : null))
      .map((row) => ({ name: String(row["Name"]), bytes: typeof row["Size"] === "string" ? parseSize(row["Size"]) : null }));
  } catch {
    return null;
  }
}

// The size of an image on disk; "absent" when it is not present; null when Docker cannot say.
export async function imageSize(run: CommandRunner, reference: string): Promise<number | "absent" | null> {
  try {
    const text = await run("docker", ["image", "inspect", "--format", "{{.Size}}", reference]);
    const bytes = Number(text.trim());
    return Number.isFinite(bytes) ? bytes : null;
  } catch (error) {
    return /no such image|not found/i.test(String(error)) ? "absent" : null;
  }
}

export interface DiskDeps {
  run: CommandRunner;
  // A stack image already on this machine, to read the free space inside Docker's own disk with.
  // Null or absent: that is not read, and the host's free space and the disk image's size stand in.
  probeImage?: string | null;
  platform: NodeJS.Platform;
  home: string;
  statfs(path: string): Promise<{ bavail: number; bsize: number }>;
  // Apparent size of a file, or null when it does not exist.
  fileSize(path: string): Promise<number | null>;
}

export interface DiskFacts {
  // Free bytes on the host volume Docker keeps its data on, and where that was measured.
  hostFreeBytes: number | null;
  measuredAt: string;
  // Docker Desktop's disk image: the most it can grow to. Null on Linux, or when not found.
  vmSizeBytes: number | null;
  // What Docker stores now, by kind, and in all.
  df: DfRow[] | null;
  dockerUsedBytes: number | null;
  // Free bytes inside Docker's own disk, read with df in a throwaway container. On Docker Desktop
  // this is the number that runs out: the disk image fills up while the host still has room, and
  // its size minus what `docker system df` reports overstates the room left. Null when not read.
  insideFreeBytes: number | null;
}

// df in a throwaway container of a local image: no network, removed when it exits, never pulled.
export async function readInsideFree(run: CommandRunner, image: string): Promise<number | null> {
  if (image.startsWith("-")) return null;
  try {
    const out = await run("docker", ["run", "--rm", "--pull", "never", "--network", "none", "--entrypoint", "df", image, "-Pk", "/"]);
    const lines = out
      .trim()
      .split("\n")
      .filter((line) => line.trim() !== "");
    if (lines.length < 2 || !/^Filesystem\s/.test(lines[0] ?? "")) return null;
    const fields = (lines[lines.length - 1] ?? "").trim().split(/\s+/);
    const kib = fields.length >= 6 ? Number(fields[fields.length - 3]) : Number.NaN;
    return Number.isFinite(kib) && kib >= 0 ? kib * 1024 : null;
  } catch {
    return null;
  }
}

// Docker Desktop on macOS keeps its data in a disk image under the home folder.
export function desktopDiskImage(home: string): string {
  return join(home, "Library", "Containers", "com.docker.docker", "Data", "vms", "0", "data", "Docker.raw");
}

export async function readDisk(deps: DiskDeps, rootDir: string | null, fallback: string): Promise<DiskFacts> {
  let measuredAt = fallback;
  let vmSizeBytes: number | null = null;
  if (deps.platform === "darwin") {
    const image = desktopDiskImage(deps.home);
    vmSizeBytes = await deps.fileSize(image).catch(() => null);
    measuredAt = vmSizeBytes !== null ? dirname(image) : deps.home;
  } else if (rootDir !== null) {
    measuredAt = rootDir;
  }
  let hostFreeBytes: number | null = null;
  for (const path of [measuredAt, fallback]) {
    try {
      const stats = await deps.statfs(path);
      hostFreeBytes = stats.bavail * stats.bsize;
      measuredAt = path;
      break;
    } catch {
      // Try the next place.
    }
  }
  const df = await readSystemDf(deps.run);
  const dockerUsedBytes = df === null ? null : df.reduce((sum, row) => sum + row.bytes, 0);
  const insideFreeBytes = deps.probeImage ? await readInsideFree(deps.run, deps.probeImage) : null;
  return { hostFreeBytes, measuredAt, vmSizeBytes, df, dockerUsedBytes, insideFreeBytes };
}

// What Docker can still write. Read inside Docker when that was possible, and never more than the host
// has. Otherwise the host's free space, or the room left in Docker Desktop's disk image when that is
// smaller, which can overstate it. Null when nothing can be read.
export function effectiveFree(disk: DiskFacts): number | null {
  if (disk.insideFreeBytes !== null) return disk.hostFreeBytes === null ? disk.insideFreeBytes : Math.min(disk.hostFreeBytes, disk.insideFreeBytes);
  const vmFree = disk.vmSizeBytes !== null && disk.dockerUsedBytes !== null ? Math.max(0, disk.vmSizeBytes - disk.dockerUsedBytes) : null;
  if (disk.hostFreeBytes === null) return vmFree;
  return vmFree === null ? disk.hostFreeBytes : Math.min(disk.hostFreeBytes, vmFree);
}
