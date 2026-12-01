// One bump from start to finish: read the previous manifest, build the new one, render the report,
// and write `stacks/<id>.json` and `stacks/<id>.bump.md`. Nothing is written when any step fails,
// on a dry run, or when either file exists already. The previous manifest is only read.

import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { StackManifestSchema, type StackManifest } from "@sandtable/model";
import { bumpStack, type BumpResult } from "./bump.ts";
import { renderReport } from "./report.ts";
import { qualificationSuites } from "./suites.ts";
import { BumpError, type Fetch } from "./upstream.ts";

export interface RunOptions {
  // The repository: manifests are read from and written to `<root>/stacks`, suites found in `<root>/e2e`.
  root: string;
  from: string;
  tag: string;
  id?: string | undefined;
  splice?: string | undefined;
  canton?: string | undefined;
  damlSdk?: string | undefined;
  minCompose?: string | undefined;
  upstreamPath?: string | undefined;
  dryRun?: boolean | undefined;
  fetch: Fetch;
  token?: string | undefined;
  layoutFiles: readonly string[];
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  maxDiffLines?: number | undefined;
}

export interface RunResult {
  result: BumpResult;
  report: string;
  // Absolute paths of what was written. Null on a dry run.
  manifestPath: string | null;
  reportPath: string | null;
}

// A stack id names files under stacks/ and a directory in the stack cache.
const STACK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function checkStackId(id: string, what: string): void {
  if (!STACK_ID.test(id) || id.includes("..")) throw new BumpError(`${what} ${JSON.stringify(id)} is not a stack id: use letters, digits, ".", "_", and "-"`);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function readManifest(path: string, id: string): Promise<StackManifest> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new BumpError(`there is no stack manifest ${path}`);
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BumpError(`${path} is not JSON`);
  }
  const parsed = StackManifestSchema.safeParse(json);
  if (!parsed.success) throw new BumpError(`${path} is not a valid stack manifest: ${parsed.error.message}`);
  if (parsed.data.id !== id) throw new BumpError(`${path} has id ${JSON.stringify(parsed.data.id)}, not ${JSON.stringify(id)}`);
  return parsed.data;
}

// A version that follows the tag when the previous stack's did, as Splice's tags do.
function deriveSplice(previous: StackManifest, tag: string): string {
  if (previous.upstream.tag === previous.splice) return tag;
  throw new BumpError(
    `stack ${previous.id} uses tag ${previous.upstream.tag} for Splice ${previous.splice}, so the new Splice version cannot be read from the tag. Pass --splice`,
  );
}

// An id that follows the Splice version when the previous stack's did, as `splice-<version>` does.
function deriveId(previous: StackManifest, splice: string): string {
  if (previous.id.endsWith(previous.splice) && previous.id.length > previous.splice.length) return `${previous.id.slice(0, -previous.splice.length)}${splice}`;
  throw new BumpError(`the new stack id cannot be derived from ${previous.id}. Pass --id`);
}

async function writeAtomically(path: string, text: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: "wx" });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function runStackBump(options: RunOptions): Promise<RunResult> {
  const stacksDir = join(options.root, "stacks");
  checkStackId(options.from, "--from");
  if (options.tag.trim() === "" || /\s/.test(options.tag)) throw new BumpError(`--to-tag ${JSON.stringify(options.tag)} is not a tag`);
  const previous = await readManifest(join(stacksDir, `${options.from}.json`), options.from);

  const splice = options.splice ?? deriveSplice(previous, options.tag);
  const id = options.id ?? deriveId(previous, splice);
  checkStackId(id, "the new stack id");
  // stacks/<id>.qualification.json holds another stack's qualification record.
  if (id.endsWith(".qualification")) throw new BumpError(`the new stack id ${id} would name a qualification record. Pass another --id`);
  if (id === previous.id) throw new BumpError(`the new stack id is ${id}, the same as the previous one. Pass another --id`);
  const manifestPath = join(stacksDir, `${id}.json`);
  const reportPath = join(stacksDir, `${id}.bump.md`);
  for (const path of [manifestPath, reportPath]) {
    if (await exists(path)) throw new BumpError(`${path} exists already. stack-bump never replaces a manifest or its report`);
  }

  const carriedOver: { field: string; option: string }[] = [];
  const carry = (value: string | undefined, field: "canton" | "damlSdk" | "minCompose", option: string): string => {
    if (value !== undefined) return value;
    carriedOver.push({ field, option });
    return previous[field];
  };
  const canton = carry(options.canton, "canton", "--canton");
  const damlSdk = carry(options.damlSdk, "damlSdk", "--daml-sdk");
  const minCompose = carry(options.minCompose, "minCompose", "--min-compose");

  const result = await bumpStack({
    previous,
    id,
    tag: options.tag,
    splice,
    canton,
    damlSdk,
    minCompose,
    upstreamPath: options.upstreamPath,
    layoutFiles: options.layoutFiles,
    fetch: options.fetch,
    token: options.token,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  });
  const suites = await qualificationSuites(join(options.root, "e2e"));
  const dryRun = options.dryRun === true;
  const report = renderReport(result, {
    manifestPath: dryRun ? null : `stacks/${id}.json`,
    reportPath: dryRun ? null : `stacks/${id}.bump.md`,
    carriedOver,
    suites,
    ...(options.maxDiffLines === undefined ? {} : { maxDiffLines: options.maxDiffLines }),
  });
  if (dryRun) return { result, report, manifestPath: null, reportPath: null };

  // The report first, so a manifest that exists always has its report next to it.
  await writeAtomically(reportPath, report);
  try {
    await writeAtomically(manifestPath, `${JSON.stringify(result.manifest, null, 2)}\n`);
  } catch (error) {
    await rm(reportPath, { force: true });
    throw error;
  }
  return { result, report, manifestPath, reportPath };
}
