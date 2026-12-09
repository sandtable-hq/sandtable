// Parsers for what the docker CLI prints. Each throws `OutputError` on output it does not
// recognize, so a caller reports unknown instead of reading a malformed line as "nothing there".

import type { ContainerRun } from "@sandtable/model";

export class OutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutputError";
  }
}

type Json = Record<string, unknown>;

function object(value: unknown, what: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new OutputError(`${what} is not a JSON object`);
  return value as Json;
}

function string(row: Json, key: string, what: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new OutputError(`${what}: ${key} is not a string`);
  return value;
}

function number(row: Json, key: string, what: string): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new OutputError(`${what}: ${key} is not a number`);
  return value;
}

export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new OutputError(`${what} is not valid JSON: ${(error as Error).message}`);
  }
}

// Plain code-point order, the same on every machine, unlike localeCompare.
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// One JSON value per line, as `--format '{{json .}}'` prints. Blank lines are skipped.
export function jsonLines(text: string, what: string): Json[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line, index) => object(parseJson(line, `${what}, line ${index + 1}`), `${what}, line ${index + 1}`));
}

// ---------------------------------------------------------------------------------------------
// docker ps, with the template below. `{{json .}}` would include the Size field, and for that the
// CLI asks the daemon to compute every container's disk usage: the recorded request in
// testdata/recorded/docker-ps.daemon-down.err ends in `size=1`. The template asks for three fields.

export const PS_FORMAT = '{"ID":{{json .ID}},"Names":{{json .Names}},"State":{{json .State}}}';

export interface PsRow {
  id: string;
  names: string;
  state: string;
}

export function parsePs(text: string): PsRow[] {
  return jsonLines(text, "docker ps").map((row) => ({
    id: string(row, "ID", "docker ps"),
    names: string(row, "Names", "docker ps"),
    state: string(row, "State", "docker ps"),
  }));
}

// ---------------------------------------------------------------------------------------------
// docker inspect --type container, with the template below: only what the driver reads, one JSON
// object per line, and nothing from the container's environment, which holds secrets.

// `.State` is printed whole and its health read here: Docker renders inspect templates against the
// JSON with missing keys as errors, so `.State.Health` fails the whole command for any container
// without a healthcheck (found by recording real output; Docker 29). `.State` holds no environment.
export const CONTAINER_INSPECT_FORMAT =
  '{"id":{{json .Id}},"name":{{json .Name}},"state":{{json .State.Status}},"exitCode":{{json .State.ExitCode}},' +
  '"startedAt":{{json .State.StartedAt}},"stateDetail":{{json .State}},"labels":{{json .Config.Labels}}}';

export interface InspectedContainer {
  run: ContainerRun;
  project: string | null;
  labels: Record<string, string>;
}

export const PROJECT_LABEL = "com.docker.compose.project";
export const SERVICE_LABEL = "com.docker.compose.service";

const HEALTH: readonly string[] = ["healthy", "unhealthy", "starting"];

