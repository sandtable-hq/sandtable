// Reading the upstream repository at a tag: which files a folder holds, with their mode, from GitHub's
// git tree API, and each file's bytes from raw.githubusercontent.com at the same URL the stack cache
// fetches (`upstreamFileUrl` in packages/runtime). The first manifest was pinned the same way
// (e2e/spike/pin-upstream.ts). Every request goes through an injected `fetch`.

export interface FetchResponse {
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

// The part of `fetch` this tool uses. The global `fetch` fits it.
export type Fetch = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<FetchResponse>;

export interface RequestOptions {
  fetch: Fetch;
  // Sent to api.github.com only, to raise its rate limit. Never sent to raw.githubusercontent.com.
  token?: string | undefined;
  signal?: AbortSignal | undefined;
  // Per request. Default 60 seconds.
  timeoutMs?: number | undefined;
}

export interface TreeFile {
  // Relative to the folder that was listed.
  path: string;
  executable: boolean;
  // A symbolic link. raw.githubusercontent.com serves something for it, but the cache writes a
  // regular file, so the report points it out.
  symlink: boolean;
}

// A failure that stops the bump before anything is written.
export class BumpError extends Error {
  override name = "BumpError";
}

const API = "https://api.github.com";

// Each part of a path is encoded and the slashes kept, as `upstreamFileUrl` does.
function encodePath(value: string): string {
  return value.split("/").map(encodeURIComponent).join("/");
}

export function treeUrl(repository: string, tag: string): string {
  return `${API}/repos/${encodePath(repository)}/git/trees/${encodePath(tag)}?recursive=1`;
}

export function compareUrl(repository: string, fromTag: string, toTag: string): string {
  return `https://github.com/${encodePath(repository)}/compare/${encodePath(fromTag)}...${encodePath(toTag)}`;
}

// GET a URL and return its body. Any failure, including a status other than 2xx, throws a BumpError
// that names the URL.
export async function get(url: string, options: RequestOptions): Promise<Uint8Array> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 60_000);
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
  const headers: Record<string, string> = {};
  if (url.startsWith(`${API}/`)) {
    headers["Accept"] = "application/vnd.github+json";
    headers["User-Agent"] = "sandtable-stack-bump";
    if (options.token !== undefined && options.token !== "") headers["Authorization"] = `Bearer ${options.token}`;
  }
  let response: FetchResponse;
  let body: ArrayBuffer;
  try {
    response = await options.fetch(url, { signal, headers });
    if (!response.ok) throw new BumpError(`fetching ${url} failed with HTTP ${response.status}${hint(url, response.status)}`);
    body = await response.arrayBuffer();
  } catch (error) {
    if (error instanceof BumpError) throw error;
    throw new BumpError(`fetching ${url} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return new Uint8Array(body);
}

function hint(url: string, status: number): string {
  if (!url.startsWith(`${API}/`)) return "";
  if (status === 404) return ". Check that the repository and the tag exist";
  if (status === 403 || status === 429) return ". GitHub's API may be limiting requests: set GITHUB_TOKEN";
  return "";
}

interface RawTreeEntry {
  path?: unknown;
  mode?: unknown;
  type?: unknown;
}

// Every file under `folder` at `tag`, sorted by path. Directories and submodules are left out.
export async function listFolder(repository: string, tag: string, folder: string, options: RequestOptions): Promise<TreeFile[]> {
  const url = treeUrl(repository, tag);
  const text = new TextDecoder().decode(await get(url, options));
  let listing: { tree?: unknown; truncated?: unknown };
  try {
    listing = JSON.parse(text) as { tree?: unknown; truncated?: unknown };
  } catch {
    throw new BumpError(`${url} did not return JSON`);
  }
  if (!Array.isArray(listing.tree)) throw new BumpError(`${url} returned no tree`);
  if (listing.truncated === true) throw new BumpError(`${url} returned a truncated tree, so some files would be missing`);
  const prefix = `${folder}/`;
  const files: TreeFile[] = [];
  for (const entry of listing.tree as RawTreeEntry[]) {
    if (typeof entry !== "object" || entry === null || typeof entry.path !== "string" || typeof entry.mode !== "string" || entry.type !== "blob") continue;
    if (!entry.path.startsWith(prefix)) continue;
    files.push({ path: entry.path.slice(prefix.length), executable: entry.mode === "100755", symlink: entry.mode === "120000" });
  }
  return files.sort((a, b) => compareText(a.path, b.path));
}

// Order by UTF-16 code units, which does not depend on the locale. The first manifest is in this order.
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Runs `fn` over `items` with at most `limit` calls in flight, keeping the order of the results.
// After a failure no new call starts, and the first error is thrown once the calls in flight finish.
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async (): Promise<void> => {
    while (failure === undefined && next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await fn(items[index] as T);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  if (failure !== undefined) throw failure.error;
  return results;
}
