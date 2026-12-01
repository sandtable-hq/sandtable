// Pre-flight for `npm run a0`: checks that change nothing, of the machine against what the selected steps need,
// each ok, warn, or blocking with one sentence a person understands. Facts are gathered first through
// the docker CLI, dpm, git, and the file system (gatherFacts), and judged by a pure function
// (evaluate), so the judging is tested without Docker. Nothing here starts, stops, or pulls anything,
// and ports are probed by listening and closing at once.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { compareVersions, parseVersion } from "@sandtable/runtime";
import type { StackManifest } from "@sandtable/model";
import type { CommandRunner } from "../harness/record.ts";
import { columns, gibFromMiB, size } from "./format.ts";
import { knownSizeMB, parseEnvFile, profileImages, registryOf } from "./images.ts";
import {
  effectiveFree,
  imageSize,
  others,
  qualProjects,
  readContainers,
  readDisk,
  readDocker,
  readMemory,
  readQualVolumes,
  type ContainerRow,
  type DiskDeps,
  type DiskFacts,
  type DockerFacts,
  type VolumeRow,
} from "./machine.ts";
import { NETWORK_DISK_MIB, memoryFor, networksOf, portRange, type NetworkDef, type Step } from "./steps.ts";

export type Level = "ok" | "warn" | "blocking";

export interface Check {
  id: string;
  level: Level;
  message: string;
}

const MIB = 1024 ** 2;
export const MIN_NODE = [22, 18, 0];
// The run stops before a step when Docker's free disk would fall under this.
export const DISK_FLOOR_BYTES = 2 * 1024 ** 3;
export const DOCKER_RESTART_ENV = "SANDTABLE_QUAL_DOCKER_RESTART";

export interface ImageFact {
  reference: string;
  bytes: number | "absent" | null;
}

export interface PortFact {
  network: string;
  steps: string[];
  busy: number[];
}

export interface DpmFact {
  found: boolean;
  installed: string[];
}

export interface RestartMethod {
  command: string | null;
  description: string;
}

export interface Facts {
  node: string;
  docker: DockerFacts;
  containers: ContainerRow[] | null;
  memory: Map<string, number> | null;
  disk: DiskFacts;
  // Null when no verified copy of the upstream files was found to read them from.
  images: ImageFact[] | null;
  upstream: string | null;
  volumes: VolumeRow[] | null;
  ports: PortFact[];
  dpm: DpmFact;
  git: string | null;
  restart: RestartMethod | null;
}

export interface PreflightInput {
  root: string;
  manifest: StackManifest;
  steps: readonly Step[];
  restartDocker: boolean;
  tenValidators: boolean;
  keep: boolean;
  // The SDK the hello example's daml.yaml names, which the watch step builds with.
  helloSdk: string | null;
}

export interface GatherDeps extends DiskDeps {
  env: NodeJS.ProcessEnv;
  nodeVersion: string;
  probe(port: number): Promise<"free" | "busy" | "denied" | "invalid" | "unknown">;
  findUpstream(): Promise<string | null>;
  readText(path: string): Promise<string>;
  // The command line that runs e2e/a0/docker-restart.ts.
  builtInRestart: string;
}

async function attempt(run: CommandRunner, command: string, args: string[]): Promise<string | null> {
  try {
    return await run(command, args);
  } catch {
    return null;
  }
}

export function restartMethod(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, builtIn: string): RestartMethod | null {
  const given = env[DOCKER_RESTART_ENV]?.trim();
  if (given) return { command: given, description: `your command in ${DOCKER_RESTART_ENV}` };
  if (platform === "darwin")
    return {
      command: builtIn,
      description: "the built-in restart: `docker desktop restart`, or quitting and opening Docker Desktop, then waiting until `docker info` answers",
    };
  return null;
}

