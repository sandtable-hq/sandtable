// Where qualification results go: stacks/<id>.qualification.json, one entry per capability
// (PLAN.md section 16), and a report per run under .sandtable/qualification/reports/, which is not
// committed. Only real runs of the harness write them.

import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { StackManifestSchema, type Capability } from "@sandtable/model";
import { parseQualificationFile, withResult, type QualificationFile, type QualificationResult } from "@sandtable/testkit";

export function qualificationPath(root: string, stack: string): string {
  return join(root, "stacks", `${stack}.qualification.json`);
}

// The stack to qualify: the one named, or the only manifest in stacks/.
export async function resolveStack(root: string, requested?: string): Promise<string> {
  const names = (await readdir(join(root, "stacks"))).filter((name) => name.endsWith(".json") && !name.endsWith(".qualification.json"));
  const ids: string[] = [];
  for (const name of names) {
    const parsed = StackManifestSchema.safeParse(JSON.parse(await readFile(join(root, "stacks", name), "utf8")));
    if (parsed.success) ids.push(parsed.data.id);
  }
  if (requested !== undefined) {
    if (!ids.includes(requested)) throw new Error(`no stack manifest stacks/${requested}.json. Stacks: ${ids.join(", ") || "none"}`);
    return requested;
  }
  if (ids.length !== 1) throw new Error(`name the stack with --stack. Stacks: ${ids.join(", ") || "none"}`);
  return ids[0]!;
}

// Replaces one capability's result and keeps the others. The file is replaced atomically.
export async function recordQualification(path: string, stack: string, capability: Capability, result: QualificationResult): Promise<QualificationFile> {
  let existing: QualificationFile = { stack, results: {} };
  try {
    existing = parseQualificationFile(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing.stack !== stack) throw new Error(`${path} is for stack ${existing.stack}, not ${stack}`);
  const next = withResult(existing, capability, result);
  await writeAtomically(path, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

export async function writeAtomically(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, text);
  await rename(temporary, path);
}

export type CommandRunner = (command: string, args: string[]) => Promise<string>;

const runCommand: CommandRunner = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 15_000 }, (error, stdout) => (error ? reject(error) : resolve(stdout.trim())));
  });

// Versions the suite ran with. One that cannot be read is "unknown".
export async function toolVersions(root: string, runner: CommandRunner = runCommand): Promise<Record<string, string>> {
  const read = async (command: string, args: string[]): Promise<string> => {
    try {
      return (await runner(command, args)).split("\n")[0]?.trim() || "unknown";
    } catch {
      return "unknown";
    }
  };
  let sandtable = "unknown";
  try {
    sandtable = (JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version?: string }).version ?? "unknown";
  } catch {
    // Keep unknown.
  }
  return {
    node: process.versions.node,
    docker: await read("docker", ["version", "--format", "{{.Server.Version}}"]),
    compose: await read("docker", ["compose", "version", "--short"]),
    sandtable,
  };
}
