// Commands the maintainer may run to stop or remove what a run leaves, and to free disk. The runner
// never runs any of them: it prints them, and each says what it deletes.

import { size } from "./format.ts";
import { PROJECT_LABEL, type DfRow, type VolumeRow } from "./machine.ts";
import type { NetworkDef } from "./steps.ts";

export function projectOf(network: string): string {
  return `st-${network}`;
}

// Stops a network's containers and keeps everything else. Sandtable sees its hosts as interrupted
// the next time, and a plan from the spec starts them again.
export function stopCommands(network: string): string[] {
  const project = projectOf(network);
  return [`# Stops ${network}'s containers and keeps its data:`, `docker stop $(docker ps -q --filter label=${PROJECT_LABEL}=${project})`];
}

// Removes a network: its containers, its volumes, its Docker network, and Sandtable's folder for it.
export function removeCommands(network: NetworkDef): string[] {
  const project = projectOf(network.name);
  const folder = network.spec.split("/").slice(0, 3).join("/");
  return [
    `# Deletes ${network.name}'s containers, stopping any that run, with their logs:`,
    `docker rm -f $(docker ps -aq --filter label=${PROJECT_LABEL}=${project})`,
    `# Deletes its volumes: every database of its nodes, their keys and ledger data:`,
    `docker volume rm $(docker volume ls -q --filter label=${PROJECT_LABEL}=${project})`,
    `# Deletes its Docker network:`,
    `docker network rm ${project}`,
    `# Deletes Sandtable's folder for it (spec copy, lock, state, daemon log), so the next run starts it fresh:`,
    `rm -rf ${folder}`,
  ];
}

export interface DiskAdviceInput {
  freeBytes: number | null;
  floorBytes: number;
  df: readonly DfRow[] | null;
  volumes: readonly VolumeRow[] | null;
  // This run's networks, which can be removed once their steps are done.
  networks: readonly NetworkDef[];
  next: string | null;
  // What the next step, or the whole run before it starts, adds.
  addsBytes?: number;
  // The last line: what to do once there is room.
  then?: string;
}

// What takes Docker's disk, and what the maintainer can run to free some.
export function diskAdvice(input: DiskAdviceInput): string[] {
  const lines: string[] = [];
  const free = input.freeBytes === null ? "unknown" : size(input.freeBytes);
  const adds = input.addsBytes ? `, and ${input.next ?? "the run"} adds about ${size(input.addsBytes)}, which would leave less than` : ", under";
  lines.push(
    `Docker has ${free} of free disk${adds} the ${size(input.floorBytes)} the run keeps free${input.next ? `, so it stops before ${input.next}` : ""}.`,
  );
  if (input.df !== null && input.df.length > 0) {
    lines.push("What takes the space:");
    for (const row of input.df)
      lines.push(`  ${row.type}: ${size(row.bytes)}${row.reclaimableBytes ? `, of which ${size(row.reclaimableBytes)} reclaimable` : ""}`);
  }
  const perNetwork = input.networks
    .map((network) => ({
      network,
      bytes: (input.volumes ?? [])
        .filter((volume) => volume.name.startsWith(`${projectOf(network.name)}_`))
        .reduce((sum, volume) => sum + (volume.bytes ?? 0), 0),
    }))
    .filter((entry) => entry.bytes > 0);
  if (perNetwork.length > 0) lines.push(`  Networks of this run: ${perNetwork.map((entry) => `${entry.network.name} ${size(entry.bytes)}`).join(", ")}`);
  lines.push("You can free space with any of these, which you run yourself. Each says what it deletes:");
  lines.push("  docker builder prune   # deletes Docker's build cache, for every project on this machine; later builds start from scratch");
  lines.push("  docker image prune     # deletes dangling images: untagged layers that no container uses");
  lines.push("  docker system df -v    # deletes nothing: lists every image, container, and volume with its size");
  for (const entry of perNetwork) lines.push(...removeCommands(entry.network).map((line) => `  ${line}`));
  lines.push(input.then ?? "Then go on with: npm run a0 -- --resume");
  return lines;
}
