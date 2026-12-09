// The RuntimeDriver over the docker CLI (PLAN.md sections 6.3 and 9). It runs `docker compose`
// with a minimal environment, never passes a flag that answers a Compose prompt, never adds
// `--remove-orphans`, and never labels networks or volumes. Containers are found by label.

import type { ComposeProject, ContainerRun, ContainerStats, DiscoveredProject, ExecResult, PreflightResult, RuntimeDriver } from "@sandtable/model";
import { checkOperand, checkProjectName, checkService, createDockerCli, DEFAULT_TIMEOUTS, type CallOptions, type DockerCli, type Timeouts } from "./cli.ts";
import { byServiceThenName, listProjects } from "./discovery.ts";
import {
  compareStrings,
  IMAGE_INSPECT_FORMAT,
  mergeLogStreams,
  parseDfAvailableMiB,
  parseImageDigest,
  parseJson,
  parseStats,
  parseVolumeSizes,
  PROJECT_LABEL,
} from "./parse.ts";
import { probeLoopbackPort, runPreflight, type PortProbe, type PreflightInput } from "./preflight.ts";
import { createProcessRunner, DockerError, minimalEnv, type RunResult, type Runner } from "./run.ts";

export interface ExecOptions extends CallOptions {
  // Written to the command's standard input. Adds `-i`.
  input?: string | undefined;
  user?: string | undefined;
}

export interface LogsOptions extends CallOptions {
  // Anything `docker logs --since` accepts: an RFC 3339 time, a Unix time, or a duration such as 10m.
  since?: string | undefined;
  tail?: number | undefined;
}

// The RuntimeDriver, with the merged config's warnings and more options on exec and logs. The
// model's interface does not have those yet.
export interface ComposeDriver extends RuntimeDriver {
  preflight(input: PreflightInput, options?: CallOptions): Promise<PreflightResult>;
  mergedConfig(project: ComposeProject, options?: CallOptions): Promise<unknown>;
  // The merged config and what Compose warned about while merging it, such as a variable that is
  // not set and so became an empty string.
  inspectConfig(project: ComposeProject, options?: CallOptions): Promise<MergedConfig>;
  up(project: ComposeProject, options?: { services?: string[] | undefined } & CallOptions): Promise<void>;
  stop(project: ComposeProject, options?: CallOptions): Promise<void>;
  down(project: ComposeProject, options: { volumes: boolean } & CallOptions): Promise<void>;
  snapshot(project: string, options?: CallOptions): Promise<ContainerRun[]>;
  stats(project: string, options?: CallOptions): Promise<ContainerStats[]>;
  exec(container: string, argv: string[], options?: ExecOptions): Promise<ExecResult>;
  logs(container: string, options: LogsOptions): Promise<string[]>;
  imageDigests(images: string[], options?: CallOptions): Promise<Record<string, string | null>>;
  // Compose projects whose names start with `prefix`, with their containers, networks, and volumes.
  // Defaults to Sandtable's prefix, "st-".
  listProjects(prefix?: string, options?: CallOptions): Promise<DiscoveredProject[]>;
  // Every volume's size in bytes, by name. A volume Docker cannot size is absent.
  volumeSizes(options?: CallOptions): Promise<Record<string, number>>;
  // Removes what discovery found of a project, without its Compose files, which may be gone: its
  // containers, then its volumes, then its networks, by id and name. It deletes their data: only
  // after the person approved exactly what is listed (`sandtable destroy --orphaned`).
  removeDiscovered(project: DiscoveredProject, options?: CallOptions): Promise<void>;
}

export interface MergedConfig {
  config: unknown;
  warnings: string[];
}

export interface ComposeDriverOptions {
  // How commands are run. Tests pass a fake that records argv and answers with recorded output.
  run?: Runner;
  // The docker executable. Default: `docker`, looked up on the PATH of the minimal environment.
  docker?: string;
  // The environment every command gets. Default: the few variables Docker needs, from this process.
  baseEnv?: Record<string, string>;
  timeouts?: Partial<Timeouts>;
  probePort?: PortProbe;
}

