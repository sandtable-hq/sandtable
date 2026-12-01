// Runs one external command and collects its output. The driver takes a `Runner`, so tests can
// assert the exact argv and answer with recorded output instead of running Docker.

import { spawn } from "node:child_process";
import { constants } from "node:os";

export interface RunOptions {
  // The child's complete environment. Nothing is inherited from this process.
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  // Written to the child's standard input, which is then closed. Without it, standard input is empty.
  input?: string | undefined;
}

export interface RunResult {
  // The exit code. A child killed by a signal it was not sent by the runner reports 128 plus the
  // signal number, as a shell would.
  code: number;
  stdout: string;
  stderr: string;
}

// Resolves with the exit code for any exit. Rejects with a `DockerError` when the command could not
// be started, ran past its timeout, was aborted, or wrote more output than the runner keeps.
export type Runner = (argv: readonly string[], options: RunOptions) => Promise<RunResult>;

export type DockerErrorReason = "exit" | "timeout" | "aborted" | "spawn" | "output";

export interface DockerErrorInit {
  argv: readonly string[];
  reason: DockerErrorReason;
  exitCode?: number | null | undefined;
  stderr?: string | undefined;
  detail?: string | undefined;
  cause?: unknown;
}

// A Docker command that failed. Carries the command, its exit code, and what it wrote to stderr.
export class DockerError extends Error {
  readonly argv: readonly string[];
  readonly reason: DockerErrorReason;
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(init: DockerErrorInit) {
    super(describeFailure(init), init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "DockerError";
    this.argv = init.argv;
    this.reason = init.reason;
    this.exitCode = init.exitCode ?? null;
    this.stderr = init.stderr ?? "";
  }

  get command(): string {
    return formatCommand(this.argv);
  }
}

function describeFailure(init: DockerErrorInit): string {
  const command = formatCommand(init.argv);
  const what: Record<DockerErrorReason, string> = {
    exit: `exited with code ${init.exitCode ?? "unknown"}`,
    timeout: "did not finish in time and was stopped",
    aborted: "was cancelled",
    spawn: "could not be started",
    output: "returned output that could not be read",
  };
  const lines = [`${command} ${what[init.reason]}`];
  if (init.detail !== undefined && init.detail !== "") lines.push(init.detail);
  const stderr = (init.stderr ?? "").trim();
  if (stderr !== "") lines.push(stderr);
  return lines.join("\n");
}

// Quotes arguments that a shell would split, so a command in a message can be pasted into a terminal.
export function formatCommand(argv: readonly string[]): string {
  return argv.map((arg) => (/^[\w@%+=:,./{}-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`)).join(" ");
}

// The variables Docker itself needs, and nothing else: the process environment overrides Compose's
// env files, so anything more from the developer's shell would leak into interpolation (PLAN.md
// section 6.3).
export const PASSED_VARIABLES: readonly string[] = [
  "PATH",
  "HOME",
  "TMPDIR",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_CERT_PATH",
  "DOCKER_TLS_VERIFY",
];

export function minimalEnv(source: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PASSED_VARIABLES) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export interface ProcessRunnerOptions {
  // Output kept per stream before the command is stopped.
  maxOutputBytes?: number;
  // Time between SIGTERM and SIGKILL when a command is stopped.
  killGraceMs?: number;
}

export function createProcessRunner(runnerOptions: ProcessRunnerOptions = {}): Runner {
  const maxOutputBytes = runnerOptions.maxOutputBytes ?? 64 * 1024 * 1024;
  const killGraceMs = runnerOptions.killGraceMs ?? 5000;

  return (argv, options) =>
    new Promise<RunResult>((resolve, reject) => {
      const [command, ...args] = argv;
      if (command === undefined) {
        reject(new DockerError({ argv, reason: "spawn", detail: "empty command" }));
        return;
      }
      if (options.signal?.aborted) {
        reject(new DockerError({ argv, reason: "aborted", cause: options.signal.reason }));
        return;
      }

      // In its own process group, so stopping it also stops what it started: `docker compose` runs
      // the Compose plugin as a child of the docker CLI.
      const child = spawn(command, args, {
        env: options.env,
        stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      const signalAll = (signal: NodeJS.Signals): void => {
        try {
          if (child.pid !== undefined && process.platform !== "win32") process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch {
          // Already gone.
        }
      };

      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      const sizes = { stdout: 0, stderr: 0 };
      let stopped: { reason: DockerErrorReason; cause?: unknown } | undefined;
      let killTimer: NodeJS.Timeout | undefined;
      let spawnError: Error | undefined;

      const stop = (reason: DockerErrorReason, cause?: unknown): void => {
        if (stopped !== undefined) return;
        stopped = { reason, cause };
        signalAll("SIGTERM");
        killTimer = setTimeout(() => signalAll("SIGKILL"), killGraceMs);
      };

      const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
      const onAbort = (): void => stop("aborted", options.signal?.reason);
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const collect = (stream: "stdout" | "stderr", into: Buffer[]) => (chunk: Buffer) => {
        sizes[stream] += chunk.length;
        if (sizes[stream] > maxOutputBytes) {
          stop("output");
          return;
        }
        into.push(chunk);
      };
      child.stdout?.on("data", collect("stdout", stdout));
      child.stderr?.on("data", collect("stderr", stderr));

      if (options.input !== undefined && child.stdin !== null) {
        // A child that exits without reading its input closes the pipe. That is not our failure.
        child.stdin.on("error", () => {});
        child.stdin.end(options.input);
      }

      child.on("error", (error) => {
        spawnError = error;
      });

      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (killTimer !== undefined) clearTimeout(killTimer);
        options.signal?.removeEventListener("abort", onAbort);
        const err = Buffer.concat(stderr).toString("utf8");
        // A command that cannot be started emits `error`, then `close` with a negative errno.
        if (spawnError !== undefined && stopped === undefined) {
          reject(new DockerError({ argv, reason: "spawn", detail: spawnError.message, cause: spawnError }));
          return;
        }
        if (stopped !== undefined) {
          const detail =
            stopped.reason === "timeout"
              ? `timeout ${options.timeoutMs} ms`
              : stopped.reason === "output"
                ? `more than ${maxOutputBytes} bytes of output`
                : undefined;
          reject(new DockerError({ argv, reason: stopped.reason, stderr: err, detail, cause: stopped.cause }));
          return;
        }
        const exit = code ?? 128 + (signal === null ? 0 : (constants.signals[signal] ?? 0));
        resolve({ code: exit, stdout: Buffer.concat(stdout).toString("utf8"), stderr: err });
      });
    });
}
