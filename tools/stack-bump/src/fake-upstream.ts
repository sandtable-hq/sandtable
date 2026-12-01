// A fake upstream repository for the tests: GitHub's git tree listing and raw.githubusercontent.com
// for a few tags, served through a fake `fetch`. URLs are written out here rather than built with
// the code under test, so the tests also check them.

import { createHash } from "node:crypto";
import type { StackManifest } from "@sandtable/model";
import type { Fetch } from "./upstream.ts";

export interface FakeFile {
  content: string | Uint8Array;
  executable?: boolean;
  symlink?: boolean;
}

// Files by path relative to the upstream folder.
export type FakeTree = Record<string, FakeFile>;

export type FakeFailure = { status: number } | { error: string };

export interface FakeUpstreamOptions {
  repository: string;
  folder: string;
  tags: Record<string, FakeTree>;
  // Overrides by URL.
  failures?: Record<string, FakeFailure>;
  // Bytes served instead of a file's own, by URL.
  served?: Record<string, string>;
}

export interface FakeRequest {
  url: string;
  headers: Record<string, string>;
}

export function bytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? new TextEncoder().encode(content) : content;
}

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(bytes(content)).digest("hex");
}

export function fakeUpstream(options: FakeUpstreamOptions): { fetch: Fetch; requests: FakeRequest[] } {
  const requests: FakeRequest[] = [];
  const answers = new Map<string, Uint8Array>();
  for (const [tag, tree] of Object.entries(options.tags)) {
    const entries: object[] = [
      { path: "README.md", mode: "100644", type: "blob", sha: "0" },
      { path: options.folder, mode: "040000", type: "tree", sha: "0" },
      { path: `${options.folder}-other/compose.yaml`, mode: "100644", type: "blob", sha: "0" },
    ];
    for (const [path, file] of Object.entries(tree)) {
      entries.push({ path: `${options.folder}/${path}`, mode: file.symlink ? "120000" : file.executable ? "100755" : "100644", type: "blob", sha: "0" });
      answers.set(`https://raw.githubusercontent.com/${options.repository}/${tag}/${options.folder}/${path}`, bytes(file.content));
    }
    entries.push({ path: `${options.folder}/submodule`, mode: "160000", type: "commit", sha: "0" });
    answers.set(
      `https://api.github.com/repos/${options.repository}/git/trees/${tag}?recursive=1`,
      bytes(JSON.stringify({ sha: "0", tree: entries, truncated: false })),
    );
  }
  for (const [url, text] of Object.entries(options.served ?? {})) answers.set(url, bytes(text));

  const fetch: Fetch = async (url, init) => {
    requests.push({ url, headers: { ...init.headers } });
    init.signal.throwIfAborted();
    const failure = options.failures?.[url];
    if (failure !== undefined && "error" in failure) throw new TypeError(failure.error);
    const body = answers.get(url);
    const status = failure?.status ?? (body === undefined ? 404 : 200);
    const payload = status === 200 && body !== undefined ? body : bytes("Not Found");
    return { ok: status >= 200 && status < 300, status, arrayBuffer: async () => payload.slice().buffer as ArrayBuffer };
  };
  return { fetch, requests };
}

// A manifest that pins `paths` of `tree` at `tag`, as the previous stack in a test.
export function manifestFor(input: {
  id: string;
  version: string;
  repository: string;
  folder: string;
  tree: FakeTree;
  paths?: readonly string[];
}): StackManifest {
  const upstreamFiles: StackManifest["upstreamFiles"] = {};
  for (const path of [...(input.paths ?? Object.keys(input.tree))].sort()) {
    const file = input.tree[path];
    if (file === undefined) throw new Error(`no file ${path} in the tree`);
    upstreamFiles[path] = file.executable === true ? { sha256: sha256(file.content), executable: true } : { sha256: sha256(file.content) };
  }
  return {
    id: input.id,
    splice: input.version,
    canton: "9.8.1",
    damlSdk: "9.7.1",
    minCompose: "9.0.0",
    upstream: { repository: input.repository, tag: input.version, path: input.folder },
    upstreamFiles,
  };
}
