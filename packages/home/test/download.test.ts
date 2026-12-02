import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, lstat, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseSpec, type NetworkSpec } from "@sandtable/model";
import { ChecksumMismatch, DownloadError, cachedDownload, ensureDownloads, fetchLimited } from "../src/index.ts";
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

function specWith(base: string, sums: { app: string; lib: string }): NetworkSpec {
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
      dars: [
        { url: `${base}/app.dar`, sha256: sums.app, on: ["bank-a"] },
        { url: `${base}/lib.dar`, sha256: sums.lib, on: ["bank-a"] },
      ],
    },
  });
  assert.ok(parsed.ok, JSON.stringify(parsed.ok ? null : parsed.problems));
  return parsed.value;
}

test("every DAR a spec names by URL is put in its folder, checked; what is there already is used as it is", async () => {
  const app = text("app dar bytes");
  const lib = text("lib dar bytes");
  const server = await serve({ "/app.dar": app, "/lib.dar": lib });
  const folder = await temp.dir();
  const cacheDir = join(await temp.dir(), "cache");
  const said: string[] = [];
  try {
    const spec = specWith(server.base, { app: sha(app), lib: sha(lib) });
    const first = await ensureDownloads(spec, folder, { cacheDir, say: (line) => said.push(line) });
    assert.deepEqual(first.problems, []);
    assert.equal(first.fetched.length, 2);
    assert.deepEqual(new Uint8Array(await readFile(join(folder, ".sandtable", "_downloads", `${sha(app)}.dar`))), app);
    // The project's .sandtable folder ignores everything in it, for git.
    assert.match(await readFile(join(folder, ".sandtable", ".gitignore"), "utf8"), /^\*$/m);
    assert.ok(said.some((line) => line === `Checked the DAR against its sha256 ${sha(app)}`));

    const second = await ensureDownloads(spec, folder, { cacheDir });
    assert.equal(second.present.length, 2);
    // Another folder takes them from the cache.
    const other = await temp.dir();
    const hits = server.hits.length;
    const third = await ensureDownloads(spec, other, { cacheDir });
    assert.equal(third.cached.length, 2);
    assert.equal(server.hits.length, hits);

    // A copy changed in the folder is replaced by the checked one, from the cache.
    const copy = join(folder, ".sandtable", "_downloads", `${sha(app)}.dar`);
    await chmod(copy, 0o644);
    await writeFile(copy, "tampered");
    const fourth = await ensureDownloads(spec, folder, { cacheDir });
    assert.equal(fourth.cached.length, 1);
    assert.deepEqual(new Uint8Array(await readFile(copy)), app);
    assert.equal((await stat(copy)).mode & 0o777, 0o444, "read-only");
  } finally {
    await server.close();
  }
});

test("a DAR whose bytes are not its sha256 is a problem at its place in the spec, and the rest still arrive", async () => {
  const app = text("app dar bytes");
  const lib = text("lib dar bytes");
  const server = await serve({ "/app.dar": "not the bytes the spec says", "/lib.dar": lib });
  const folder = await temp.dir();
  try {
    const spec = specWith(server.base, { app: sha(app), lib: sha(lib) });
    const result = await ensureDownloads(spec, folder, { cacheDir: join(await temp.dir(), "cache") });
    assert.deepEqual(
      result.problems.map((problem) => problem.path),
      ["seed.dars.0.sha256"],
    );
    assert.match(result.problems[0]?.message ?? "", new RegExp(`has sha256 ${sha(text("not the bytes the spec says"))}, but the spec says ${sha(app)}`));
    assert.equal(result.fetched.length, 1);
    await assert.rejects(lstat(join(folder, ".sandtable", "_downloads", `${sha(app)}.dar`)));
    assert.deepEqual(await readdir(join(folder, ".sandtable", "_downloads")), [`${sha(lib)}.dar`]);
  } finally {
    await server.close();
  }
});
