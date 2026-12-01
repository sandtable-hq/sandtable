// What the runner checks before each step, through docker commands that change nothing: Docker answers, the
// disk stays above its floor with room for the step's network, and no network an earlier step of this
// run left running holds the memory the step needs (the runner stops such a network, keeping its data,
// and stops the run if that does not free it). Also what a network holds on disk, measured after each
// step for the report.

import type { CommandRunner } from "../harness/record.ts";
import { diskAdvice } from "./cleanup.ts";
import { gibFromMiB, size } from "./format.ts";
import { effectiveFree, others, qualProjects, readContainers, readDisk, readDocker, readMemory, readQualVolumes, type DiskDeps } from "./machine.ts";
import { DISK_FLOOR_BYTES } from "./preflight.ts";
import { NETWORKS, NETWORK_DISK_MIB, type NetworkDef, type Step } from "./steps.ts";

const MIB = 1024 ** 2;

export interface BetweenDeps extends DiskDeps {
  root: string;
  keep: boolean;
  // Networks this attempt has run a step on: the ones it may stop by itself.
  touched: ReadonlySet<string>;
  // The networks of the whole plan, for the disk advice.
  networks: readonly NetworkDef[];
  stopNetwork(network: NetworkDef): Promise<string | null>;
  out(line: string): void;
  floorBytes?: number;
}

const knownNetwork = (project: string): NetworkDef | undefined => Object.values(NETWORKS).find((network) => `st-${network.name}` === project);

export async function checkBefore(step: Step, deps: BetweenDeps): Promise<string | null> {
  const floor = deps.floorBytes ?? DISK_FLOOR_BYTES;
  const docker = await readDocker(deps.run);
  if (!docker.reachable)
    return `Docker does not answer, and ${step.id} and every step after it need it. Start Docker Desktop, then run: npm run a0 -- --resume`;

  const disk = await readDisk(deps, docker.rootDir, deps.root);
  const free = effectiveFree(disk);
  const volumes = await readQualVolumes(deps.run);
  const network = step.network;
  const adds = network !== null && volumes !== null && !volumes.some((volume) => volume.name.startsWith(`st-${network.name}_`)) ? NETWORK_DISK_MIB * MIB : 0;
  if (free !== null && free - adds < floor) {
    for (const line of diskAdvice({ freeBytes: free, floorBytes: floor, df: disk.df, volumes, networks: deps.networks, next: step.id, addsBytes: adds }))
      deps.out(line);
    return `Docker has ${size(free)} of free disk${adds > 0 ? `, and ${step.id} adds about ${size(adds)}` : ""}, which leaves less than the ${size(floor)} the run keeps free`;
  }

  if (step.memoryMiB < 1024 || docker.memTotalBytes === null) return null;
  const own = network === null ? [] : [`st-${network.name}`];
  const leftovers = async (): Promise<string[]> =>
    qualProjects((await readContainers(deps.run)) ?? [])
      .filter((project) => project.running > 0 && !own.includes(project.project))
      .map((project) => project.project);
  let running = await leftovers();
  if (running.length === 0) return null;
  if (!deps.keep) {
    for (const project of running) {
      const def = knownNetwork(project);
      if (def === undefined || !deps.touched.has(def.name)) continue;
      deps.out(`  ${def.name} is still running from an earlier step: stopping it, keeping its data`);
      const problem = await deps.stopNetwork(def);
      if (problem) deps.out(`  ${problem}`);
    }
    running = await leftovers();
    if (running.length === 0) return null;
  }
  const containers = (await readContainers(deps.run)) ?? [];
  const memory = (await readMemory(deps.run)) ?? new Map<string, number>();
  const availableMiB = (docker.memTotalBytes - others(containers, memory, own).memoryBytes) / MIB;
  if (availableMiB >= step.memoryMiB) return null;
  return `${running.join(", ")} ${running.length === 1 ? "is" : "are"} still running, which leaves Docker ${gibFromMiB(availableMiB)} of memory, and ${step.id} needs about ${gibFromMiB(step.memoryMiB)}${
    deps.keep ? " (--keep leaves each network running)" : ""
  }. Stop ${running.length === 1 ? "it" : "them"} (the report says how), then run: npm run a0 -- --resume`;
}

export async function networkBytes(run: CommandRunner, network: NetworkDef): Promise<{ volumes: number | null; containers: number | null }> {
  const project = `st-${network.name}`;
  const volumes = await readQualVolumes(run);
  const containers = await readContainers(run, { sizes: true });
  return {
    volumes: volumes === null ? null : volumes.filter((volume) => volume.name.startsWith(`${project}_`)).reduce((sum, volume) => sum + (volume.bytes ?? 0), 0),
    containers:
      containers === null
        ? null
        : containers.filter((container) => container.project === project).reduce((sum, container) => sum + (container.sizeBytes ?? 0), 0),
  };
}

export async function networkRunning(run: CommandRunner, network: NetworkDef): Promise<boolean> {
  const containers = (await readContainers(run)) ?? [];
  return containers.some((container) => container.running && container.project === `st-${network.name}`);
}