export function parseContainerInspect(text: string): InspectedContainer[] {
  return jsonLines(text, "docker inspect").map((row) => {
    const what = "docker inspect";
    const rawLabels = row["labels"] ?? null;
    const labels: Record<string, string> = {};
    if (rawLabels !== null) {
      for (const [key, value] of Object.entries(object(rawLabels, `${what}: labels`))) {
        if (typeof value === "string") labels[key] = value;
      }
    }
    const detail = object(row["stateDetail"] ?? null, `${what}: stateDetail`);
    const healthObject = detail["Health"];
    const health = healthObject === undefined || healthObject === null ? null : object(healthObject, `${what}: State.Health`)["Status"];
    if (health !== null && typeof health !== "string") throw new OutputError(`${what}: State.Health.Status is not a string`);
    return {
      run: {
        // Docker prefixes container names with a slash.
        name: string(row, "name", what).replace(/^\//, ""),
        service: labels[SERVICE_LABEL] ?? "",
        id: string(row, "id", what),
        state: string(row, "state", what),
        exitCode: number(row, "exitCode", what),
        startedAt: string(row, "startedAt", what),
        health: health !== null && HEALTH.includes(health) ? (health as ContainerRun["health"]) : null,
      },
      project: labels[PROJECT_LABEL] ?? null,
      labels,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// docker stats --no-stream --format '{{json .}}'

export interface StatsRow {
  id: string;
  name: string;
  // Null when Docker could not measure the container and printed "--".
  memoryMiB: number | null;
  limitMiB: number | null;
}

export function parseStats(text: string): StatsRow[] {
  return jsonLines(text, "docker stats").map((row) => {
    const usage = string(row, "MemUsage", "docker stats");
    const [used, limit] = usage.split("/").map((part) => part.trim());
    return {
      id: string(row, "ID", "docker stats"),
      name: string(row, "Name", "docker stats"),
      memoryMiB: used === undefined || used === "--" ? null : toMiB(used),
      limitMiB: limit === undefined || limit === "--" ? null : toMiB(limit),
    };
  });
}

const UNIT_BYTES: Record<string, number> = {
  B: 1,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
  PiB: 1024 ** 5,
  kB: 1000,
  KB: 1000,
  MB: 1000 ** 2,
  GB: 1000 ** 3,
  TB: 1000 ** 4,
  PB: 1000 ** 5,
};

// "1.5GiB", "512MiB", "980kB", "0B". Docker prints memory in binary units and network and disk
// figures in decimal ones; both are read exactly.
export function toMiB(text: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*([A-Za-z]+)$/.exec(text.trim());
  const factor = match?.[2] === undefined ? undefined : UNIT_BYTES[match[2]];
  if (match === null || factor === undefined) throw new OutputError(`not a memory size: ${JSON.stringify(text)}`);
  return (Number(match[1]) * factor) / 1024 ** 2;
}

// ---------------------------------------------------------------------------------------------
// docker system df -v --format '{{json .Volumes}}'
//
// Every volume with its size as Docker prints it, such as "772.1MB". A volume Docker could not size
// says "N/A" or nothing: it is left out, never taken as zero.

export function parseVolumeSizes(text: string): Record<string, number> {
  const rows = parseJson(text, "docker system df volumes");
  if (!Array.isArray(rows)) throw new OutputError("docker system df volumes is not a list");
  const sizes: Record<string, number> = {};
  for (const row of rows) {
    if (typeof row !== "object" || row === null) throw new OutputError("a docker system df volume is not an object");
    const { Name: name, Size: size } = row as { Name?: unknown; Size?: unknown };
    if (typeof name !== "string" || name === "") throw new OutputError("a docker system df volume has no name");
    if (typeof size !== "string" || !/^\d/.test(size.trim())) continue;
    sizes[name] = Math.round(toMiB(size) * 1024 ** 2);
  }
  return sizes;
}

// ---------------------------------------------------------------------------------------------
// docker info --format '{{json .}}''
//
// The CLI exits 0 even when the daemon cannot be reached, and reports that in ServerErrors
// (testdata/recorded/docker-info.daemon-down.out).

export interface DockerInfo {
  reachable: boolean;
  serverVersion: string;
  memTotalBytes: number;
  errors: string[];
}

export function parseInfo(text: string): DockerInfo {
  const row = object(parseJson(text.trim(), "docker info"), "docker info");
  const serverErrors = row["ServerErrors"];
  const errors = Array.isArray(serverErrors) ? serverErrors.filter((entry): entry is string => typeof entry === "string") : [];
  const serverVersion = typeof row["ServerVersion"] === "string" ? row["ServerVersion"] : "";
  const memTotalBytes = typeof row["MemTotal"] === "number" ? row["MemTotal"] : 0;
  return { reachable: errors.length === 0 && serverVersion !== "", serverVersion, memTotalBytes, errors };
}

// ---------------------------------------------------------------------------------------------
// Versions

// "5.3.1", "v2.29.1-desktop.1", "2.26.0". Null when no version number is found.
export function parseVersion(text: string): number[] | null {
  const match = /(\d+(?:\.\d+)*)/.exec(text);
  return match?.[1] === undefined ? null : match[1].split(".").map(Number);
}

// Numeric comparison, part by part. Missing parts count as zero, so 2.26 equals 2.26.0.
export function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------
// docker image inspect, with the template below.

export const IMAGE_INSPECT_FORMAT = '{"id":{{json .Id}},"repoDigests":{{json .RepoDigests}}}';

const DIGEST = /^sha256:[0-9a-f]{64}$/;

// The repository part of an image reference: everything before the tag or digest.
export function repositoryOf(reference: string): string {
  const withoutDigest = reference.split("@")[0] ?? reference;
  const lastSlash = withoutDigest.lastIndexOf("/");
  const lastColon = withoutDigest.lastIndexOf(":");
  return lastColon > lastSlash ? withoutDigest.slice(0, lastColon) : withoutDigest;
}

// The registry digest of the local copy of `reference`: the repo digest for the same repository,
// else the first repo digest, else the image id for an image that never came from a registry.
export function parseImageDigest(reference: string, text: string): string {
  const row = object(parseJson(text.trim(), "docker image inspect"), "docker image inspect");
  const id = string(row, "id", "docker image inspect");
  const raw = row["repoDigests"];
  const repoDigests = Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : [];
  const repository = repositoryOf(reference);
  const chosen = repoDigests.find((entry) => entry.slice(0, entry.indexOf("@")) === repository) ?? repoDigests[0];
  const digest = chosen === undefined ? id : chosen.slice(chosen.indexOf("@") + 1);
  if (!DIGEST.test(digest)) throw new OutputError(`docker image inspect: ${JSON.stringify(digest)} is not a sha256 digest`);
  return digest;
}

// ---------------------------------------------------------------------------------------------
// docker network ls and docker volume ls, --format '{{json .}}'. Their Labels field is one string,
// "key=value,key=value". A value may itself contain commas, so a piece without "=" belongs to the
// value before it.

export function parseLabelList(text: string): Record<string, string> {
  const labels: Record<string, string> = {};
  let last: string | undefined;
  for (const piece of text === "" ? [] : text.split(",")) {
    const equals = piece.indexOf("=");
    if (equals <= 0 && last !== undefined) {
      labels[last] = `${labels[last] ?? ""},${piece}`;
      continue;
    }
    const key = equals < 0 ? piece : piece.slice(0, equals);
    labels[key] = equals < 0 ? "" : piece.slice(equals + 1);
    last = key;
  }
  return labels;
}

export interface ResourceRow {
  name: string;
  labels: Record<string, string>;
}

export function parseResourceList(text: string, what: string): ResourceRow[] {
  return jsonLines(text, what).map((row) => ({
    name: string(row, "Name", what),
    labels: parseLabelList(typeof row["Labels"] === "string" ? row["Labels"] : ""),
  }));
}

// ---------------------------------------------------------------------------------------------
// docker logs --timestamps
//
// The container's stdout and stderr arrive on separate pipes. Every line starts with a fixed-width
// RFC 3339 timestamp, so the two are merged back into one stream by time.

export function mergeLogStreams(stdout: string, stderr: string): string[] {
  const a = splitLines(stdout);
  const b = splitLines(stderr);
  const merged: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const left = a[i];
    const right = b[j];
    if (right === undefined || (left !== undefined && timestampOf(left) <= timestampOf(right))) {
      merged.push(left as string);
      i += 1;
    } else {
      merged.push(right);
      j += 1;
    }
  }
  return merged;
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function timestampOf(line: string): string {
  const space = line.indexOf(" ");
  return space < 0 ? line : line.slice(0, space);
}

// Splits a line from `logs` into Docker's timestamp and the text the container wrote.
export function splitLogLine(line: string): { at: string | null; text: string } {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})) ?(.*)$/s.exec(line);
  return match === null ? { at: null, text: line } : { at: match[1] ?? null, text: match[2] ?? "" };
}

// The available space of the one filesystem `df -Pk <path>` reports, in MiB. POSIX output: a header,
// then "Filesystem 1024-blocks Used Available Capacity Mounted-on". Null when it is not that.
export function parseDfAvailableMiB(stdout: string): number | null {
  const lines = stdout
    .trim()
    .split("\n")
    .filter((line) => line.trim() !== "");
  if (lines.length < 2 || !/^Filesystem\s/.test(lines[0] ?? "")) return null;
  const fields = (lines[lines.length - 1] ?? "").trim().split(/\s+/);
  // The filesystem's name may hold spaces, so the numbers are read from the end.
  const available = fields.length >= 6 ? Number(fields[fields.length - 3]) : Number.NaN;
  return Number.isFinite(available) && available >= 0 ? Math.floor(available / 1024) : null;
}