// Every loopback port of the networks' blocks that is taken by something other than that network.
async function probePorts(networks: readonly NetworkDef[], steps: readonly Step[], running: ReadonlySet<string>, deps: GatherDeps): Promise<PortFact[]> {
  const facts: PortFact[] = [];
  for (const network of networks) {
    const using = steps.filter((step) => step.network?.name === network.name).map((step) => step.id);
    if (running.has(`st-${network.name}`)) {
      facts.push({ network: network.name, steps: using, busy: [] });
      continue;
    }
    const [first, last] = portRange(network);
    const ports = Array.from({ length: last - first + 1 }, (_, index) => first + index);
    const busy: number[] = [];
    for (let index = 0; index < ports.length; index += 64) {
      const batch = ports.slice(index, index + 64);
      const answers = await Promise.all(batch.map((port) => deps.probe(port)));
      answers.forEach((answer, at) => {
        if (answer === "busy" || answer === "denied") busy.push(batch[at] ?? 0);
      });
    }
    facts.push({ network: network.name, steps: using, busy });
  }
  return facts;
}

// The image Docker's own free space is read with: a stack image already here, Postgres's first.
export function probeImageOf(images: readonly ImageFact[] | null): string | null {
  const local = (images ?? []).filter((image) => typeof image.bytes === "number").map((image) => image.reference);
  return local.find((reference) => /(^|\/)postgres:/.test(reference)) ?? local[0] ?? null;
}

export async function gatherFacts(input: PreflightInput, deps: GatherDeps): Promise<Facts> {
  const docker = await readDocker(deps.run);
  const containers = docker.reachable ? await readContainers(deps.run) : null;
  const memory = docker.reachable ? await readMemory(deps.run) : null;
  const upstream = await deps.findUpstream();

  let images: ImageFact[] | null = null;
  if (upstream !== null) {
    try {
      const dir = join(upstream, input.manifest.id, "localnet");
      const vars = parseEnvFile(await deps.readText(join(dir, "compose.env")), { IMAGE_TAG: input.manifest.splice });
      const references = profileImages(await deps.readText(join(dir, "compose.yaml")), "sv", vars);
      images = [];
      for (const reference of references) images.push({ reference, bytes: docker.reachable ? await imageSize(deps.run, reference) : null });
    } catch {
      images = null;
    }
  }
  const disk = await readDisk({ ...deps, probeImage: docker.reachable ? probeImageOf(images) : null }, docker.rootDir, input.root);

  const running = new Set(
    qualProjects(containers ?? [])
      .filter((project) => project.running > 0)
      .map((project) => project.project),
  );
  const ports = await probePorts(networksOf(input.steps), input.steps, running, deps);

  const dpmText = await attempt(deps.run, "dpm", ["version", "-o", "json"]);
  let dpm: DpmFact = { found: false, installed: [] };
  if (dpmText !== null) {
    try {
      const rows = JSON.parse(dpmText) as { version?: unknown; installed?: unknown }[];
      dpm = { found: true, installed: rows.filter((row) => row.installed === true && typeof row.version === "string").map((row) => String(row.version)) };
    } catch {
      dpm = { found: true, installed: [] };
    }
  }
  return {
    node: deps.nodeVersion,
    docker,
    containers,
    memory,
    disk,
    images,
    upstream,
    volumes: docker.reachable ? await readQualVolumes(deps.run) : null,
    ports,
    dpm,
    git: (await attempt(deps.run, "git", ["--version"]))?.trim() ?? null,
    restart: restartMethod(deps.env, deps.platform, deps.builtInRestart),
  };
}

// The newest installed SDK, by version number.
export function newestSdk(installed: readonly string[]): string | null {
  const sorted = [...installed].sort((a, b) => compareVersions(parseVersion(a) ?? [], parseVersion(b) ?? []));
  return sorted.at(-1) ?? null;
}

export interface DiskEstimate {
  bytes: number;
  newNetworks: string[];
  imagesToPull: ImageFact[];
}

// What the run adds to Docker's disk: a network that has no volumes yet, the images to pull, and
// what the steps download.
export function diskEstimate(facts: Facts, steps: readonly Step[]): DiskEstimate {
  const volumes = facts.volumes ?? [];
  const newNetworks = networksOf(steps)
    .map((network) => network.name)
    .filter((name) => !volumes.some((volume) => volume.name.startsWith(`st-${name}_`)));
  const usesNetwork = steps.some((step) => step.network !== null);
  const imagesToPull = usesNetwork ? (facts.images ?? []).filter((image) => image.bytes === "absent") : [];
  const downloadsMB = steps.flatMap((step) => step.downloads).reduce((sum, download) => sum + (download.approxMB ?? 0), 0);
  const imagesMB = imagesToPull.reduce((sum, image) => sum + (knownSizeMB(image.reference) ?? 1000), 0);
  return { bytes: (newNetworks.length * NETWORK_DISK_MIB + imagesMB + downloadsMB) * MIB, newNetworks, imagesToPull };
}

