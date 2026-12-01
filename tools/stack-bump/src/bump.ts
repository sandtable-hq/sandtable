// Builds the manifest for a new upstream tag from the previous stack's manifest, and says what
// happened to every upstream file on the way. Reads the repository through the injected fetch and
// writes nothing; `run.ts` does the writing.
//
// Which files the new manifest pins:
// - every file the previous one pins that is still there at the new tag;
// - every file that is new at the new tag in a top-level folder the previous one pins files from
//   (`localnet/`, `sv/`, `validator/`), because the first manifest pinned those folders whole.
// A file in those folders that the previous tag had too but the previous manifest did not pin stays
// out, and the report lists it.

import { createHash } from "node:crypto";
import { StackManifestSchema, type StackManifest } from "@sandtable/model";
import { upstreamFileUrl } from "@sandtable/runtime";
import { couplingReasons } from "./coupling.ts";
import { isText, unifiedDiff } from "./diff.ts";
import { BumpError, compareText, get, listFolder, mapLimit, type RequestOptions, type TreeFile } from "./upstream.ts";

export type FileStatus = "unchanged" | "changed" | "added" | "removed" | "moved";

export interface PinnedFile {
  sha256: string;
  executable: boolean;
}

export interface FetchedFile extends PinnedFile {
  size: number;
}

export interface FileChange {
  // The path at the new tag. For a removed file, the path at the previous tag.
  path: string;
  status: FileStatus;
  // Where a moved file was in the previous stack.
  movedFrom: string | null;
  // The previous stack's pin. Null for an added file.
  previous: PinnedFile | null;
  // What the new tag has. Null for a removed file.
  next: FetchedFile | null;
  // A unified diff for a changed or added text file. Null otherwise.
  diff: string | null;
  // One side is not text, so there is no line diff.
  binary: boolean;
  // Why a change to this file needs a careful review. Empty for most files.
  coupling: string[];
  notes: string[];
}

export interface BumpInput extends RequestOptions {
  previous: StackManifest;
  id: string;
  tag: string;
  splice: string;
  canton: string;
  damlSdk: string;
  minCompose: string;
  // The folder in the repository. Default: the previous stack's.
  upstreamPath?: string | undefined;
  // The files the shared layout reads or mounts.
  layoutFiles: readonly string[];
  // Requests at once. Default 8.
  concurrency?: number | undefined;
}

