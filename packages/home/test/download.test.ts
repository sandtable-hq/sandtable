import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, lstat, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { makeZip } from "@sandtable/dar/testing";
import { parseSpec, type NetworkSpec } from "@sandtable/model";
import { ChecksumMismatch, DownloadError, cachedDownload, ensureDownloads, fetchLimited, unpackZip, UnsafeArchive, ARCHIVE_LIMITS } from "../src/index.ts";
import { Temp, serve } from "./helpers.ts";

const temp = new Temp();
after(() => temp.cleanup());

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

test("a download is limited in size, says what went wrong, and never follows a redirect off https", async () => {
  const big = new Uint8Array(4096);
  const server = await serve({
    "/ok": "fine",
    "/big": big,
    "/streamed": (_request, response) => {
      // No content-length: the limit is found while reading.
      response.writeHead(200);
      response.end(Buffer.alloc(4096));
    },
  });
  try {
    assert.deepEqual(await fetchLimited(`${server.base}/ok`, { maxBytes: 100 }), text("fine"));
    await assert.rejects(fetchLimited(`${server.base}/big`, { maxBytes: 100 }), /is 4 KiB, more than/);
    await assert.rejects(fetchLimited(`${server.base}/streamed`, { maxBytes: 100 }), /is larger than the 0 KiB Sandtable takes|is larger than/);
    await assert.rejects(fetchLimited(`${server.base}/missing`, { maxBytes: 100 }), /answered HTTP 404/);
    await assert.rejects(fetchLimited("http://example.com/x.dar", { maxBytes: 100 }), /is not an https URL, or an http URL on this machine/);
    await assert.rejects(fetchLimited("file:///etc/hosts", { maxBytes: 100 }), /a spec names its files by https URL/);
    // A redirect that lands on http elsewhere: a fetch that reports where it ended.
    const redirected = async (): Promise<Response> => Object.defineProperty(new Response("x"), "url", { value: "http://example.com/x.dar" });
    await assert.rejects(
      fetchLimited(`${server.base}/ok`, { maxBytes: 100, fetch: redirected }),
      /redirects to http:\/\/example.com\/x.dar, which is neither https nor this machine/,
    );
    const hanging = (_url: string, init: { signal: AbortSignal }): Promise<Response> =>
      new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    await assert.rejects(fetchLimited(`${server.base}/ok`, { maxBytes: 100, fetch: hanging, timeoutMs: 20 }), /did not answer within 0 seconds/);
  } finally {
    await server.close();
  }
  // A file URL, for the spec itself.
  const dir = await temp.dir();
  await writeFile(join(dir, "sandtable.json"), "{}");
  assert.deepEqual(await fetchLimited(`file://${join(dir, "sandtable.json")}`, { maxBytes: 100, allowFile: true }), text("{}"));
});

test("a download is checked against its sha256 before it is kept, kept by checksum, and taken from the cache after", async () => {
  const dar = text("a DAR's bytes");
  const server = await serve({ "/app.dar": dar, "/other.dar": "something else" });
  const cacheDir = join(await temp.dir(), "cache", "sha256");
  const said: string[] = [];
  const options = { cacheDir, maxBytes: 1024, say: (line: string) => said.push(line) };
  try {
    const first = await cachedDownload(`${server.base}/app.dar`, sha(dar), options);
    assert.equal(first.from, "network");
    assert.deepEqual(first.bytes, dar);
    assert.deepEqual(said, [`Downloading ${server.base}/app.dar`]);
    const kept = join(cacheDir, sha(dar));
    assert.deepEqual(new Uint8Array(await readFile(kept)), dar);
    assert.equal((await stat(kept)).mode & 0o777, 0o444, "read-only");

    // The same bytes again, even from another URL: from the cache, without a request.
    const hits = server.hits.length;
    assert.equal((await cachedDownload(`${server.base}/somewhere-else.dar`, sha(dar), options)).from, "cache");
    assert.equal(server.hits.length, hits);

    // A mismatch names both checksums, and nothing is kept.
    const expected = "0".repeat(64);
    await assert.rejects(cachedDownload(`${server.base}/other.dar`, expected, options), (error: unknown) => {
      assert.ok(error instanceof ChecksumMismatch);
      assert.equal(error.expected, expected);
      assert.equal(error.actual, sha(text("something else")));
      assert.match(error.message, new RegExp(`has sha256 ${error.actual}, but the spec says ${expected}. Nothing of it was kept`));
      return true;
    });
    assert.deepEqual((await readdir(cacheDir)).sort(), [sha(dar)]);
  } finally {
    await server.close();
  }
  // A damaged cache entry is fetched again; with the server gone, that fails and says so.
  await writeFile(join(cacheDir, `${"1".repeat(64)}`), "damaged");
  await assert.rejects(cachedDownload(`${server.base}/app.dar`, "1".repeat(64), options), DownloadError);
});

