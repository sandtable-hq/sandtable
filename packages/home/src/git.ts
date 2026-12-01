// Cloning an example with the person's own git: `git clone --depth 1`, without submodules, and with
// `--branch <ref>` when the URL names one. Updating it is `git pull --ff-only`, which never rewrites
// what is there. git asks for nothing at a terminal (GIT_TERMINAL_PROMPT=0): a repository that needs
// credentials gets them from git's credential helper or ssh, or the clone fails and says so.

import { spawn } from "node:child_process";
import { HomeError } from "./errors.ts";

export interface GitResult {
  // Null when git ended by a signal.
  code: number | null;
  stdout: string;
  stderr: string;
}

// Runs git with these arguments. Throws HomeError when git cannot be started at all.
export type GitRunner = (args: readonly string[], options: { cwd?: string; signal?: AbortSignal }) => Promise<GitResult>;

// The git on the person's PATH.
export const systemGit: GitRunner = (args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn("git", [...args], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT")
        reject(new HomeError("git is not installed, or not on your PATH. Install git, or clone the example yourself and open its folder"));
      else if (error.name === "AbortError") reject(new HomeError("git was stopped before it finished"));
      else reject(new HomeError(`git could not be started: ${error.message}`));
    });
    child.once("close", (code) => resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }));
  });

// The arguments of the clone, as said to the person before it runs.
export function cloneArgs(url: string, ref: string | null, target: string): string[] {
  return ["clone", "--depth", "1", "--no-recurse-submodules", ...(ref === null ? [] : ["--branch", ref]), "--", url, target];
}

// git's own words when it fails, the last few lines.
function gitSaid(result: GitResult): string {
  const lines = result.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^(Cloning into|remote: (Counting|Compressing|Enumerating|Total))/.test(line));
  return lines.slice(-4).join(" ") || `git ended with exit code ${result.code ?? "unknown"}`;
}

export async function cloneExample(git: GitRunner, url: string, ref: string | null, target: string, signal?: AbortSignal): Promise<void> {
  const result = await git(cloneArgs(url, ref, target), signal === undefined ? {} : { signal });
  if (result.code !== 0) throw new HomeError(`git could not clone ${url}${ref === null ? "" : ` at ${ref}`}: ${gitSaid(result)}`);
}

export type UpdateOutcome = { updated: true; from: string; to: string } | { updated: false; reason: string };

// Pulls the branch the clone is on, fast-forward only. A clone at a tag stays where it is.
export async function updateClone(git: GitRunner, folder: string, signal?: AbortSignal): Promise<UpdateOutcome> {
  const options = { cwd: folder, ...(signal === undefined ? {} : { signal }) };
  const branch = await git(["symbolic-ref", "-q", "--short", "HEAD"], options);
  if (branch.code !== 0) return { updated: false, reason: "it is at a tag, which does not move" };
  const before = (await git(["rev-parse", "HEAD"], options)).stdout.trim();
  const pulled = await git(["pull", "--ff-only", "--no-rebase", "--no-recurse-submodules"], options);
  if (pulled.code !== 0) throw new HomeError(`git could not update ${folder} without rewriting it: ${gitSaid(pulled)}`);
  const after = (await git(["rev-parse", "HEAD"], options)).stdout.trim();
  if (before === after) return { updated: false, reason: `branch ${branch.stdout.trim()} has nothing new` };
  return { updated: true, from: before, to: after };
}

// The clone's remote, or null when the folder is not a git repository with one.
export async function originOf(git: GitRunner, folder: string): Promise<string | null> {
  try {
    const result = await git(["config", "--get", "remote.origin.url"], { cwd: folder });
    return result.code === 0 ? result.stdout.trim() || null : null;
  } catch {
    return null;
  }
}
