import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { AGENTS_FILE, AgentStore, TOKEN_PREFIX } from "./store.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "st-agents-"));
  dirs.push(dir);
  return dir;
}

test("an agent's token lets it in with its access, the file keeps only the token's hash, owner-only, and revoking shuts it out", async () => {
  const dir = await freshDir();
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const store = new AgentStore({ dir, now: () => new Date((clock += 1000)) });
  await store.load();
  assert.equal(store.problem, null);
  assert.deepEqual(store.list(), []);

  const { agent, token } = await store.add("claude-code", "read");
  assert.ok(token.startsWith(TOKEN_PREFIX) && token.length > 40);
  assert.deepEqual(agent, { name: "claude-code", access: "read", createdAt: "2026-12-01T10:00:01.000Z", lastUsedAt: null, tokenHint: token.slice(-4) });
  const text = await readFile(join(dir, AGENTS_FILE), "utf8");
  assert.ok(!text.includes(token), "the token itself is never written");
  assert.equal((await stat(join(dir, AGENTS_FILE))).mode & 0o777, 0o600);

  assert.deepEqual(store.verify(token), { name: "claude-code", access: "read" });
  assert.equal(store.list()[0]?.lastUsedAt, "2026-12-01T10:00:02.000Z");
  assert.equal(store.verify(`${token}x`), null);
  assert.equal(store.verify("someone-else's-token"), null);

  await assert.rejects(store.add("claude-code", "operate"), /exists/);
  const second = await store.add("cursor", "operate");
  // Another daemon start reads the same agents.
  const again = new AgentStore({ dir });
  await again.load();
  assert.deepEqual(again.verify(second.token), { name: "cursor", access: "operate" });
  assert.deepEqual(
    again.list().map((item) => item.name),
    ["claude-code", "cursor"],
  );

  assert.equal((await again.revoke("claude-code")).name, "claude-code");
  assert.equal(again.verify(token), null);
  await assert.rejects(again.revoke("claude-code"), /no agent named claude-code/);
});

test("changes made at once all land", async () => {
  const store = new AgentStore({ dir: await freshDir() });
  await store.load();
  await Promise.all(["a", "b", "c", "d"].map((name) => store.add(name, "read")));
  assert.deepEqual(
    store
      .list()
      .map((agent) => agent.name)
      .sort(),
    ["a", "b", "c", "d"],
  );
});

test("a file that cannot be read lets nobody in, and is never overwritten", async () => {
  const dir = await freshDir();
  const store = new AgentStore({ dir });
  await store.load();
  const { token } = await store.add("bot", "operate");
  await writeFile(join(dir, AGENTS_FILE), "{ not json");
  await store.load();
  assert.match(store.problem ?? "", /is not JSON/);
  assert.equal(store.verify(token), null);
  assert.deepEqual(store.list(), []);
  await assert.rejects(store.add("other", "read"), /is not JSON/);
  assert.equal(await readFile(join(dir, AGENTS_FILE), "utf8"), "{ not json");

  await writeFile(join(dir, AGENTS_FILE), JSON.stringify({ agents: [{ name: "Bad Name", access: "read" }] }));
  await store.load();
  assert.match(store.problem ?? "", /not an agents file/);
});