export interface BumpResult {
  previous: StackManifest;
  manifest: StackManifest;
  // Every file either stack pins, sorted by path. A moved file appears once, under its new path.
  files: FileChange[];
  // Files in the tracked folders that neither the previous manifest nor this one pins.
  notPinned: string[];
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

// True for a path in a top-level folder that `pinned` has files in.
function trackedBy(pinned: readonly string[]): (path: string) => boolean {
  const folders = [...new Set(pinned.filter((path) => path.includes("/")).map((path) => path.slice(0, path.indexOf("/") + 1)))];
  return (path) => folders.some((folder) => path.startsWith(folder));
}

function listing(paths: readonly string[]): string {
  return paths.map((path) => `"${path}"`).join(", ");
}

export async function bumpStack(input: BumpInput): Promise<BumpResult> {
  const { previous } = input;
  const concurrency = input.concurrency ?? 8;
  const layoutFiles = new Set(input.layoutFiles);
  const upstream = { repository: previous.upstream.repository, tag: input.tag, path: input.upstreamPath ?? previous.upstream.path };
  const header = { id: input.id, splice: input.splice, canton: input.canton, damlSdk: input.damlSdk, minCompose: input.minCompose, upstream };
  const nextStack: StackManifest = { ...header, upstreamFiles: {} };

  const [oldTree, newTree] = await Promise.all([
    listFolder(previous.upstream.repository, previous.upstream.tag, previous.upstream.path, input),
    listFolder(upstream.repository, upstream.tag, upstream.path, input),
  ]);

  const pinned = previous.upstreamFiles;
  const pinnedPaths = Object.keys(pinned).sort(compareText);
  const oldPaths = new Set(oldTree.map((file) => file.path));
  const missing = pinnedPaths.filter((path) => !oldPaths.has(path));
  if (missing.length > 0) {
    throw new BumpError(
      `stack ${previous.id} pins files that its own tag ${previous.upstream.tag} does not have under ${previous.upstream.path}: ${listing(missing)}. Check that manifest before bumping from it.`,
    );
  }
  if (newTree.length === 0) {
    throw new BumpError(`tag ${upstream.tag} has no files under ${upstream.path}. If upstream moved the folder, name the new one with --upstream-path.`);
  }

  const tracked = trackedBy(pinnedPaths);
  const newByPath = new Map<string, TreeFile>(newTree.map((file) => [file.path, file]));
  const kept = pinnedPaths.filter((path) => newByPath.has(path));
  const removed = pinnedPaths.filter((path) => !newByPath.has(path));
  const candidates = newTree.filter((file) => !Object.hasOwn(pinned, file.path) && tracked(file.path)).map((file) => file.path);
  const added = candidates.filter((path) => !oldPaths.has(path));
  const notPinned = candidates.filter((path) => oldPaths.has(path));
  if (kept.length + added.length === 0) {
    throw new BumpError(
      `none of the files stack ${previous.id} pins is at tag ${upstream.tag} under ${upstream.path}. If upstream moved the folder, name the new one with --upstream-path.`,
    );
  }

  // Every file the new manifest pins, at the new tag.
  const newBytes = new Map<string, Uint8Array>(
    await mapLimit([...kept, ...added], concurrency, async (path) => [path, await get(upstreamFileUrl(nextStack, path), input)] as const),
  );
  const newFiles = new Map<string, FetchedFile>(
    [...newBytes].map(([path, bytes]) => [path, { sha256: sha256(bytes), executable: newByPath.get(path)?.executable === true, size: bytes.length }]),
  );
  const fetched = (path: string): FetchedFile => newFiles.get(path) as FetchedFile;

  // The previous content of every file whose content changed, for its diff, checked against the
  // previous pin.
  const contentChanged = kept.filter((path) => fetched(path).sha256 !== pinned[path]?.sha256);
  const oldBytes = new Map<string, Uint8Array>(
    await mapLimit(contentChanged, concurrency, async (path) => {
      const url = upstreamFileUrl(previous, path);
      const bytes = await get(url, input);
      const expected = pinned[path]?.sha256;
      const actual = sha256(bytes);
      if (actual !== expected) {
        throw new BumpError(
          `${url} has sha256 ${actual}, but stack ${previous.id} pins ${expected}. Upstream changed under the tag ${previous.upstream.tag}, or the download was altered.`,
        );
      }
      return [path, bytes] as const;
    }),
  );

  // A removed file whose exact content is now at a new path moved there. A file with the same
  // name is preferred when several have that content.
  const moves = new Map<string, string>();
  const moveTargets = new Set<string>();
  for (const path of removed) {
    const sameContent = added.filter((candidate) => !moveTargets.has(candidate) && fetched(candidate).sha256 === pinned[path]?.sha256);
    const target = sameContent.find((candidate) => basename(candidate) === basename(path)) ?? sameContent[0];
    if (target === undefined) continue;
    moves.set(path, target);
    moveTargets.add(target);
  }

  const previousPin = (path: string): PinnedFile => ({ sha256: pinned[path]?.sha256 ?? "", executable: pinned[path]?.executable === true });
  const modeNotes = (before: PinnedFile, after: PinnedFile): string[] =>
    before.executable === after.executable ? [] : [after.executable ? "Now executable." : "No longer executable."];
  const symlinkNotes = (path: string): string[] =>
    newByPath.get(path)?.symlink === true
      ? ["A symbolic link upstream. The stack cache writes what raw.githubusercontent.com serves for it as a regular file."]
      : [];
  const textDiff = (before: Uint8Array, after: Uint8Array, oldLabel: string, newLabel: string): { diff: string | null; binary: boolean } => {
    if (!isText(before) || !isText(after)) return { diff: null, binary: true };
    const decoder = new TextDecoder();
    return { diff: unifiedDiff(decoder.decode(before), decoder.decode(after), { oldLabel, newLabel }), binary: false };
  };

  const files: FileChange[] = [];
  for (const path of kept) {
    const before = previousPin(path);
    const after = fetched(path);
    const base = { path, movedFrom: null, previous: before, next: after, coupling: couplingReasons(path, layoutFiles) };
    const notes = [...modeNotes(before, after), ...symlinkNotes(path)];
    if (before.sha256 === after.sha256 && before.executable === after.executable) {
      files.push({ ...base, status: "unchanged", diff: null, binary: false, notes });
    } else if (before.sha256 === after.sha256) {
      files.push({ ...base, status: "changed", diff: null, binary: false, notes });
    } else {
      const { diff, binary } = textDiff(oldBytes.get(path) as Uint8Array, newBytes.get(path) as Uint8Array, `a/${path}`, `b/${path}`);
      files.push({ ...base, status: "changed", diff, binary, notes });
    }
  }
  for (const [from, path] of moves) {
    const before = previousPin(from);
    const after = fetched(path);
    const coupling = [...new Set([...couplingReasons(from, layoutFiles), ...couplingReasons(path, layoutFiles)])];
    const notes = [`Same content as ${from} in the previous stack. Anything in Sandtable that names ${from} must now name ${path}.`];
    files.push({
      path,
      status: "moved",
      movedFrom: from,
      previous: before,
      next: after,
      diff: null,
      binary: false,
      coupling,
      notes: [...notes, ...modeNotes(before, after), ...symlinkNotes(path)],
    });
  }
  for (const path of added.filter((candidate) => !moveTargets.has(candidate))) {
    const { diff, binary } = textDiff(new Uint8Array(), newBytes.get(path) as Uint8Array, "/dev/null", `b/${path}`);
    files.push({
      path,
      status: "added",
      movedFrom: null,
      previous: null,
      next: fetched(path),
      diff,
      binary,
      coupling: couplingReasons(path, layoutFiles),
      notes: symlinkNotes(path),
    });
  }
  for (const path of removed.filter((candidate) => !moves.has(candidate))) {
    const sameName = added.filter((candidate) => !moveTargets.has(candidate) && basename(candidate) === basename(path));
    const notes = sameName.length > 0 ? [`Added with the same name, perhaps moved and edited: ${sameName.join(", ")}.`] : [];
    files.push({
      path,
      status: "removed",
      movedFrom: null,
      previous: previousPin(path),
      next: null,
      diff: null,
      binary: false,
      coupling: couplingReasons(path, layoutFiles),
      notes,
    });
  }
  files.sort((a, b) => compareText(a.path, b.path));

  const upstreamFiles: StackManifest["upstreamFiles"] = {};
  for (const path of [...kept, ...added].sort(compareText)) {
    const { sha256: checksum, executable } = fetched(path);
    upstreamFiles[path] = executable ? { sha256: checksum, executable: true } : { sha256: checksum };
  }
  const parsed = StackManifestSchema.safeParse({ ...header, upstreamFiles });
  if (!parsed.success) throw new BumpError(`the new manifest is not valid: ${parsed.error.message}`);
  return { previous, manifest: parsed.data, files, notPinned };
}
