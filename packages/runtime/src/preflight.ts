// Pre-flight (PLAN.md section 3): before anything starts containers, check that Docker answers,
// that Compose is new enough, that Docker has the memory the network needs once running containers
// are counted, and that the network's loopback ports are free. Problems are written for a person
// reading them in the UI.

import { createServer } from "node:net";
import type { PreflightResult } from "@sandtable/model";
import type { CallOptions, DockerCli } from "./cli.ts";
import { compareVersions, parseInfo, parseStats, parseVersion, PROJECT_LABEL, type DockerInfo } from "./parse.ts";
import { mapLimit } from "./map-limit.ts";
import { DockerError } from "./run.ts";

export interface PreflightInput {
  neededMiB: number;
  ports: number[];
  minCompose: string;
  // Projects whose running containers count as available memory, because the operation replaces
  // them: the network's own hosts when a change restarts them.
  excludeProjects?: string[] | undefined;
}

export type PortStatus = "free" | "busy" | "denied" | "invalid" | "unknown";
export type PortProbe = (port: number) => Promise<PortStatus>;

// Tries to listen on 127.0.0.1:<port>, the address Docker publishes on, and closes again at once.
export function probeLoopbackPort(port: number): Promise<PortStatus> {
  if (!isPort(port)) return Promise.resolve("invalid");
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve("busy");
      else if (error.code === "EACCES" || error.code === "EPERM") resolve("denied");
      else resolve("unknown");
    });
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => server.close(() => resolve("free")));
  });
}

function isPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

const MIB = 1024 * 1024;
const PORT_PROBES_AT_ONCE = 64;

export async function runPreflight(cli: DockerCli, input: PreflightInput, probe: PortProbe, call: CallOptions = {}): Promise<PreflightResult> {
  const problems: string[] = [];
  const [info, compose, ports] = await Promise.all([readInfo(cli, call), checkCompose(cli, input.minCompose, call), checkPorts(input.ports, probe)]);

  let dockerMiB = 0;
  let availableMiB = 0;
  if ("problem" in info) {
    problems.push(info.problem);
  } else {
    dockerMiB = Math.floor(info.memTotalBytes / MIB);
    const used = await usedMemoryMiB(cli, input.excludeProjects ?? [], call);
    if (typeof used === "string") {
      problems.push(used);
    } else {
      availableMiB = Math.max(0, dockerMiB - used);
      if (input.neededMiB > availableMiB)
        problems.push(memoryProblem(input.neededMiB, dockerMiB, used, availableMiB, (input.excludeProjects ?? []).length > 0));
    }
  }
  // Without the docker command, Compose cannot be found either. Say it once.
  if (compose !== null && !problems.includes(compose)) problems.push(compose);
  problems.push(...ports.problems);

  return { ok: problems.length === 0, dockerMiB, availableMiB, neededMiB: input.neededMiB, busyPorts: ports.busy, problems };
}

function memoryProblem(needed: number, docker: number, used: number, available: number, excluding: boolean): string {
  const others = excluding ? "other running containers" : "running containers";
  if (used === 0)
    return `This network needs about ${needed} MiB of memory, and Docker has ${docker} MiB. Give Docker more memory in Docker Desktop's settings.`;
  return (
    `This network needs about ${needed} MiB of memory. Docker has ${docker} MiB, and ${others} already use ${used} MiB, which leaves ${available} MiB. ` +
    `Stop other containers, or give Docker more memory in Docker Desktop's settings.`
  );
}

const NOT_FOUND = "The docker command was not found. Install Docker Desktop, or make sure docker is on the PATH.";

function unreachable(error: unknown): string {
  if (error instanceof DockerError) {
    if (error.reason === "spawn") return NOT_FOUND;
    if (error.reason === "timeout") return "Docker did not answer in time. If Docker Desktop is starting, wait for it and try again.";
    if (error.reason === "aborted") return "The check was cancelled before Docker answered.";
    const first = error.stderr.trim().split("\n")[0] ?? "";
    return `Docker could not be reached${first === "" ? "" : `: ${first}`}. Start Docker Desktop and try again.`;
  }
  throw error;
}

async function readInfo(cli: DockerCli, call: CallOptions): Promise<DockerInfo | { problem: string }> {
  const args = ["info", "--format", "{{json .}}"];
  try {
    const result = await cli.ok(args, { ...call, kind: "read" });
    const info = cli.parse([cli.docker, ...args], result, parseInfo);
    if (!info.reachable) {
      const reason = info.errors[0] ?? "the Docker daemon did not report a version";
      return { problem: `Docker is not running, or this user cannot reach it. Start Docker Desktop and try again. Docker said: ${reason}` };
    }
    return info;
  } catch (error) {
    return { problem: unreachable(error) };
  }
}

