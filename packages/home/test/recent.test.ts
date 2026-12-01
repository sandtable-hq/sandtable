import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { RECENT_LIMIT, RecentUnreadable, readRecent, recordRecent } from "../src/index.ts";
import { Temp } from "./helpers.ts";

const temp = new Temp();
after(() => temp.cleanup());

test("the recent list keeps each folder once, newest first, owner-only, at most RECENT_LIMIT", async () => {
  const home = await temp.dir();
  assert.deepEqual(await readRecent(home), [], "no file yet: an empty list");
  await recordRecent(
    home,
    { folder: "/x/hello", source: "https://github.com/acme/hello", network: "hello", event: "prepared" },
    new Date("2026-12-01T10:00:00Z"),
  );
  await recordRecent(
    home,
    { folder: "/x/vaults", source: "https://example.com/vaults/sandtable.json", network: null, event: "opened" },
    new Date("2026-12-01T11:00:00Z"),
  );
  await recordRecent(
    home,
    { folder: "/x/hello", source: "https://github.com/acme/hello", network: "hello", event: "opened" },
    new Date("2026-12-01T12:00:00Z"),
  );
  const list = await readRecent(home);
  assert.deepEqual(
    list.map((item) => `${item.folder} ${item.event} ${item.at}`),
    ["/x/hello opened 2026-12-01T12:00:00.000Z", "/x/vaults opened 2026-12-01T11:00:00.000Z"],
  );
  assert.equal((await stat(join(home, "recent.json"))).mode & 0o777, 0o600);
  for (let index = 0; index < RECENT_LIMIT + 5; index++)
    await recordRecent(home, { folder: `/x/${index}`, source: `/x/${index}`, network: null, event: "opened" });
  const full = await readRecent(home);
  assert.equal(full.length, RECENT_LIMIT);
  assert.equal(full[0]?.folder, `/x/${RECENT_LIMIT + 4}`);
});

test("a list that cannot be read is unknown, never empty, and is never written over", async () => {
  const home = await temp.dir();
  await writeFile(join(home, "recent.json"), "{ not json");
  await assert.rejects(readRecent(home), (error: unknown) => error instanceof RecentUnreadable && /is not JSON. Fix it, or remove it/.test(error.message));
  await assert.rejects(recordRecent(home, { folder: "/x", source: "/x", network: null, event: "opened" }), RecentUnreadable);
  assert.equal(await readFile(join(home, "recent.json"), "utf8"), "{ not json");
  await writeFile(join(home, "recent.json"), JSON.stringify({ recentVersion: 1, examples: [{ folder: "/x" }] }));
  await assert.rejects(readRecent(home), /is not a list of examples/);
});
