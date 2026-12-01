import assert from "node:assert/strict";
import { test } from "node:test";
import { BumpError, compareUrl, get, listFolder, mapLimit, treeUrl, type Fetch } from "./upstream.ts";

function serving(body: string, status = 200): Fetch {
  return async () => ({ ok: status >= 200 && status < 300, status, arrayBuffer: async () => new TextEncoder().encode(body).buffer as ArrayBuffer });
}

test("URLs name the repository and tag with each part encoded", () => {
  assert.equal(treeUrl("example/upstream", "9.9.2"), "https://api.github.com/repos/example/upstream/git/trees/9.9.2?recursive=1");
  assert.equal(treeUrl("example/upstream", "release/a b"), "https://api.github.com/repos/example/upstream/git/trees/release/a%20b?recursive=1");
  assert.equal(compareUrl("example/upstream", "9.9.1", "9.9.2"), "https://github.com/example/upstream/compare/9.9.1...9.9.2");
});

test("a folder listing keeps the files under the folder, with their modes", async () => {
  const tree = {
    truncated: false,
    tree: [
      { path: "cluster/compose", mode: "040000", type: "tree" },
      { path: "cluster/compose/b.sh", mode: "100755", type: "blob" },
      { path: "cluster/compose/a/link", mode: "120000", type: "blob" },
      { path: "cluster/compose/a/file.yaml", mode: "100644", type: "blob" },
      { path: "cluster/compose-old/c.yaml", mode: "100644", type: "blob" },
      { path: "cluster/compose/module", mode: "160000", type: "commit" },
      { path: 7, mode: "100644", type: "blob" },
      null,
    ],
  };
  const files = await listFolder("example/upstream", "t", "cluster/compose", { fetch: serving(JSON.stringify(tree)) });
  assert.deepEqual(files, [
    { path: "a/file.yaml", executable: false, symlink: false },
    { path: "a/link", executable: false, symlink: true },
    { path: "b.sh", executable: true, symlink: false },
  ]);
  await assert.rejects(listFolder("example/upstream", "t", "x", { fetch: serving('{"message": "Not Found"}') }), /returned no tree/);
});

test("get names the URL in every failure, and gives up after the timeout", async () => {
  await assert.rejects(
    get("https://example.test/a", { fetch: serving("", 500) }),
    (error) => error instanceof BumpError && error.message === "fetching https://example.test/a failed with HTTP 500",
  );
  const throwing: Fetch = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(get("https://example.test/b", { fetch: throwing }), /^BumpError: fetching https:\/\/example\.test\/b failed: fetch failed$/);
  const hanging: Fetch = (_url, init) =>
    new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason as Error), { once: true }));
  // The timeout's timer does not keep Node running, as a real request's socket would, so this does.
  const keepAlive = setTimeout(() => undefined, 5_000);
  try {
    await assert.rejects(
      get("https://example.test/c", { fetch: hanging, timeoutMs: 10 }),
      /^BumpError: fetching https:\/\/example\.test\/c failed: .*(timed out|aborted)/,
    );
  } finally {
    clearTimeout(keepAlive);
  }
});

test("mapLimit keeps the order, bounds the calls in flight, and starts nothing after a failure", async () => {
  let inFlight = 0;
  let most = 0;
  const results = await mapLimit([5, 1, 3, 2, 4], 2, async (value) => {
    inFlight += 1;
    most = Math.max(most, inFlight);
    await new Promise((resolve) => setTimeout(resolve, value));
    inFlight -= 1;
    return value * 10;
  });
  assert.deepEqual(results, [50, 10, 30, 20, 40]);
  assert.equal(most, 2);

  const started: number[] = [];
  await assert.rejects(
    mapLimit([1, 2, 3, 4], 1, async (value) => {
      started.push(value);
      if (value === 2) throw new Error("two");
      return value;
    }),
    /two/,
  );
  assert.deepEqual(started, [1, 2]);
});