// Null when Compose is at or above the minimum.
async function checkCompose(cli: DockerCli, minimum: string, call: CallOptions): Promise<string | null> {
  const wanted = parseVersion(minimum);
  if (wanted === null) return `The stack's minimum Compose version, ${JSON.stringify(minimum)}, is not a version number.`;
  const args = ["compose", "version", "--short"];
  let output: string;
  try {
    const result = await cli.run(args, { ...call, kind: "read" });
    if (result.code !== 0) {
      if (/not a docker command|unknown command/i.test(result.stderr))
        return "Docker Compose is not installed. It comes with Docker Desktop. On Linux, install the docker-compose-plugin package.";
      return `The Docker Compose version could not be read: ${result.stderr.trim().split("\n")[0] ?? ""}`;
    }
    output = result.stdout.trim();
  } catch (error) {
    return unreachable(error);
  }
  const found = parseVersion(output);
  if (found === null) return `The Docker Compose version could not be read from ${JSON.stringify(output)}.`;
  if (compareVersions(found, wanted) < 0) {
    return `Docker Compose ${found.join(".")} is older than ${minimum}, the oldest version this stack supports. Update Docker Desktop, or the Compose plugin.`;
  }
  return null;
}

// Memory used by running containers, in MiB, or a problem when it cannot be measured.
async function usedMemoryMiB(cli: DockerCli, excludeProjects: readonly string[], call: CallOptions): Promise<number | string> {
  try {
    const excluded: string[] = [];
    for (const project of excludeProjects) {
      excluded.push(...(await cli.containerIds([`label=${PROJECT_LABEL}=${project}`, "status=running"], call)));
    }
    const args = ["stats", "--no-stream", "--format", "{{json .}}"];
    const result = await cli.ok(args, { ...call, kind: "read" });
    const rows = cli.parse([cli.docker, ...args], result, parseStats);
    // `docker stats` prints short ids, `docker ps` may print long ones.
    const isExcluded = (id: string): boolean => excluded.some((other) => other.startsWith(id) || id.startsWith(other));
    const used = rows.filter((row) => !isExcluded(row.id)).reduce((sum, row) => sum + (row.memoryMiB ?? 0), 0);
    return Math.round(used);
  } catch (error) {
    if (error instanceof DockerError) return `The memory used by running containers could not be measured: ${error.message.split("\n")[0] ?? ""}`;
    throw error;
  }
}

interface PortCheck {
  busy: number[];
  problems: string[];
}

async function checkPorts(ports: readonly number[], probe: PortProbe): Promise<PortCheck> {
  const unique = [...new Set(ports)].sort((a, b) => a - b);
  const statuses = await mapLimit(unique, PORT_PROBES_AT_ONCE, (port) => (isPort(port) ? probe(port) : Promise.resolve<PortStatus>("invalid")));
  const by = (status: PortStatus): number[] => unique.filter((_, index) => statuses[index] === status);
  const busy = by("busy");
  const denied = by("denied");
  const unknown = by("unknown");
  const invalid = by("invalid");
  const problems: string[] = [];
  if (busy.length > 0) {
    problems.push(
      busy.length === 1
        ? `Port ${busy[0]} on 127.0.0.1 is in use by another program.`
        : `Ports ${listPorts(busy)} on 127.0.0.1 are in use by other programs. Stop them, or give this network another port base.`,
    );
  }
  if (denied.length > 0) problems.push(`${denied.length === 1 ? "Port" : "Ports"} ${listPorts(denied)} on 127.0.0.1 cannot be opened by this user.`);
  if (unknown.length > 0) problems.push(`${unknown.length === 1 ? "Port" : "Ports"} ${listPorts(unknown)} on 127.0.0.1 could not be checked.`);
  if (invalid.length > 0) problems.push(`${listPorts(invalid)} ${invalid.length === 1 ? "is not a valid port number" : "are not valid port numbers"}.`);
  return { busy: [...busy, ...denied, ...unknown].sort((a, b) => a - b), problems };
}

// "21001", "21001 and 21002", "21001, 21002 and 21075", and at most ten, then "and N more".
export function listPorts(ports: readonly number[]): string {
  const shown = ports.slice(0, 10).map(String);
  const more = ports.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}