function zipOf(entries: { name: string; data?: string; unixMode?: number }[]): Uint8Array {
  return makeZip(
    entries.map((entry) => ({
      name: entry.name,
      data: text(entry.data ?? ""),
      method: 8,
      ...(entry.unixMode === undefined ? {} : { unixMode: entry.unixMode }),
    })),
  );
}

test("an archive unpacks into a new folder, read-only, with its folders", async () => {
  const dir = await temp.dir();
  const target = join(dir, "ui");
  const unpacked = await unpackZip(
    zipOf([
      { name: "index.html", data: "<!doctype html>", unixMode: 0o100644 },
      { name: "assets/", unixMode: 0o040755 },
      { name: "assets/app.js", data: "console.log(1)" },
    ]),
    target,
  );
  assert.deepEqual(unpacked, { files: 2, bytes: 29 });
  assert.equal(await readFile(join(target, "assets", "app.js"), "utf8"), "console.log(1)");
  assert.equal((await stat(join(target, "index.html"))).mode & 0o777, 0o444);
  assert.deepEqual(await readdir(dir), ["ui"], "no partial folder left");
});

test("an archive with a symbolic link, a path outside it, too many entries, or too many bytes is refused, and leaves nothing", async () => {
  const dir = await temp.dir();
  const refused = async (bytes: Uint8Array, pattern: RegExp, limits = ARCHIVE_LIMITS): Promise<void> => {
    await assert.rejects(unpackZip(bytes, join(dir, "ui"), limits), (error: unknown) => error instanceof UnsafeArchive && pattern.test(error.message));
    assert.deepEqual(await readdir(dir), [], "nothing left behind");
  };
  await refused(zipOf([{ name: "index.html" }, { name: "link", data: "/etc/passwd", unixMode: 0o120777 }]), /link is a symbolic link/);
  await refused(zipOf([{ name: "fifo", unixMode: 0o010644 }]), /fifo is neither a file nor a folder/);
  await refused(zipOf([{ name: "../evil.js" }]), /leaves the archive's folder/);
  await refused(zipOf([{ name: "a/../../evil.js" }]), /leaves the archive's folder/);
  await refused(zipOf([{ name: "/etc/evil" }]), /is an absolute path/);
  await refused(zipOf([{ name: "C:/evil" }]), /is an absolute path/);
  await refused(zipOf([{ name: "a\\..\\evil" }]), /backslash/);
  await refused(zipOf([{ name: "index.html" }, { name: "INDEX.html" }]), /is in it twice/);
  await refused(
    zipOf([
      { name: "a", data: "file" },
      { name: "a/b", data: "under a file" },
    ]),
    /is in it twice, as a file and a folder/,
  );
  await refused(zipOf([{ name: "a" }, { name: "b" }, { name: "c" }]), /holds 3 entries, more than the 2/, { entries: 2, bytes: 1024 });
  await refused(zipOf([{ name: "a", data: "x".repeat(2000) }]), /unpacks to 2000 bytes, more than/, { entries: 10, bytes: 1024 });
  await refused(text("not a zip"), /not a zip archive Sandtable can read/);
});

function specWith(base: string, sums: { dar: string; ui: string; guide: string }): NetworkSpec {
  const parsed = parseSpec({
    apiVersion: "sandtable/v1",
    name: "packed",
    stack: "splice-0.10.3",
    units: [
      { id: "global", kind: "sv" },
      { id: "bank-a", kind: "validator" },
    ],
    seed: {
      parties: [{ alias: "alice", on: "bank-a" }],
      users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }],
      dars: [{ url: `${base}/app.dar`, sha256: sums.dar, on: ["bank-a"] }],
    },
    apps: [{ id: "packed", ui: { archive: { url: `${base}/ui.zip`, sha256: sums.ui } }, on: ["bank-a"], users: ["alice-app"] }],
    guide: { url: `${base}/GUIDE.md`, sha256: sums.guide },
  });
  assert.ok(parsed.ok, JSON.stringify(parsed.ok ? null : parsed.problems));
  return parsed.value;
}

