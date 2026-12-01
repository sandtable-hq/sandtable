// Running the author's dpm: finding it, and building one project into a given file. The runner is an
// interface, so tests replace dpm with a function, and the daemon never needs Daml tools to start.

import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { WATCH_OUTPUT_LIMIT } from "../shared/watch.ts";

export interface DpmLocation {
  path: string;
  // On the daemon's PATH, or at ~/.dpm/bin/dpm, where dpm's installer puts it.
  from: "PATH" | "home";
}

export const DPM_MISSING =
  "dpm was not found: it is not on the daemon's PATH, and not at ~/.dpm/bin/dpm. Install it as https://docs.canton.network/sdks-tools/cli-tools/dpm describes, then turn watch mode on again";

async function executable(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface FindDpmOptions {
  path?: string | undefined;
  home?: string;
  platform?: NodeJS.Platform;
}

// dpm on the daemon's PATH first, then in ~/.dpm/bin: a daemon started by a desktop app may not have
// the shell's PATH.
export async function findDpm(options: FindDpmOptions = {}): Promise<DpmLocation | null> {
  const platform = options.platform ?? process.platform;
  const names = platform === "win32" ? ["dpm.exe", "dpm.cmd", "dpm"] : ["dpm"];
  const path = "path" in options ? options.path : process.env["PATH"];
  for (const dir of (path ?? "").split(delimiter)) {
    if (dir === "") continue;
    for (const name of names) if (await executable(join(dir, name))) return { path: join(dir, name), from: "PATH" };
  }
  const home = options.home ?? homedir();
  for (const name of names) {
    const candidate = join(home, ".dpm", "bin", name);
    if (await executable(candidate)) return { path: candidate, from: "home" };
  }
  return null;
}

export interface BuildInput {
  dpm: string;
  // The project's folder, where daml.yaml is.
  dir: string;
  // Where dpm writes the DAR.
  output: string;
  signal: AbortSignal;
  timeoutMs: number;
}

export interface BuildResult {
  // Null when dpm did not exit by itself.
  exitCode: number | null;
  // stdout and stderr, as they came.
  output: string;
  timedOut: boolean;
  aborted: boolean;
  // dpm could not be started.
  error: string | null;
}

export type BuildRunner = (input: BuildInput) => Promise<BuildResult>;

// How long after dpm exits its output may still arrive, from a process it started that holds the pipes.
const OUTPUT_GRACE_MS = 2000;

// `dpm build -o <output>` in the project's folder, with the daemon's environment, which dpm needs for
// its SDKs and settings. Output beyond twice the history's limit is dropped from the front. dpm runs
// in a process group of its own, so stopping a build stops the compiler dpm started too.
export const runDpmBuild: BuildRunner = (input) =>
  new Promise((done) => {
    let output = "";
    let timedOut = false;
    let settled = false;
    let exitCode: number | null = null;
    let grace: ReturnType<typeof setTimeout> | null = null;
    const group = process.platform !== "win32";
    const append = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
      if (output.length > WATCH_OUTPUT_LIMIT * 2) output = output.slice(-WATCH_OUTPUT_LIMIT * 2);
    };
    const child = spawn(input.dpm, ["build", "-o", input.output], { cwd: input.dir, env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: group });
    const kill = (): void => {
      try {
        if (group && child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
        else child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, input.timeoutMs);
    const onAbort = (): void => kill();
    input.signal.addEventListener("abort", onAbort, { once: true });
    const finish = (result: Omit<BuildResult, "output" | "timedOut" | "aborted">): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (grace !== null) clearTimeout(grace);
      input.signal.removeEventListener("abort", onAbort);
      done({ ...result, output, timedOut, aborted: input.signal.aborted });
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", (error) => finish({ exitCode: null, error: error.message }));
    // The pipes close once every process that holds them has ended. One that outlives dpm, such as a
    // compiler that ignored the signal, is not waited for long.
    child.on("exit", (code) => {
      exitCode = code;
      grace = setTimeout(() => finish({ exitCode, error: null }), OUTPUT_GRACE_MS);
    });
    child.on("close", (code) => finish({ exitCode: code ?? exitCode, error: null }));
    if (input.signal.aborted) kill();
  });

// dpm's output for a person: without terminal colors, without carriage-return progress, and only its
// end when it is long, where the error is.
export function cleanOutput(text: string, limit = WATCH_OUTPUT_LIMIT): string {
  // Terminal escape sequences: ESC [ parameters, intermediates, and a final byte.
  const escapes = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");
  const plain = text
    .replace(escapes, "")
    .replace(/\r(?!\n)/g, "\n")
    .replace(/\r\n/g, "\n");
  const trimmed = plain.replace(/\n{3,}/g, "\n\n").trim();
  if (trimmed.length <= limit) return trimmed;
  const tail = trimmed.slice(-limit);
  const start = tail.indexOf("\n");
  return `… (earlier output left out)\n${start === -1 ? tail : tail.slice(start + 1)}`;
}

// The line of dpm's output that says what went wrong, for a one-line summary.
export function errorLine(output: string): string | null {
  const lines = output.split("\n").map((line) => line.trim());
  const located = lines.find((line) => /^\S+\.daml:\d+:\d+(?:-\d+)?:\s*error/i.test(line));
  if (located !== undefined) {
    const index = lines.indexOf(located);
    const next = lines[index + 1];
    return next !== undefined && next !== "" && located.endsWith("error:") ? `${located} ${next}` : located;
  }
  return lines.find((line) => /\berror\b/i.test(line)) ?? null;
}
