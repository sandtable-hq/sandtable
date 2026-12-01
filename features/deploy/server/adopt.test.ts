import assert from "node:assert/strict";
import { test } from "node:test";
import { NetworkChangeSchema } from "@sandtable/model";
import { createMemoryDarStore } from "./dar-store.ts";
import { adopt } from "./adopt.ts";
import { uploadDar } from "./dars.ts";
import { harness, memoryDeps, specOf } from "./testing.ts";

test("adding a party writes one adopt-party change against the revision on disk and returns the plan", async () => {
  const h = harness();
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true });
  const result = await adopt({ kind: "party", id: "alice::1220", on: "bank-a" }, h.ctx, memoryDeps());
  assert.deepEqual(result.changes, [{ op: "adopt-party", party: { alias: "alice", on: "bank-a" } }]);
  assert.deepEqual(h.changes, [{ baseRevision: "rev-on-disk", changes: result.changes }]);
  assert.equal(result.plan?.id, "plan-1");
  for (const change of result.changes) assert.ok(NetworkChangeSchema.safeParse(change).success);
});

test("a preview writes nothing, and the caller's revision is passed through", async () => {
  const h = harness();
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true });
  const preview = await adopt({ kind: "party", id: "alice", on: "bank-a", preview: "true" }, h.ctx, memoryDeps());
  assert.equal(preview.plan, null);
  assert.equal(h.changes.length, 0);
  await adopt({ kind: "party", id: "alice", on: "bank-a", baseRevision: "rev-seen" }, h.ctx, memoryDeps());
  assert.equal(h.changes[0]?.baseRevision, "rev-seen");
});

test("a party already in the spec changes nothing, and one that cannot be added is refused with the reason", async () => {
  const spec = specOf({
    seed: {
      parties: [
        { alias: "alice", on: "bank-a" },
        { alias: "bob", on: "bank-b" },
      ],
    },
  });
  const h = harness({ spec });
  h.nodes["bank-a"]!.parties.push({ party: "alice::1220", local: true }, { party: "bob::1220", local: true });
  const same = await adopt({ kind: "party", id: "alice", on: "bank-a" }, h.ctx, memoryDeps());
  assert.deepEqual(same.changes, []);
  assert.equal(same.plan, null);
  await assert.rejects(adopt({ kind: "party", id: "bob", on: "bank-a" }, h.ctx, memoryDeps()), /already declared on bank-b/);
  await assert.rejects(adopt({ kind: "party", id: "carol", on: "bank-a" }, h.ctx, memoryDeps()), /hosts no party with the alias "carol"/);
  await assert.rejects(adopt({ kind: "party", id: "alice", on: "bank-a,bank-b" }, h.ctx, memoryDeps()), /the one validator/);
  assert.equal(h.changes.length, 0);
});

test("adding a user brings the parties its rights and primary party name, parties first", async () => {
  const h = harness();
  const node = h.nodes["bank-a"]!;
  node.parties.push({ party: "alice::1220", local: true }, { party: "carol::1220", local: true });
  node.users.set("alice-app", { primaryParty: "carol::1220", rights: [{ kind: "actAs", party: "alice::1220" }] });
  const result = await adopt({ kind: "user", id: "alice-app", on: "bank-a", preview: true }, h.ctx, memoryDeps());
  assert.deepEqual(result.changes, [
    { op: "adopt-party", party: { alias: "alice", on: "bank-a" } },
    { op: "adopt-party", party: { alias: "carol", on: "bank-a" } },
    { op: "adopt-user", user: { id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }], primaryParty: "carol" } },
  ]);
  assert.match(result.summary.join("\n"), /with 1 right, and "carol" as its primary party/);

  // A primary party the spec cannot hold, such as one hosted elsewhere, is left out with the reason.
  node.users.set("bob-app", { primaryParty: "bob::1220", rights: [] });
  const elsewhere = await adopt({ kind: "user", id: "bob-app", on: "bank-a", preview: true }, h.ctx, memoryDeps());
  assert.deepEqual(elsewhere.changes, [{ op: "adopt-user", user: { id: "bob-app", on: "bank-a", rights: [] } }]);
  assert.match(elsewhere.summary.join("\n"), /primary party is not recorded: bob::1220 is not hosted on bank-a/);
  await assert.rejects(adopt({ kind: "user", id: "ledger-api-user", on: "bank-a" }, h.ctx, memoryDeps()), /creates this user for itself/);
});

test("adding a DAR records its spec path on the validators it was uploaded to, and merges with an existing entry", async () => {
  const h = harness();
  for (const unit of ["bank-a", "bank-b"]) h.nodes[unit]!.darContents.set("dar", [{ packageId: "app", name: "app", version: "1.0.0" }]);
  const deps = memoryDeps("/project", createMemoryDarStore("/project/.sandtable/demo/dars"));
  const uploaded = await uploadDar({ on: "bank-a", content: { fileName: "app-1.0.0.dar", base64: Buffer.from("dar").toString("base64") } }, h.ctx, deps);
  const sha = uploaded.dar.sha256;

  const result = await adopt({ kind: "dar", id: sha.slice(0, 12), preview: true }, h.ctx, deps);
  assert.deepEqual(result.changes, [{ op: "adopt-dar", dar: { path: `./.sandtable/demo/dars/${sha}.dar`, on: ["bank-a"] } }]);
  assert.match(result.summary.join("\n"), /not committed/);

  h.spec = specOf({ seed: { dars: [{ path: `./.sandtable/demo/dars/${sha}.dar`, on: ["bank-a"] }] } });
  const merged = await adopt({ kind: "dar", id: sha, on: "bank-b", preview: true }, h.ctx, deps);
  assert.deepEqual(merged.changes, [{ op: "adopt-dar", dar: { path: `./.sandtable/demo/dars/${sha}.dar`, on: ["bank-a", "bank-b"] } }]);
  const already = await adopt({ kind: "dar", id: sha, preview: true }, h.ctx, deps);
  assert.deepEqual(already.changes, []);

  await assert.rejects(adopt({ kind: "dar", id: "0".repeat(64) }, h.ctx, deps), /No DAR uploaded through Sandtable/);
});