test("every file a spec names by URL is put in its folder, checked; what is there already is used as it is", async () => {
  const dar = text("dar bytes");
  const ui = zipOf([{ name: "index.html", data: "<!doctype html><title>Packed</title>" }]);
  const guide = text("# Packed\n");
  const server = await serve({ "/app.dar": dar, "/ui.zip": ui, "/GUIDE.md": guide });
  const folder = await temp.dir();
  const cacheDir = join(await temp.dir(), "cache");
  const said: string[] = [];
  try {
    const spec = specWith(server.base, { dar: sha(dar), ui: sha(ui), guide: sha(guide) });
    const first = await ensureDownloads(spec, folder, { cacheDir, say: (line) => said.push(line) });
    assert.deepEqual(first.problems, []);
    assert.deepEqual(
      first.fetched.map((item) => item.kind),
      ["dar", "ui-archive", "guide"],
    );
    assert.deepEqual(new Uint8Array(await readFile(join(folder, ".sandtable", "_downloads", `${sha(dar)}.dar`))), dar);
    assert.equal(await readFile(join(folder, ".sandtable", "_downloads", sha(ui), "index.html"), "utf8"), "<!doctype html><title>Packed</title>");
    assert.equal(await readFile(join(folder, ".sandtable", "_downloads", `${sha(guide)}.md`), "utf8"), "# Packed\n");
    // The example's .sandtable folder ignores everything in it, for git.
    assert.match(await readFile(join(folder, ".sandtable", ".gitignore"), "utf8"), /^\*$/m);
    assert.ok(said.some((line) => line === `Checked the DAR against its sha256 ${sha(dar)}`));

    const second = await ensureDownloads(spec, folder, { cacheDir });
    assert.equal(second.present.length, 3);
    // Another folder takes them from the cache.
    const other = await temp.dir();
    const hits = server.hits.length;
    const third = await ensureDownloads(spec, other, { cacheDir });
    assert.equal(third.cached.length, 3);
    assert.equal(server.hits.length, hits);

    // A copy changed in the folder is replaced by the checked one, from the cache.
    const copy = join(folder, ".sandtable", "_downloads", `${sha(dar)}.dar`);
    await chmod(copy, 0o644);
    await writeFile(copy, "tampered");
    const fourth = await ensureDownloads(spec, folder, { cacheDir });
    assert.deepEqual(
      fourth.cached.map((item) => item.kind),
      ["dar"],
    );
    assert.deepEqual(new Uint8Array(await readFile(copy)), dar);
  } finally {
    await server.close();
  }
});

test("a file whose bytes are not its sha256, or an archive that cannot be unpacked, is a problem at its place in the spec, and the rest still arrive", async () => {
  const dar = text("dar bytes");
  const unsafe = zipOf([{ name: "../evil.js", data: "x" }]);
  const guide = text("# Guide\n");
  const server = await serve({ "/app.dar": "not the bytes the spec says", "/ui.zip": unsafe, "/GUIDE.md": guide });
  const folder = await temp.dir();
  try {
    const spec = specWith(server.base, { dar: sha(dar), ui: sha(unsafe), guide: sha(guide) });
    const result = await ensureDownloads(spec, folder, { cacheDir: join(await temp.dir(), "cache") });
    assert.deepEqual(
      result.problems.map((problem) => problem.path),
      ["seed.dars.0.sha256", "apps.0.ui.archive.url"],
    );
    assert.match(result.problems[0]?.message ?? "", new RegExp(`has sha256 ${sha(text("not the bytes the spec says"))}, but the spec says ${sha(dar)}`));
    assert.match(result.problems[1]?.message ?? "", /cannot be unpacked: "..\/evil.js" leaves the archive's folder/);
    assert.deepEqual(
      result.fetched.map((item) => item.kind),
      ["guide"],
    );
    await assert.rejects(lstat(join(folder, ".sandtable", "_downloads", `${sha(dar)}.dar`)));
    await assert.rejects(lstat(join(folder, ".sandtable", "_downloads", sha(unsafe))));
  } finally {
    await server.close();
  }
});