export const DEFAULT_PROJECT_PREFIX = "st-";

// Errors `docker exec` and `docker logs` print when Docker itself failed, as opposed to the command
// running in the container.
const CLI_FAILURE =
  /^(Error response from daemon:|Error: No such container|request returned \d+|Cannot connect to the Docker daemon|failed to connect to the docker API)/m;

export function createComposeDriver(options: ComposeDriverOptions = {}): ComposeDriver {
  const cli: DockerCli = createDockerCli({
    run: options.run ?? createProcessRunner(),
    docker: options.docker ?? "docker",
    baseEnv: options.baseEnv ?? minimalEnv(),
    timeouts: { ...DEFAULT_TIMEOUTS, ...options.timeouts },
  });
  const probePort = options.probePort ?? probeLoopbackPort;

  const runningIds = (project: string, call: CallOptions): Promise<string[]> => cli.containerIds([`label=${PROJECT_LABEL}=${project}`, "status=running"], call);

  const inspectConfig = async (project: ComposeProject, call: CallOptions = {}): Promise<MergedConfig> => {
    const args = ["config", "--format", "json"];
    const result = await cli.compose(project, project.profiles, args, { ...call, kind: "config" });
    const config = cli.parse(cli.composeArgv(project, project.profiles, args), result, (stdout) => parseJson(stdout, "docker compose config"));
    const warnings = result.stderr
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    return { config, warnings };
  };

  return {
    preflight: (input, call = {}) => runPreflight(cli, input, probePort, call),

    inspectConfig,

    mergedConfig: async (project, call = {}) => (await inspectConfig(project, call)).config,

    async up(project, call = {}) {
      const services = call.services ?? [];
      services.forEach(checkService);
      await cli.compose(project, project.profiles, ["up", "-d", ...services], { signal: call.signal, timeoutMs: call.timeoutMs, kind: "up" });
    },

    // Every profile, so services started under any of them stop too.
    async stop(project, call = {}) {
      await cli.compose(project, project.allProfiles, ["stop"], { ...call, kind: "stop" });
    },

    async volumeSizes(call = {}) {
      const args = ["system", "df", "-v", "--format", "{{json .Volumes}}"];
      const result = await cli.ok(args, { ...call, kind: "read" });
      return cli.parse(["docker", ...args], result, parseVolumeSizes);
    },
    async removeDiscovered(project, call = {}) {
      const ids = project.containers.map((container) => container.id);
      [...ids, ...project.volumes, ...project.networks].forEach((value) => checkOperand(value, "container, volume, or network"));
      const options = { signal: call.signal, timeoutMs: call.timeoutMs, kind: "down" as const };
      if (ids.length > 0) await cli.ok(["rm", "--force", "--volumes", ...ids], options);
      if (project.volumes.length > 0) await cli.ok(["volume", "rm", ...project.volumes], options);
      if (project.networks.length > 0) await cli.ok(["network", "rm", ...project.networks], options);
    },
    async down(project, call) {
      await cli.compose(project, project.allProfiles, ["down", ...(call.volumes ? ["--volumes"] : [])], {
        signal: call.signal,
        timeoutMs: call.timeoutMs,
        kind: "down",
      });
    },

    async snapshot(project, call = {}) {
      checkProjectName(project);
      const ids = await cli.containerIds([`label=${PROJECT_LABEL}=${project}`], call);
      const containers = await cli.inspectContainers(ids, call);
      return containers
        .filter((container) => container.project === project)
        .map((container) => container.run)
        .sort(byServiceThenName);
    },

    async stats(project, call = {}) {
      checkProjectName(project);
      const read = async (): Promise<RunResult & { argv: string[] }> => {
        const ids = await runningIds(project, call);
        const args = ["stats", "--no-stream", "--format", "{{json .}}", ...ids];
        if (ids.length === 0) return { code: 0, stdout: "", stderr: "", argv: [cli.docker, ...args] };
        return { ...(await cli.run(args, { ...call, kind: "read" })), argv: [cli.docker, ...args] };
      };
      let result = await read();
      // A container that stopped between listing and measuring: list again, once.
      if (result.code !== 0 && /no such container/i.test(result.stderr)) result = await read();
      if (result.code !== 0) throw new DockerError({ argv: result.argv, reason: "exit", exitCode: result.code, stderr: result.stderr });
      // A container Docker could not measure ("--") is listed with null, which status shows as
      // unknown, never 0.
      const round = (value: number | null): number | null => (value === null ? null : Math.round(value));
      return cli
        .parse(result.argv, result, parseStats)
        .map((row) => ({ name: row.name, memoryMiB: round(row.memoryMiB), limitMiB: round(row.limitMiB) }))
        .sort((a, b) => compareStrings(a.name, b.name));
    },

    async exec(container, argv, call = {}) {
      checkOperand(container, "container name or id");
      if (argv.length === 0) throw new Error("exec needs a command to run");
      const args = ["exec", ...(call.input === undefined ? [] : ["-i"]), ...(call.user === undefined ? [] : ["--user", call.user]), container, ...argv];
      const result = await cli.run(args, { signal: call.signal, timeoutMs: call.timeoutMs, input: call.input, kind: "exec" });
      if (result.code !== 0 && result.stdout === "" && CLI_FAILURE.test(result.stderr)) {
        throw new DockerError({ argv: [cli.docker, ...args], reason: "exit", exitCode: result.code, stderr: result.stderr });
      }
      return { code: result.code, stdout: result.stdout, stderr: result.stderr };
    },

    async logs(container, call) {
      checkOperand(container, "container name or id");
      if (call.tail !== undefined && (!Number.isInteger(call.tail) || call.tail < 0)) throw new Error(`tail must be a non-negative integer, got ${call.tail}`);
      if (call.since !== undefined && (call.since === "" || call.since.startsWith("-")))
        throw new Error(`${JSON.stringify(call.since)} is not a valid --since value`);
      const args = [
        "logs",
        "--timestamps",
        ...(call.since === undefined ? [] : ["--since", call.since]),
        ...(call.tail === undefined ? [] : ["--tail", String(call.tail)]),
        container,
      ];
      const result = await cli.ok(args, { signal: call.signal, timeoutMs: call.timeoutMs, kind: "logs" });
      return mergeLogStreams(result.stdout, result.stderr);
    },

    async imageDigests(images, call = {}) {
      const digests: Record<string, string | null> = {};
      for (const image of [...new Set(images)]) {
        checkOperand(image, "image reference");
        const args = ["image", "inspect", "--format", IMAGE_INSPECT_FORMAT, image];
        const result = await cli.run(args, { ...call, kind: "read" });
        if (result.code === 0) {
          digests[image] = cli.parse([cli.docker, ...args], result, (stdout) => parseImageDigest(image, stdout));
        } else if (/no such image/i.test(result.stderr)) {
          digests[image] = null;
        } else {
          throw new DockerError({ argv: [cli.docker, ...args], reason: "exit", exitCode: result.code, stderr: result.stderr });
        }
      }
      return digests;
    },

    // `df` inside a throwaway container: its root is on the disk Docker stores everything on. The
    // container has no network, is removed when it exits, and its image is never pulled.
    async freeDiskMiB(image, call = {}) {
      checkOperand(image, "image reference");
      const args = ["run", "--rm", "--pull", "never", "--network", "none", "--entrypoint", "df", image, "-Pk", "/"];
      try {
        const result = await cli.run(args, { ...call, kind: "exec" });
        return result.code === 0 ? parseDfAvailableMiB(result.stdout) : null;
      } catch {
        return null;
      }
    },

    listProjects: (prefix = DEFAULT_PROJECT_PREFIX, call = {}) => listProjects(cli, prefix, call),
  };
}
