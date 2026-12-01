// Getting an example's folder from what the person gave (source.ts):
//
//   a folder     used in place
//   a git URL    cloned into the home, examples/<repository>[-<ref>], or into --into. A clone of the
//                same repository and ref there already is used as it is, or with update, pulled
//                fast-forward only
//   a spec URL   downloaded into the home, examples/<name>, or into --into, as sandtable.json. A folder
//                from the same URL is used as it is, or with update, downloaded again
//   a name       of an example that ships with Sandtable, such as hello, when no folder of that name
//                is there and `bundled` says where they are: copied into the home, examples/<name>, or
//                into --into (bundled.ts). A copy made before is used as it is
//
// A folder in the home that holds something else is never touched: the next free name is taken
// (<name>-2, <name>-3, ...). With --into, a folder that holds something else stops. Each thing it does
// is said before it is done. The files the spec names by URL are put in place afterwards, by
// ensureDownloads.

import { lstat, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { SPEC_FILE, writeFileAtomic, PUBLIC_FILE_MODE } from "@sandtable/store";
import { bundledSourceOf, copyExampleFiles, type BundledExamples } from "./bundled.ts";
import { fetchLimited, type FetchLike } from "./download.ts";
import { HomeError } from "./errors.ts";
import { cloneArgs, cloneExample, systemGit, updateClone, type GitRunner } from "./git.ts";
import { homePaths } from "./home.ts";
import { markerMatches, readMarker, writeMarker } from "./marker.ts";
import { classifySource, folderNameOf, type Source } from "./source.ts";

// A spec is a small JSON file.
export const SPEC_MAX_BYTES = 1024 * 1024;

export interface FetchExampleOptions {
  cwd: string;
  home: string;
  // The folder to clone or download into, instead of the home. Relative to `cwd`.
  into?: string | undefined;
  // Pull a clone, or download a spec again, that is already there.
  update?: boolean | undefined;
  // The examples that ship with Sandtable (packages/install). Absent: a name is a folder only.
  bundled?: BundledExamples | undefined;
  git?: GitRunner;
  fetch?: FetchLike;
  say?: (line: string) => void;
  signal?: AbortSignal;
  now?: () => Date;
}

export type FetchHow = "in-place" | "cloned" | "downloaded" | "copied" | "reused" | "updated";

export interface FetchedExample {
  source: Source;
  // The example's folder, and its spec file.
  folder: string;
  spec: string;
  how: FetchHow;
}

type FolderState = "absent" | "empty" | "same" | "other";

async function folderState(folder: string, source: Source): Promise<FolderState> {
  let info;
  try {
    info = await lstat(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    return "other";
  }
  if (!info.isDirectory()) return "other";
  if ((await readdir(folder)).length === 0) return "empty";
  const marker = await readMarker(folder);
  return marker !== null && markerMatches(marker, source) ? "same" : "other";
}

// The folder in the home for this source: one that came from it, or the first free name.
async function homeFolder(examples: string, name: string, source: Source): Promise<{ folder: string; state: FolderState }> {
  for (let index = 1; index <= 100; index++) {
    const folder = join(examples, index === 1 ? name : `${name}-${index}`);
    const state = await folderState(folder, source);
    if (state !== "other") return { folder, state };
  }
  throw new HomeError(`${examples} holds ${name} to ${name}-100 already, none from this source: open one of them, or clear some out`);
}

async function specIn(folder: string, source: Source): Promise<string> {
  const spec = join(folder, SPEC_FILE);
  try {
    if ((await lstat(spec)).isFile()) return spec;
  } catch {
    // Said below.
  }
  const what = source.kind === "git" ? "The repository" : source.kind === "bundled" ? `The ${source.name} example` : "The folder";
  throw new HomeError(`${what} has no ${SPEC_FILE} at its root, in ${folder}. Open the folder of the example inside it with: sandtable open <folder>`);
}

export async function fetchExample(text: string, options: FetchExampleOptions): Promise<FetchedExample> {
  const source = (options.bundled === undefined ? null : await bundledSourceOf(text, options.cwd, options.bundled)) ?? classifySource(text, options.cwd);
  const say = options.say ?? (() => undefined);
  const now = options.now ?? (() => new Date());
  if (source.kind === "folder") {
    if (options.into !== undefined || options.update === true)
      throw new HomeError("--into and --update are for a git URL or a spec URL. A folder is opened where it is", "usage");
    return { source, ...(await folderOf(source.path)), how: "in-place" };
  }
  if (source.kind === "bundled" && options.update === true)
    throw new HomeError(
      `--update is for a git URL or a spec URL. Your copy of the ${source.name} example is yours to change: to start again from the one that ships with Sandtable, copy it into another folder with --into <folder>`,
      "usage",
    );

  const place =
    options.into === undefined
      ? await homeFolder(homePaths(options.home).examples, folderNameOf(source), source)
      : { folder: resolve(options.cwd, options.into), state: await folderState(resolve(options.cwd, options.into), source) };
  if (place.state === "other")
    throw new HomeError(
      `${place.folder} already holds something that did not come from ${source.text}. Choose another folder with --into, or move that one away`,
    );
  const { folder } = place;

  if (source.kind === "bundled") {
    if (place.state === "same") {
      say(`Using your copy of the ${source.name} example in ${folder}, as it is.`);
      return { source, folder, spec: await specIn(folder, source), how: "reused" };
    }
    say(`Copying the ${source.name} example that ships with Sandtable into ${folder}`);
    await copyExampleFiles(source.path, folder, (copy) => writeMarker(copy, source, now()));
    return { source, folder, spec: await specIn(folder, source), how: "copied" };
  }

  if (source.kind === "git") {
    const git = options.git ?? systemGit;
    if (place.state === "same") {
      if (options.update !== true) {
        say(`Using the clone of ${source.text} in ${folder}, as it is. Give --update to pull what is new.`);
        return { source, folder, spec: await specIn(folder, source), how: "reused" };
      }
      say(`Updating the clone of ${source.text} in ${folder}, fast-forward only: git pull --ff-only`);
      const outcome = await updateClone(git, folder, options.signal);
      say(outcome.updated ? `Updated from ${outcome.from.slice(0, 12)} to ${outcome.to.slice(0, 12)}.` : `Nothing to update: ${outcome.reason}.`);
      return { source, folder, spec: await specIn(folder, source), how: outcome.updated ? "updated" : "reused" };
    }
    await mkdir(dirname(folder), { recursive: true });
    say(`Cloning ${source.text} into ${folder} with your git: git ${cloneArgs(source.url, source.ref, folder).join(" ")}`);
    await cloneExample(git, source.url, source.ref, folder, options.signal);
    await writeMarker(folder, source, now());
    return { source, folder, spec: await specIn(folder, source), how: "cloned" };
  }

  // A spec URL.
  const spec = join(folder, SPEC_FILE);
  if (place.state === "same" && options.update !== true) {
    say(`Using the spec downloaded from ${source.url} in ${folder}, as it is. Give --update to download it again.`);
    return { source, folder, spec: await specIn(folder, source), how: "reused" };
  }
  say(`${place.state === "same" ? "Downloading again" : "Downloading"} the spec ${source.url} into ${folder}`);
  const bytes = await fetchLimited(source.url, {
    maxBytes: SPEC_MAX_BYTES,
    allowFile: true,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const textOf = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  try {
    const parsed: unknown = JSON.parse(textOf);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
  } catch {
    throw new HomeError(`${source.url} is not a spec: it is not a JSON object. Nothing was kept`);
  }
  if (place.state === "same") {
    const before = await readFile(spec, "utf8").catch(() => null);
    if (before === textOf) {
      say("The spec has not changed.");
      return { source, folder, spec, how: "reused" };
    }
  }
  await mkdir(folder, { recursive: true });
  await writeFileAtomic(spec, textOf, PUBLIC_FILE_MODE);
  await writeMarker(folder, source, now());
  return { source, folder, spec, how: place.state === "same" ? "updated" : "downloaded" };
}

// A folder with its sandtable.json, or a .json file that is the spec itself.
async function folderOf(path: string): Promise<{ folder: string; spec: string }> {
  let info;
  try {
    info = await lstat(path);
  } catch {
    throw new HomeError(`${path} does not exist`);
  }
  if (info.isFile()) return { folder: dirname(path), spec: path };
  return { folder: path, spec: join(path, SPEC_FILE) };
}
