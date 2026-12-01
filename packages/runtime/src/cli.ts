// The docker CLI as the driver uses it: every call through the injected runner, with the minimal
// environment, a timeout, and an optional AbortSignal. Compose calls always start with the same
// arguments in the same order.

import { isAbsolute } from "node:path";
import type { ComposeProject } from "@sandtable/model";
import { DockerError, PASSED_VARIABLES, type RunResult, type Runner } from "./run.ts";
import { CONTAINER_INSPECT_FORMAT, OutputError, parseContainerInspect, parsePs, PS_FORMAT, type InspectedContainer } from "./parse.ts";

export interface Timeouts {
  // ps, inspect, stats, info, version, image inspect, network and volume listings.
  read: number;
  config: number;
  // Includes pulling images that are not present yet.
  up: number;
  stop: number;
  down: number;
  exec: number;
  logs: number;
}

export const DEFAULT_TIMEOUTS: Timeouts = {
  read: 30_000,
  config: 60_000,
  up: 30 * 60_000,
  stop: 5 * 60_000,
  down: 10 * 60_000,
  exec: 5 * 60_000,
  logs: 60_000,
};

export interface CallOptions {
  signal?: AbortSignal | undefined;
  // Overrides the default timeout for this one call.
  timeoutMs?: number | undefined;
}

interface Call extends CallOptions {
  kind: keyof Timeouts;
  input?: string | undefined;
}

// Flags that answer a Compose prompt or remove what the driver was not asked to remove. The driver
// never builds them, and refuses to run a command that contains one (PLAN.md section 6.3).
export const FORBIDDEN_COMPOSE_FLAGS: readonly string[] = ["-y", "--yes", "--remove-orphans", "--rmi", "--force-recreate"];

export interface DockerCli {
  readonly docker: string;
  run(args: readonly string[], call: Call): Promise<RunResult>;
  // Throws a DockerError when the command exits non-zero.
  ok(args: readonly string[], call: Call): Promise<RunResult>;
  composeArgv(project: ComposeProject, profiles: readonly string[], args: readonly string[]): string[];
  compose(project: ComposeProject, profiles: readonly string[], args: readonly string[], call: Call): Promise<RunResult>;
  // IDs of containers matching every filter, stopped ones included.
  containerIds(filters: readonly string[], call: CallOptions): Promise<string[]>;
  // Containers that disappear between listing and inspecting are left out.
  inspectContainers(ids: readonly string[], call: CallOptions): Promise<InspectedContainer[]>;
  // Runs `read` on the output of a successful call, and turns a parse failure into a DockerError.
  parse<T>(argv: readonly string[], result: RunResult, read: (stdout: string) => T): T;
}

export interface DockerCliOptions {
  run: Runner;
  docker: string;
  baseEnv: Record<string, string>;
  timeouts: Timeouts;
}

const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]*$/;
const PROFILE_OR_SERVICE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Variables the docker CLI or Compose read as settings. COMPOSE_REMOVE_ORPHANS, for example, would
// act like --remove-orphans, and COMPOSE_PROFILES would change what stop and down reach. Upstream's
// own variables, such as DOCKER_NETWORK, are not settings and may be set.
const RESERVED_VARIABLES: readonly string[] = [...PASSED_VARIABLES, "DOCKER_DEFAULT_PLATFORM", "DOCKER_API_VERSION"];

// Checks what the driver puts on a command line. Everything a layout renders is absolute, so the
// command does not depend on the daemon's working directory.
export function checkProject(project: ComposeProject): void {
  const problems: string[] = [];
  if (!PROJECT_NAME.test(project.project)) problems.push(`project name ${JSON.stringify(project.project)} is not a valid Compose project name`);
  if (!isAbsolute(project.projectDirectory)) problems.push(`project directory ${project.projectDirectory} is not an absolute path`);
  if (project.files.length === 0) problems.push("no compose files");
  for (const file of [...project.files, ...project.envFiles]) {
    if (!isAbsolute(file)) problems.push(`${file} is not an absolute path`);
  }
  for (const profile of [...project.profiles, ...project.allProfiles]) {
    if (!PROFILE_OR_SERVICE.test(profile)) problems.push(`${JSON.stringify(profile)} is not a valid profile name`);
  }
  for (const profile of project.profiles) {
    if (!project.allProfiles.includes(profile))
      problems.push(`profile ${profile} is missing from allProfiles, so stop and down would leave its services behind`);
  }
  for (const key of Object.keys(project.env)) {
    if (!VARIABLE.test(key)) problems.push(`${JSON.stringify(key)} is not a valid variable name`);
    else if (key.startsWith("COMPOSE_") || RESERVED_VARIABLES.includes(key))
      problems.push(`${key} changes how docker or Compose itself runs, so a project cannot set it`);
  }
  if (problems.length > 0) throw new Error(`invalid Compose project ${project.project}: ${problems.join("; ")}`);
}

