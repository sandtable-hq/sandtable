// Docker helpers for experiments E17 and E18 (PLAN.md section 18, phase A0): reading what is local,
// and starting and removing the experiments' own throwaway containers.
//
// Rules this module enforces, from AGENTS.md and the A0 runbook's contract:
//   - It starts only containers named st-qual-a0-e<NN>-<role>, labeled sandtable.qual=a0 and
//     sandtable.experiment=E<NN>, with --rm and --pull never. Pulling is a separate, explicit call.
//   - It removes only such containers, after reading their label back.
//   - Published ports are on 127.0.0.1 only.
//   - Secret values (tokens, passwords) never go on a command line: a variable named in `secretEnv`
//     is passed as `-e NAME`, and its value reaches the docker CLI through the CLI's own environment.
// It never names, lists, or touches anything else on the machine.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { StackManifestSchema, type StackManifest } from "@sandtable/model";
import { stackCacheDir } from "@sandtable/runtime";
import { redact } from "../harness/findings.ts";

export const THROWAWAY_PREFIX = "st-qual-a0-e";
export const THROWAWAY_LABEL = "sandtable.qual";

export interface DockerResult {
  // Null when the process was killed on timeout or could not start.
  code: number | null;
  stdout: string;
  stderr: string;
}

// Runs the docker CLI. `env` is added to the CLI's environment, which is how secret values reach a
// container without appearing in its arguments.
export function docker(args: readonly string[], options: { env?: Record<string, string>; timeoutMs?: number } = {}): Promise<DockerResult> {
  return new Promise((resolve) => {
    const child = spawn("docker", [...args], { env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 60_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

// The Docker server's version, or null when Docker does not answer.
export async function dockerServerVersion(): Promise<string | null> {
  const result = await docker(["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 20_000 });
  return result.code === 0 ? result.stdout.trim() || null : null;
}

// Whether an image is local, and its size on disk, read-only.
export async function imageInfo(ref: string): Promise<{ local: boolean; sizeMB: number | null; architecture: string | null }> {
  const result = await docker(["image", "inspect", "--format", "{{.Size}} {{.Architecture}}", ref], { timeoutMs: 20_000 });
  if (result.code !== 0) return { local: false, sizeMB: null, architecture: null };
  const [size, architecture] = result.stdout.trim().split(/\s+/);
  const bytes = Number(size);
  return { local: true, sizeMB: Number.isFinite(bytes) ? Math.round(bytes / 1e6) : null, architecture: architecture ?? null };
}

// Names of running containers carrying every label given, such as a network's canton host:
// { "sandtable.network": "qual-a0", "com.docker.compose.service": "canton" }.
export async function containersWithLabels(labels: Record<string, string>): Promise<string[]> {
  const filters = Object.entries(labels).flatMap(([key, value]) => ["--filter", `label=${key}=${value}`]);
  const result = await docker(["ps", ...filters, "--format", "{{.Names}}"], { timeoutMs: 20_000 });
  if (result.code !== 0) return [];
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

// The compose service of each running container of a Sandtable network, by its labels.
export async function servicesOfNetwork(network: string): Promise<string[]> {
  const result = await docker(["ps", "--filter", `label=sandtable.network=${network}`, "--format", '{{.Label "com.docker.compose.service"}}'], {
    timeoutMs: 20_000,
  });
  if (result.code !== 0) return [];
  return [
    ...new Set(
      result.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ].sort();
}

// The Docker networks a container is attached to.
export async function networksOf(container: string): Promise<string[]> {
  const result = await docker(["inspect", "--format", "{{json .NetworkSettings.Networks}}", container], { timeoutMs: 20_000 });
  if (result.code !== 0) return [];
  try {
    return Object.keys(JSON.parse(result.stdout) as Record<string, unknown>).sort();
  } catch {
    return [];
  }
}

export interface ThrowawaySpec {
  // st-qual-a0-e<NN>-<role>.
  name: string;
  experiment: string;
  image: string;
  // Values that are not secret, passed as -e NAME=value.
  env?: Record<string, string>;
  // Names of secret variables, passed as -e NAME. Their values go in `secretValues` of runThrowaway.
  secretEnv?: readonly string[];
  publish?: readonly { hostPort: number; containerPort: number }[];
  network?: string;
  memoryMB?: number;
  command?: readonly string[];
  // False keeps a container that exits, so its log can be read; removeThrowaway removes it later.
  // Default true (--rm).
  autoRemove?: boolean;
}

export function throwawayName(experiment: string, role: string): string {
  if (!/^E\d+$/.test(experiment)) throw new Error(`"${experiment}" is not an experiment name`);
  if (!/^[a-z][a-z0-9-]*$/.test(role)) throw new Error(`"${role}" is not a container role`);
  return `${THROWAWAY_PREFIX}${experiment.slice(1)}-${role}`;
}

export function isThrowawayName(name: string): boolean {
  return /^st-qual-a0-e\d+-[a-z][a-z0-9-]*$/.test(name);
}

// The `docker run` arguments for a throwaway container. Pure, so its rules are tested without Docker.
export function runArgs(spec: ThrowawaySpec): string[] {
  if (!isThrowawayName(spec.name)) throw new Error(`"${spec.name}" is not a throwaway container name (${THROWAWAY_PREFIX}<NN>-<role>)`);
  if (!spec.name.startsWith(throwawayName(spec.experiment, "x").slice(0, -1))) throw new Error(`"${spec.name}" does not belong to ${spec.experiment}`);
  const args = [
    "run",
    ...(spec.autoRemove === false ? [] : ["--rm"]),
    "--detach",
    "--pull",
    "never",
    "--name",
    spec.name,
    "--label",
    `${THROWAWAY_LABEL}=a0`,
    "--label",
    `sandtable.experiment=${spec.experiment}`,
  ];
  if (spec.memoryMB !== undefined) args.push("--memory", `${spec.memoryMB}m`);
  if (spec.network !== undefined) args.push("--network", spec.network);
  for (const port of spec.publish ?? []) args.push("--publish", `127.0.0.1:${port.hostPort}:${port.containerPort}`);
  for (const [name, value] of Object.entries(spec.env ?? {})) {
    if ((spec.secretEnv ?? []).includes(name)) throw new Error(`${name} is secret and must not be passed with its value`);
    args.push("--env", `${name}=${value}`);
  }
  for (const name of spec.secretEnv ?? []) args.push("--env", name);
  args.push(spec.image, ...(spec.command ?? []));
  return args;
}

// Starts a throwaway container. A leftover with the same name from an earlier run of the same
// experiment is removed first. Returns the docker CLI's answer, redacted.
export async function runThrowaway(spec: ThrowawaySpec, secretValues: Record<string, string> = {}): Promise<DockerResult> {
  for (const name of Object.keys(secretValues)) if (!(spec.secretEnv ?? []).includes(name)) throw new Error(`${name} is not declared in secretEnv`);
  await removeThrowaway(spec.name);
  const result = await docker(runArgs(spec), { env: secretValues, timeoutMs: 120_000 });
  return { code: result.code, stdout: result.stdout.trim(), stderr: redact(result.stderr.trim()) };
}

// Removes one of the experiments' own containers, and its anonymous volumes: they hold nothing but
// this run's copy. Refuses any other name, and any container without the label this module sets.
export async function removeThrowaway(name: string): Promise<"removed" | "absent" | "refused"> {
  if (!isThrowawayName(name)) return "refused";
  const label = await docker(["inspect", "--format", `{{index .Config.Labels "${THROWAWAY_LABEL}"}}`, name], { timeoutMs: 20_000 });
  if (label.code !== 0) return "absent";
  if (label.stdout.trim() !== "a0") return "refused";
  const removed = await docker(["rm", "--force", "--volumes", name], { timeoutMs: 60_000 });
  return removed.code === 0 ? "removed" : "refused";
}

export async function execIn(container: string, command: readonly string[], timeoutMs = 60_000): Promise<DockerResult> {
  if (!isThrowawayName(container)) throw new Error(`exec only runs in the experiments' own containers, not "${container}"`);
  const result = await docker(["exec", container, ...command], { timeoutMs });
  return { code: result.code, stdout: result.stdout, stderr: redact(result.stderr) };
}

// The last lines of a throwaway container's output, redacted.
export async function logsOf(container: string, lines = 80): Promise<string> {
  if (!isThrowawayName(container)) return "";
  const result = await docker(["logs", "--tail", String(lines), container], { timeoutMs: 20_000 });
  return redact(`${result.stdout}${result.stderr}`);
}

// Whether a container exists and runs, read-only.
export async function isRunning(container: string): Promise<boolean> {
  const result = await docker(["inspect", "--format", "{{.State.Running}}", container], { timeoutMs: 20_000 });
  return result.code === 0 && result.stdout.trim() === "true";
}

// Memory each of the experiments' own containers uses now, from docker stats.
export async function memoryOf(containers: readonly string[]): Promise<Record<string, string>> {
  const own = containers.filter(isThrowawayName);
  if (own.length === 0) return {};
  const result = await docker(["stats", "--no-stream", "--format", "{{.Name}} {{.MemUsage}}", ...own], { timeoutMs: 30_000 });
  const usage: Record<string, string> = {};
  for (const line of result.stdout.split("\n")) {
    const [name, ...rest] = line.trim().split(" ");
    if (name && rest.length > 0) usage[name] = rest.join(" ");
  }
  return usage;
}

// Pulls one image. Only called when the person running the experiment allowed it.
export async function pullImage(ref: string, timeoutMs = 20 * 60_000): Promise<{ ok: boolean; ms: number; detail: string }> {
  const started = Date.now();
  const result = await docker(["pull", "--quiet", ref], { timeoutMs });
  return { ok: result.code === 0, ms: Date.now() - started, detail: redact((result.code === 0 ? result.stdout : result.stderr).trim().slice(-300)) };
}

// The image's manifest read from its registry with no credentials at all: DOCKER_CONFIG points at an
// empty folder, so no stored login is used. Nothing is pulled. Answers whether anyone can pull it.
export async function anonymousManifest(ref: string, emptyConfigDir: string): Promise<{ readable: boolean; verbose: unknown; detail: string }> {
  const result = await docker(["manifest", "inspect", "--verbose", ref], { env: { DOCKER_CONFIG: emptyConfigDir }, timeoutMs: 60_000 });
  if (result.code !== 0) return { readable: false, verbose: null, detail: redact(result.stderr.trim().slice(-300)) };
  try {
    return { readable: true, verbose: JSON.parse(result.stdout) as unknown, detail: "" };
  } catch {
    return { readable: true, verbose: null, detail: "the manifest is not JSON" };
  }
}

// Compressed size per platform from `docker manifest inspect --verbose`: one entry, or a list for a
// multi-platform image, each with its platform and the layers of its OCI or Docker v2 manifest.
export function compressedSizes(verbose: unknown): Record<string, number> {
  const sizes: Record<string, number> = {};
  for (const entry of Array.isArray(verbose) ? verbose : [verbose]) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const platform = (record.Descriptor as { platform?: { os?: string; architecture?: string } } | undefined)?.platform;
    if (!platform?.os || !platform.architecture || platform.architecture === "unknown") continue;
    const manifest = (record.OCIManifest ?? record.SchemaV2Manifest) as { layers?: { size?: number }[] } | undefined;
    const bytes = (manifest?.layers ?? []).reduce((sum, layer) => sum + (layer.size ?? 0), 0);
    sizes[`${platform.os}/${platform.architecture}`] = Math.round(bytes / 1e6);
  }
  return sizes;
}

// ---- The stack --------------------------------------------------------------------------------

export interface StackFacts {
  manifest: StackManifest;
  // Upstream's localnet/compose.env from the stack's cache, or null when it is not there.
  composeEnv: string | null;
}

// The stack manifest from stacks/<id>.json and upstream's compose.env from a daemon's cache
// (<project>/.sandtable/cache/upstream/<stack>/localnet/compose.env, verified by the daemon when it
// started). A daemon keeps its cache in its project's folder, the spec's folder, so the network's own
// folder comes first: in the first live run only the repository's root was tried, which has none.
export async function readStack(root: string, stackId: string, projectDirs: readonly string[] = []): Promise<StackFacts> {
  const manifest = StackManifestSchema.parse(JSON.parse(await readFile(join(root, "stacks", `${stackId}.json`), "utf8")));
  for (const dir of [...projectDirs, root]) {
    const path = join(stackCacheDir(manifest, join(dir, ".sandtable", "cache", "upstream")), "localnet", "compose.env");
    const composeEnv = await readFile(path, "utf8").catch(() => null);
    if (composeEnv !== null) return { manifest, composeEnv };
  }
  return { manifest, composeEnv: null };
}

// The default a Compose env file gives a variable written NAME=${NAME:-default}, or NAME=value.
// Comments after the value are dropped. Null when the file does not set it.
export function composeEnvDefault(text: string, name: string): string | null {
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith(`${name}=`)) continue;
    let value = line.slice(name.length + 1).replace(/\s+#.*$/, "");
    const fallback = new RegExp(`^\\$\\{${name}:?-(.*)\\}$`).exec(value);
    if (fallback) value = fallback[1] ?? "";
    return value.replace(/^"(.*)"$/, "$1");
  }
  return null;
}

// An image of the stack: upstream's IMAGE_REPO default plus the image name and the stack's Splice
// version, as upstream's compose.yaml writes "${IMAGE_REPO}<name>:${IMAGE_TAG}" and the shared layout
// sets IMAGE_TAG to the stack's Splice version (layouts/shared/src/render.ts).
export function stackImage(composeEnv: string, name: string, spliceVersion: string): string | null {
  const repo = composeEnvDefault(composeEnv, "IMAGE_REPO");
  return repo === null ? null : `${repo}${name}:${spliceVersion}`;
}

// Upstream's Postgres image: "postgres:${POSTGRES_VERSION}" in localnet/compose.yaml.
export function stackPostgresImage(composeEnv: string): string | null {
  const version = composeEnvDefault(composeEnv, "POSTGRES_VERSION");
  return version === null ? null : `postgres:${version}`;
}
