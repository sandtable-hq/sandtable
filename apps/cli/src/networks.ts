// `sandtable list` and `sandtable destroy --orphaned`: Sandtable's networks on this machine as Docker
// holds them, found by the labels Compose and Sandtable put on their containers (PLAN.md section 7.8),
// with no daemon. A network whose folder no longer has it cannot be destroyed through a daemon, which
// needs its spec and state, so --orphaned deletes what Docker holds of it, after the person approved
// exactly what is listed.

import { access, readFile, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DiscoveredProject } from "@sandtable/model";
import { LOCK_FILE } from "@sandtable/store";

// The Docker calls these commands make: packages/runtime's driver, or a test's.
export interface MachineDocker {
  listProjects(prefix: string): Promise<DiscoveredProject[]>;
  volumeSizes(): Promise<Record<string, number>>;
  removeDiscovered(project: DiscoveredProject): Promise<void>;
}

export const PROJECT_PREFIX = "st-";
const NETWORK_LABEL = "sandtable.network";
const INSTANCE_LABEL = "sandtable.instance";
const DIR_LABEL = "sandtable.dir";

export interface MachineNetwork {
  project: string;
  network: string;
  instance: string | null;
  // The network's state folder, <folder>/.sandtable/<network>, and the project folder that has its
  // spec. Null when no container says, such as when only volumes are left.
  stateDir: string | null;
  folder: string | null;
  containers: number;
  running: number;
  // Null bytes: Docker could not size the volume, or could not be asked.
  volumes: { name: string; bytes: number | null }[];
  networks: string[];
  // Why its folder no longer has it, or null when it does. Only a network with a reason is orphaned.
  orphaned: string | null;
  // Nothing says whose it is: it has no container, only volumes or Docker networks. Never deleted by
  // --orphaned.
  ownerUnknown: boolean;
  // Containers in its project that carry no Sandtable label, which may be another tool's. A network
  // with any is never deleted by --orphaned.
  unlabeled: string[];
  discovered: DiscoveredProject;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

// A spec in the folder that names the network: sandtable.json, or a file of another name given to
// `sandtable start`. A folder that cannot be read may well have one. Files over 1 MB are not specs.
async function hasSpecNaming(folder: string, network: string): Promise<boolean> {
  let names: string[];
  try {
    names = (await readdir(folder, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => entry.name);
  } catch {
    return true;
  }
  for (const name of names) {
    if (name === LOCK_FILE) continue;
    try {
      const path = join(folder, name);
      if ((await stat(path)).size > 1_000_000) continue;
      const spec = JSON.parse(await readFile(path, "utf8")) as { apiVersion?: unknown; name?: unknown };
      if (typeof spec.apiVersion === "string" && spec.apiVersion.startsWith("sandtable/") && spec.name === network) return true;
    } catch {
      continue;
    }
  }
  return false;
}

// Why the folder no longer has the network, or null when it still does. A state that cannot be read
// is not a reason: the network may be fine, so it is not orphaned.
async function whyOrphaned(stateDir: string, network: string, instance: string | null): Promise<string | null> {
  const folder = dirname(dirname(stateDir));
  if (!(await exists(stateDir))) return `its folder ${stateDir} is gone`;
  let text: string;
  try {
    text = await readFile(join(stateDir, "state.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return `${join(stateDir, "state.json")} is gone, so Sandtable no longer records it there`;
    return null;
  }
  try {
    const recorded = (JSON.parse(text) as { instanceId?: unknown }).instanceId;
    if (instance !== null && typeof recorded === "string" && recorded !== instance) return `${folder} now records another network, ${recorded}`;
  } catch {
    return null;
  }
  if (!(await hasSpecNaming(folder, network))) return `${folder} has no spec that names network ${network}`;
  return null;
}

export async function machineNetworks(docker: MachineDocker): Promise<MachineNetwork[]> {
  const projects = await docker.listProjects(PROJECT_PREFIX);
  let sizes: Record<string, number> | null;
  try {
    sizes = await docker.volumeSizes();
  } catch {
    sizes = null;
  }
  const networks: MachineNetwork[] = [];
  for (const project of projects) {
    const isSandtables = (container: DiscoveredProject["containers"][number]): boolean =>
      container.labels[NETWORK_LABEL] !== undefined || container.labels[DIR_LABEL] !== undefined || container.labels[INSTANCE_LABEL] !== undefined;
    const unlabeled = project.containers.filter((container) => !isSandtables(container)).map((container) => container.name);
    // Containers and none of them Sandtable's: another tool's project, whatever its name.
    if (project.containers.length > 0 && unlabeled.length === project.containers.length) continue;
    const labeled = project.containers.find((container) => container.labels[DIR_LABEL] !== undefined);
    const labels = labeled?.labels ?? {};
    const stateDir = labels[DIR_LABEL] ?? null;
    const instance = labels[INSTANCE_LABEL] ?? null;
    const network = labels[NETWORK_LABEL] ?? project.project.slice(PROJECT_PREFIX.length);
    networks.push({
      project: project.project,
      network,
      instance,
      stateDir,
      folder: stateDir === null ? null : dirname(dirname(stateDir)),
      containers: project.containers.length,
      running: project.containers.filter((container) => container.state === "running").length,
      volumes: project.volumes.map((name) => ({ name, bytes: sizes?.[name] ?? null })),
      networks: project.networks,
      orphaned: stateDir === null ? null : await whyOrphaned(stateDir, network, instance),
      ownerUnknown: project.containers.length === 0,
      unlabeled,
      discovered: project,
    });
  }
  return networks;
}

// "772 MB", "1.2 GB": decimal, as Docker prints disk sizes.
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ["kB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = "B";
  for (const next of units) {
    if (value < 1000) break;
    value /= 1000;
    unit = next;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

// The volumes' total, or null when any of them could not be sized.
export function volumeBytes(network: Pick<MachineNetwork, "volumes">): number | null {
  let total = 0;
  for (const volume of network.volumes) {
    if (volume.bytes === null) return null;
    total += volume.bytes;
  }
  return total;
}

function statusOf(network: MachineNetwork): string {
  if (network.containers === 0) return "no containers";
  if (network.running === 0) return "stopped";
  return network.running === network.containers ? "running" : `${network.running} of ${network.containers} up`;
}

function noteOf(network: MachineNetwork): string {
  if (network.ownerUnknown) return "owner unknown: no container says whose it is";
  const notes = [
    ...(network.orphaned === null ? [] : [`orphaned: ${network.orphaned}`]),
    ...(network.unlabeled.length === 0 ? [] : [`with containers that are not Sandtable's: ${network.unlabeled.join(", ")}`]),
  ];
  return notes.join("; ");
}

// What --orphaned deletes: orphaned networks whose every container is Sandtable's.
export function deletable(network: MachineNetwork): boolean {
  return network.orphaned !== null && !network.ownerUnknown && network.unlabeled.length === 0;
}

export function formatNetworks(networks: readonly MachineNetwork[]): string[] {
  if (networks.length === 0) return ["No Sandtable networks on this machine."];
  const rows = [
    ["NETWORK", "STATUS", "VOLUMES", "FOLDER"],
    ...networks.map((network) => {
      const bytes = volumeBytes(network);
      const folder = network.folder ?? "unknown";
      const note = noteOf(network);
      return [network.network, statusOf(network), bytes === null ? "unknown" : formatBytes(bytes), note === "" ? folder : `${folder}  (${note})`];
    }),
  ];
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  const lines = rows.map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]!))).join("  "));
  const sized = networks.map(volumeBytes);
  const total = sized.every((bytes) => bytes !== null) ? formatBytes(sized.reduce<number>((sum, bytes) => sum + (bytes ?? 0), 0)) : null;
  const orphans = networks.filter(deletable).length;
  lines.push(
    "",
    `${networks.length} ${networks.length === 1 ? "network" : "networks"}${total === null ? "" : `, ${total} in volumes`}.` +
      " sandtable down <folder> stops one and keeps its data, and sandtable destroy <folder> deletes it." +
      (orphans > 0 ? ` sandtable destroy --orphaned deletes the ${orphans} orphaned.` : ""),
  );
  return lines;
}

// What --orphaned deletes of one network, said before it does.
export function formatDeletion(network: MachineNetwork): string[] {
  const bytes = volumeBytes(network);
  return [
    `  ${network.network} (${network.project}), from ${network.stateDir ?? "an unknown folder"}: ${network.orphaned ?? ""}`,
    `    ${network.containers} ${network.containers === 1 ? "container" : "containers"}; volumes ${network.volumes.map((volume) => `${volume.name}${volume.bytes === null ? "" : ` (${formatBytes(volume.bytes)})`}`).join(", ") || "none"}${bytes === null ? "" : `, ${formatBytes(bytes)} of ledger data`}; networks ${network.networks.join(", ") || "none"}`,
  ];
}