// The step that needs the most memory, of those that can run.
// Docker's memory less what other containers use, in MiB: what ten validators would have.
export function freeForTen(facts: Facts): number {
  const total = (facts.docker.memTotalBytes ?? 0) / MIB;
  const used = facts.containers !== null && facts.memory !== null ? others(facts.containers, facts.memory).memoryBytes / MIB : 0;
  return total - used;
}

// Whether --ten-validators can be honored: the memory for an SV and ten validators is free.
export function tenValidatorsFit(facts: Facts): boolean {
  return freeForTen(facts) >= memoryFor(10);
}

export function peakStep(steps: readonly Step[]): Step | null {
  return steps
    .filter((step) => step.missing === null)
    .reduce<Step | null>((best, step) => (best === null || step.memoryMiB > best.memoryMiB ? step : best), null);
}

export function evaluate(facts: Facts, input: PreflightInput): Check[] {
  const checks: Check[] = [];
  const add = (id: string, level: Level, message: string): void => void checks.push({ id, level, message });
  const steps = input.steps;

  const node = parseVersion(facts.node) ?? [];
  if (compareVersions(node, MIN_NODE) < 0) add("node", "blocking", `Node ${facts.node} is too old: Sandtable runs on Node ${MIN_NODE.join(".")} or later.`);
  else add("node", "ok", `Node ${facts.node}.`);

  if (!facts.docker.reachable) {
    add("docker", "blocking", facts.docker.problem ?? "Docker does not answer.");
  } else {
    add("docker", "ok", `Docker ${facts.docker.serverVersion ?? "unknown"} answers.`);
    const compose = parseVersion(facts.docker.compose ?? "");
    if (compose === null) add("compose", "blocking", "Docker Compose did not say its version: install Docker Compose v2.");
    else if (compareVersions(compose, parseVersion(input.manifest.minCompose) ?? []) < 0)
      add(
        "compose",
        "blocking",
        `Compose ${facts.docker.compose ?? ""} is older than ${input.manifest.minCompose}, the oldest this stack works with: update Docker Desktop.`,
      );
    else add("compose", "ok", `Compose ${facts.docker.compose ?? ""}, and the stack needs ${input.manifest.minCompose} or later.`);
  }

  const peak = peakStep(steps);
  const networkSteps = steps.filter((step) => step.memoryMiB > 1000 && step.missing === null);
  const smallest = networkSteps.reduce((least, step) => Math.min(least, step.memoryMiB), Number.POSITIVE_INFINITY);
  const totalMiB = facts.docker.memTotalBytes === null ? null : facts.docker.memTotalBytes / MIB;
  if (facts.docker.reachable && totalMiB !== null && peak !== null && networkSteps.length > 0) {
    const cpus = facts.docker.cpus ?? 0;
    const base = `Docker has ${gibFromMiB(totalMiB)} of memory and ${cpus} CPUs; the largest step, ${peak.id}, needs about ${gibFromMiB(peak.memoryMiB)}`;
    if (totalMiB < smallest)
      add("memory", "blocking", `${base}, and even the smallest network needs ${gibFromMiB(smallest)}: give Docker more memory in Docker Desktop's settings.`);
    else if (totalMiB < peak.memoryMiB) {
      const short = networkSteps.filter((step) => step.memoryMiB > totalMiB).map((step) => step.id);
      add("memory", "warn", `${base}, so ${short.join(", ")} will be refused: give Docker more memory, or skip them.`);
    } else add("memory", "ok", `${base}.`);
    if (cpus > 0 && cpus < 4) add("cpus", "warn", `Docker has ${cpus} CPUs, fewer than the 4 these estimates assume, so steps will take longer.`);

    if (facts.containers !== null && facts.memory !== null) {
      const other = others(facts.containers, facts.memory);
      const qual = qualProjects(facts.containers).filter((project) => project.running > 0);
      const available = totalMiB - other.memoryBytes / MIB;
      const counted = `${other.count} running container${other.count === 1 ? "" : "s"} not started by this run${qual.length > 0 ? `, ${qual.map((project) => project.project).join(", ")} among them,` : ""} ${other.count === 1 ? "uses" : "use"} ${size(other.memoryBytes)}, which leaves ${gibFromMiB(available)}`;
      if (other.count === 0) add("others", "ok", "No other containers are running.");
      else if (available < peak.memoryMiB) add("others", "warn", `${counted}, less than ${peak.id} needs: stop them, or skip the largest steps.`);
      else add("others", "ok", `${counted}, enough for every step.`);
    } else {
      add("others", "warn", "The running containers and their memory could not be read, so whether the steps fit is unknown.");
    }

    if (input.tenValidators) {
      const ten = memoryFor(10);
      const free = freeForTen(facts);
      add(
        "ten-validators",
        "ok",
        free >= ten
          ? `Ten validators need about ${gibFromMiB(ten)}, and Docker has that free, so lifecycle grows its network to ten.`
          : `Ten validators need about ${gibFromMiB(ten)}, and Docker has ${gibFromMiB(free)} free, so --ten-validators is dropped and lifecycle runs without it.`,
      );
    }
    if (input.keep && new Set(networkSteps.map((step) => step.network?.name)).size > 1)
      add("keep", "warn", "--keep leaves each network running, so the second network will not fit in Docker's memory: use --keep with one network's steps.");
  }

  // Disk: what Docker can still write, against what the run adds and the floor.
  const free = effectiveFree(facts.disk);
  const estimate = diskEstimate(facts, steps);
  if (free === null) add("disk", "warn", "Free disk could not be measured, so the run cannot stop before the disk fills up.");
  else {
    const where = `on the volume Docker stores its data on`;
    if (free < DISK_FLOOR_BYTES)
      add(
        "disk",
        "blocking",
        `Docker has ${size(free)} of free disk ${where}, under the ${size(DISK_FLOOR_BYTES)} the run keeps free: free some first (see below).`,
      );
    else if (free - estimate.bytes < DISK_FLOOR_BYTES)
      add(
        "disk",
        "warn",
        `Docker has ${size(free)} of free disk ${where}, and the run adds about ${size(estimate.bytes)}, which would leave less than ${size(DISK_FLOOR_BYTES)}: it stops before a step when that happens.`,
      );
    else add("disk", "ok", `Docker has ${size(free)} of free disk ${where}; the run adds about ${size(estimate.bytes)}.`);
  }
  if (facts.disk.df !== null) {
    const parts = facts.disk.df.map(
      (row) => `${row.type.toLowerCase()} ${size(row.bytes)}${row.reclaimableBytes ? ` (${size(row.reclaimableBytes)} reclaimable)` : ""}`,
    );
    add("docker-disk", "ok", `Docker stores ${parts.join(", ")}.`);
  }

  if (facts.upstream === null) add("upstream", "ok", "No verified copy of the stack's upstream files is cached yet: prepare fetches them (under 1 MB).");
  else add("upstream", "ok", `The stack's upstream files are cached and verified.`);

  if (facts.images === null)
    add("images", "ok", "The stack's images are read from the upstream files once they are cached; any missing one is pulled by the first network.");
  else if (steps.some((step) => step.network !== null)) {
    const absent = facts.images.filter((image) => image.bytes === "absent");
    const present = facts.images.filter((image) => typeof image.bytes === "number");
    const presentBytes = present.reduce((sum, image) => sum + (typeof image.bytes === "number" ? image.bytes : 0), 0);
    if (absent.length === 0) add("images", "ok", `The stack's ${facts.images.length} images are present (${size(presentBytes)}).`);
    else
      add(
        "images",
        "ok",
        `${absent.length} of the stack's ${facts.images.length} images will be pulled, about ${size(estimate.imagesToPull.reduce((sum, image) => sum + (knownSizeMB(image.reference) ?? 1000), 0) * MIB)}, from ${[...new Set(absent.map((image) => registryOf(image.reference)))].join(" and ")}.`,
      );
  }

  for (const port of facts.ports) {
    if (port.busy.length === 0) continue;
    const shown = port.busy.slice(0, 5).join(", ") + (port.busy.length > 5 ? `, and ${port.busy.length - 5} more` : "");
    add(
      "ports",
      "warn",
      `Ports ${shown} in ${port.network}'s range are taken by another program, so ${port.steps.join(", ")} may fail: stop it, or skip them.`,
    );
  }
  if (facts.ports.every((port) => port.busy.length === 0) && facts.ports.length > 0) add("ports", "ok", "Every network's ports are free on 127.0.0.1.");

  if (facts.containers !== null) {
    const qual = qualProjects(facts.containers);
    if (qual.length > 0)
      add(
        "leftovers",
        "ok",
        `Networks from an earlier run are here, which their suites reuse: ${qual.map((project) => `${project.project} (${project.running} running, ${project.stopped} stopped)`).join(", ")}.`,
      );
  }

  const missing = steps.filter((step) => step.missing !== null);
  if (missing.length > 0)
    add(
      "files",
      "warn",
      `${missing.length} step file${missing.length === 1 ? " is" : "s are"} not written yet, so ${missing.map((step) => step.id).join(", ")} will not run: ${missing.flatMap((step) => step.files).join(", ")}.`,
    );

  const needsSdk = steps.some((step) => step.id === "prepare");
  const needsWatch = steps.some((step) => step.id === "watch");
  if (needsSdk || needsWatch) {
    if (!facts.dpm.found) add("dpm", "warn", "dpm is not on PATH, so the privacy DAR cannot be built and the watch step cannot pass: install dpm.");
    else {
      const sdk = input.manifest.damlSdk;
      const newest = newestSdk(facts.dpm.installed);
      if (needsSdk) {
        if (facts.dpm.installed.includes(sdk)) add("dpm", "ok", `dpm has the stack's Daml SDK ${sdk} for the privacy DAR.`);
        else if (newest !== null)
          add(
            "dpm",
            "ok",
            `dpm has no Daml SDK ${sdk}, the stack's; you will be asked whether to build the privacy DAR with ${newest}, the newest it has (installing ${sdk} is a download you run yourself: dpm install ${sdk}).`,
          );
        else add("dpm", "warn", `dpm has no Daml SDK installed, so the privacy DAR cannot be built: dpm install ${sdk}.`);
      }
      if (needsWatch && input.helloSdk !== null) {
        if (facts.dpm.installed.includes(input.helloSdk))
          add("dpm-watch", "ok", `dpm has SDK ${input.helloSdk}, which the hello example's daml.yaml names, for the watch step.`);
        else
          add(
            "dpm-watch",
            "warn",
            `dpm has no SDK ${input.helloSdk}, which the hello example names, so the watch step does not run (dpm would download it): dpm install ${input.helloSdk}.`,
          );
      }
    }
  }

  add("git", facts.git === null ? "warn" : "ok", facts.git === null ? "git is not on PATH, so the report names no commit." : `${facts.git}.`);

  if (steps.some((step) => step.id === "recovery")) {
    if (!input.restartDocker)
      add("docker-restart", "ok", "Docker is not restarted: without --restart-docker the recovery suite's last test is skipped, so recovery cannot pass.");
    else if (facts.restart === null)
      add(
        "docker-restart",
        "warn",
        `There is no way to restart Docker here: set ${DOCKER_RESTART_ENV} to a command that restarts it and returns once it answers.`,
      );
    else add("docker-restart", "ok", `Docker would be restarted with ${facts.restart.description}, after you say yes to it.`);
  }
  return checks;
}

export function preflightLines(checks: readonly Check[]): string[] {
  return columns(checks.map((check) => [check.level, check.message]));
}

// The SDK the hello example's daml.yaml names, or null.
export async function helloSdkOf(root: string, read: (path: string) => Promise<string> = (path) => readFile(path, "utf8")): Promise<string | null> {
  try {
    const text = await read(join(root, "examples", "hello", "daml", "daml.yaml"));
    return /^sdk-version:\s*(\S+)/m.exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
}
