import assert from "node:assert/strict";
import { test } from "node:test";
import { createQueryCache } from "./cache.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("an unknown key is idle, and the snapshot is the same object until it changes", () => {
  const cache = createQueryCache();
  const a = cache.get("x");
  assert.equal(a.status, "idle");
  assert.equal(cache.get("x"), a);
  assert.equal(cache.get("y"), a);
});

test("a fetch goes loading, then ready, and notifies subscribers", async () => {
  let clock = 1000;
  const cache = createQueryCache({ now: () => clock });
  const seen: string[] = [];
  cache.subscribe("network", () => seen.push(cache.get("network").status));
  const d = deferred<{ name: string }>();
  const done = cache.fetch("network", () => d.promise);
  assert.equal(cache.get("network").status, "loading");
  assert.equal(cache.get("network").fetching, true);
  clock = 2000;
  d.resolve({ name: "demo" });
  await done;
  const entry = cache.get<{ name: string }>("network");
  assert.equal(entry.status, "ready");
  assert.deepEqual(entry.data, { name: "demo" });
  assert.equal(entry.updatedAt, 2000);
  assert.equal(entry.fetching, false);
  assert.deepEqual(seen, ["loading", "ready"]);
});

test("concurrent fetches of one key share one load", async () => {
  const cache = createQueryCache();
  let loads = 0;
  const d = deferred<number>();
  const load = () => {
    loads += 1;
    return d.promise;
  };
  const first = cache.fetch("k", load);
  const second = cache.fetch("k", load);
  assert.equal(first, second);
  d.resolve(1);
  await first;
  assert.equal(loads, 1);
});

test("a failed refresh keeps the last data next to the error: unknown, never absent", async () => {
  const cache = createQueryCache();
  await cache.fetch("network", async () => ({ units: 5 }));
  await cache.fetch("network", async () => {
    throw new Error("daemon unreachable");
  });
  const entry = cache.get<{ units: number }>("network");
  assert.equal(entry.status, "error");
  assert.deepEqual(entry.data, { units: 5 });
  assert.match(String(entry.error), /daemon unreachable/);
  await cache.fetch("network", async () => ({ units: 6 }));
  assert.equal(cache.get("network").error, undefined);
});

test("data pushed by the event stream wins over a fetch that started before it", async () => {
  const cache = createQueryCache();
  const d = deferred<string>();
  const done = cache.fetch("plan", () => d.promise);
  cache.set("plan", "from the event stream");
  d.resolve("from an older request");
  await done;
  assert.equal(cache.get("plan").data, "from the event stream");
  assert.equal(cache.get("plan").fetching, false);
});

test("set takes an updater, and invalidate marks entries under a prefix stale", async () => {
  const cache = createQueryCache();
  cache.set<string[]>("core/plans", ["a"]);
  cache.set<string[]>("core/plans", (previous) => [...(previous ?? []), "b"]);
  assert.deepEqual(cache.get("core/plans").data, ["a", "b"]);
  cache.set("core/network", 1);
  cache.set("ledger/updates", 1);
  cache.invalidate("core/");
  assert.equal(cache.get("core/plans").stale, true);
  assert.equal(cache.get("core/network").stale, true);
  assert.equal(cache.get("ledger/updates").stale, false);
  assert.equal(cache.get("never-loaded").stale, false);
});

test("unsubscribed listeners are not called", () => {
  const cache = createQueryCache();
  let calls = 0;
  const unsubscribe = cache.subscribe("k", () => calls++);
  cache.set("k", 1);
  unsubscribe();
  cache.set("k", 2);
  assert.equal(calls, 1);
});