export function checkProjectName(project: string): void {
  if (!PROJECT_NAME.test(project)) throw new Error(`${JSON.stringify(project)} is not a valid Compose project name`);
}

export function checkService(service: string): void {
  if (!PROFILE_OR_SERVICE.test(service)) throw new Error(`${JSON.stringify(service)} is not a valid service name`);
}

// A container name, an image reference: never something the CLI would read as a flag.
export function checkOperand(value: string, what: string): void {
  if (value === "" || value.startsWith("-") || /\s/.test(value)) throw new Error(`${JSON.stringify(value)} is not a valid ${what}`);
}

export function assertNoForbiddenFlags(argv: readonly string[]): void {
  for (const arg of argv) {
    if (FORBIDDEN_COMPOSE_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`))) {
      throw new Error(`refusing to run a Compose command with ${arg}`);
    }
  }
}

const NO_SUCH_CONTAINER = /no such (container|object)/i;

export function createDockerCli(options: DockerCliOptions): DockerCli {
  const { run, docker, baseEnv, timeouts } = options;

  const exec = (argv: readonly string[], env: Record<string, string>, call: Call): Promise<RunResult> =>
    run(argv, { env, timeoutMs: call.timeoutMs ?? timeouts[call.kind], signal: call.signal, input: call.input });

  const fail = (argv: readonly string[], result: RunResult): never => {
    throw new DockerError({ argv, reason: "exit", exitCode: result.code, stderr: result.stderr });
  };

  const cli: DockerCli = {
    docker,

    run: (args, call) => exec([docker, ...args], baseEnv, call),

    async ok(args, call) {
      const argv = [docker, ...args];
      const result = await exec(argv, baseEnv, call);
      if (result.code !== 0) fail(argv, result);
      return result;
    },

    composeArgv(project, profiles, args) {
      checkProject(project);
      const argv = [
        docker,
        "compose",
        "-p",
        project.project,
        "--project-directory",
        project.projectDirectory,
        ...project.files.flatMap((file) => ["-f", file]),
        ...project.envFiles.flatMap((file) => ["--env-file", file]),
        ...profiles.flatMap((profile) => ["--profile", profile]),
        ...args,
      ];
      assertNoForbiddenFlags(argv.slice(1));
      return argv;
    },

    async compose(project, profiles, args, call) {
      const argv = cli.composeArgv(project, profiles, args);
      // Only the layout's variables on top of the minimal environment.
      const result = await exec(argv, { ...baseEnv, ...project.env }, call);
      if (result.code !== 0) fail(argv, result);
      return result;
    },

    async containerIds(filters, call) {
      const args = ["ps", "-a", ...filters.flatMap((filter) => ["--filter", filter]), "--format", PS_FORMAT];
      const result = await cli.ok(args, { ...call, kind: "read" });
      return cli.parse([docker, ...args], result, parsePs).map((row) => row.id);
    },

    async inspectContainers(ids, call) {
      if (ids.length === 0) return [];
      const args = ["inspect", "--type", "container", "--format", CONTAINER_INSPECT_FORMAT, ...ids];
      const argv = [docker, ...args];
      const result = await cli.run(args, { ...call, kind: "read" });
      if (result.code !== 0) {
        // A container removed after it was listed. Anything else is a failure, not an absence.
        const lines = result.stderr.split("\n").filter((line) => line.trim() !== "");
        if (lines.length === 0 || !lines.every((line) => NO_SUCH_CONTAINER.test(line))) fail(argv, result);
      }
      return cli.parse(argv, result, parseContainerInspect);
    },

    parse(argv, result, read) {
      try {
        return read(result.stdout);
      } catch (error) {
        if (error instanceof OutputError) throw new DockerError({ argv, reason: "output", detail: error.message, stderr: result.stderr, cause: error });
        throw error;
      }
    },
  };
  return cli;
}
