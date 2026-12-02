// A v2 network read from several files (PLAN.md v6, section 10.1): each change goes to the file that
// declares what it changes, an app spec named by URL is never written, a cancelled removal is put
// back in the file it came from, and the lock records each app spec.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { downloadedPath, type NetworkChange } from "@sandtable/model";
import { checkFiles, readSpec, type SpecFile } from "@sandtable/store";
import { EventBus, NetworkController, ServiceError, applyChangesToFiles, restoreRemovedInFiles } from "../src/index.ts";
import { harness, type Harness } from "./fakes.ts";

const DEX_URL = "https://example.com/dex/sandtable.app.json";
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const REGISTRY = {
  apiVersion: "sandtable-app/v1",
  app: "registry",
  synchronizer: "global",
  validators: [{ id: "registry" }, { id: "issuer" }],
  seed: { parties: [{ alias: "registry-admin", on: "registry" }] },
};
const DEX = { apiVersion: "sandtable-app/v1", app: "dex", synchronizer: "global", validators: [{ id: "dex" }] };
const DEX_TEXT = json(DEX);

function network(apps: unknown[] = [{ path: "apps/registry/sandtable.app.json" }, { url: DEX_URL, sha256: sha(DEX_TEXT) }]): Record<string, unknown> {
  return {
    apiVersion: "sandtable/v2",
    name: "tokens",
    stack: "splice-0.10.3",
    synchronizer: { id: "global" },
    apps,
    validators: [{ id: "wallet" }],
    seed: { parties: [{ alias: "alice", on: "wallet" }] },
  };
}

// The three files as the store reads them, in memory.
async function read() {
  const files: SpecFile[] = [
    { name: "sandtable.json", path: "/p/sandtable.json", writable: true, app: null, raw: network() },
    { name: "apps/registry/sandtable.app.json", path: "/p/apps/registry/sandtable.app.json", writable: true, app: null, raw: REGISTRY },
    { name: DEX_URL, path: "/p/.sandtable/_downloads/x.app.json", writable: false, app: null, raw: DEX },
  ];
  const result = await checkFiles(files, null);
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}

const rawOf = (files: readonly SpecFile[], name: string): Record<string, unknown> => files.find((file) => file.name === name)?.raw as Record<string, unknown>;

test("each change goes to the file that declares what it changes", async () => {
  const current = await read();
  const changes: NetworkChange[] = [
    { op: "add-validator", id: "traders" },
    { op: "remove-unit", id: "registry" },
    { op: "adopt-party", party: { alias: "bob", on: "wallet" } },
    { op: "set-intent", id: "dex", intent: "stopped" },
  ];
  const applied = applyChangesToFiles(current, changes);
  assert.deepEqual(applied.changed, ["sandtable.json", "apps/registry/sandtable.app.json"]);
  assert.deepEqual(rawOf(applied.files, "sandtable.json")["validators"], [{ id: "wallet" }, { id: "traders" }], "a new validator belongs to no app");
  assert.deepEqual((rawOf(applied.files, "sandtable.json")["seed"] as { parties: unknown[] }).parties, [
    { alias: "alice", on: "wallet" },
    { alias: "bob", on: "wallet" },
  ]);
  // The registry loses its validator and the party on it.
  assert.deepEqual(rawOf(applied.files, "apps/registry/sandtable.app.json")["validators"], [{ id: "issuer" }]);
  assert.deepEqual((rawOf(applied.files, "apps/registry/sandtable.app.json")["seed"] as { parties: unknown[] }).parties, []);
  assert.deepEqual(applied.intents, { dex: "stopped" });
  assert.deepEqual(rawOf(current.files, "apps/registry/sandtable.app.json")["validators"], REGISTRY.validators, "the files read are left as they were");
});

test("a DAR adopted on validators of several files goes to each, with a path relative to the file that takes it", async () => {
  const current = await read();
  const applied = applyChangesToFiles(current, [{ op: "adopt-dar", dar: { path: "./dars/token.dar", on: ["wallet", "registry"] } }]);
  assert.deepEqual((rawOf(applied.files, "sandtable.json")["seed"] as { dars: unknown[] }).dars, [{ path: "./dars/token.dar", on: ["wallet"] }]);
  assert.deepEqual((rawOf(applied.files, "apps/registry/sandtable.app.json")["seed"] as { dars: unknown[] }).dars, [
    { path: "../../dars/token.dar", on: ["registry"] },
  ]);
  const checked = await checkFiles(applied.files, null);
  assert.ok(checked.ok, JSON.stringify(checked));
  assert.deepEqual(checked.spec.seed.dars, [{ path: "dars/token.dar", on: ["registry", "wallet"] }], "both entries resolve to the one DAR");
});

test("an app spec named by URL is never written, and the network's one synchronizer is kept", async () => {
  const current = await read();
  const refused = (changes: NetworkChange[], pattern: RegExp): void =>
    assert.throws(
      () => applyChangesToFiles(current, changes),
      (error: unknown) => error instanceof ServiceError && error.code === "invalid-request" && pattern.test(error.message),
    );
  refused(
    [{ op: "remove-unit", id: "dex" }],
    /validator "dex" is in https:\/\/example\.com\/dex\/sandtable\.app\.json, an app spec named by URL, which Sandtable never writes/,
  );
  refused([{ op: "adopt-user", user: { id: "trader", on: "dex", rights: [] } }], /an app spec named by URL/);
  refused([{ op: "add-validator", id: "registry" }], /a unit "registry" already exists/);
  refused([{ op: "add-validator", id: "late", connects: ["other"] }], /every validator links to the network's one synchronizer, "global"/);
  refused([{ op: "remove-unit", id: "global" }], /the sv unit/);
  refused([{ op: "remove-unit", id: "dex" }], /an app spec named by URL/);
  const left = applyChangesToFiles(current, [{ op: "remove-unit", id: "issuer" }]);
  assert.throws(
    () => applyChangesToFiles({ ...current, files: left.files }, [{ op: "remove-unit", id: "registry" }]),
    /"registry" is the only validator of app registry, and an app needs one. Remove the app from sandtable.json's apps instead/,
  );
  refused([{ op: "set-intent", id: "global", intent: "offline" }], /cannot be taken offline/);
  refused([{ op: "set-intent", id: "nobody", intent: "stopped" }], /there is no unit "nobody"/);
});

test("a cancelled removal goes back into the file it came from", async () => {
  const current = await read();
  const applied = applyChangesToFiles(current, [{ op: "remove-unit", id: "registry" }]);
  const before = { files: current.files.map((file) => ({ name: file.name, raw: file.raw })) };
  const back = restoreRemovedInFiles(applied.files, before, ["registry"]);
  assert.deepEqual(back.changed, ["apps/registry/sandtable.app.json"]);
  assert.deepEqual(rawOf(back.files, "apps/registry/sandtable.app.json"), REGISTRY);
});

// ---- Through the network service, on disk -------------------------------------------------------

const open: Harness[] = [];
const controllers: NetworkController[] = [];
after(async () => {
  for (const controller of controllers) await controller.close();
  for (const h of open) await h.cleanup();
});

async function setup(): Promise<{ h: Harness; network: NetworkController }> {
  const h = await harness(network());
  open.push(h);
  await mkdir(join(h.dir, "apps", "registry"), { recursive: true });
  await writeFile(join(h.dir, "apps", "registry", "sandtable.app.json"), json(REGISTRY));
  await mkdir(join(h.dir, ".sandtable", "_downloads"), { recursive: true });
  await writeFile(join(h.dir, downloadedPath("app-spec", sha(DEX_TEXT))), DEX_TEXT);
  const controller = await NetworkController.open(h.ctx, new EventBus(), { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1, followIntervalMs: 20 });
  controllers.push(controller);
  return { h, network: controller };
}

test("the network service writes each changed file, records app specs in the lock, and puts a cancelled removal back", async () => {
  const { h, network: service } = await setup();
  const first = await readSpec(h.ctx.project.spec);
  assert.ok(first.ok, JSON.stringify(first));
  await service.planFromSpec();
  const lock = JSON.parse(await readFile(h.ctx.project.lock, "utf8")) as { appSpecs?: Record<string, { source: string; sha256: string }> };
  assert.deepEqual(lock.appSpecs, {
    registry: { source: "apps/registry/sandtable.app.json", sha256: sha(json(REGISTRY)) },
    dex: { source: DEX_URL, sha256: sha(DEX_TEXT) },
  });

  const registryPath = join(h.dir, "apps", "registry", "sandtable.app.json");
  const networkText = await readFile(h.ctx.project.spec, "utf8");
  const plan = await service.change({ baseRevision: first.revision, changes: [{ op: "remove-unit", id: "registry" }] });
  assert.deepEqual((JSON.parse(await readFile(registryPath, "utf8")) as { validators: unknown[] }).validators, [{ id: "issuer" }]);
  assert.equal(await readFile(h.ctx.project.spec, "utf8"), networkText, "the network spec is not written");
  await service.cancel(plan.id);
  assert.deepEqual(JSON.parse(await readFile(registryPath, "utf8")), REGISTRY, "the registry is back");
  assert.ok(h.logs.some((line) => line.includes("registry are back in the spec")));
});

test("the snapshot lists the apps the network is composed of, as their specs declare them", async () => {
  const { network: service } = await setup();
  const snapshot = await service.snapshot();
  assert.deepEqual(
    snapshot.apps.map((app) => [app.id, app.source.kind, app.validators, app.parties]),
    [
      ["registry", "path", ["registry", "issuer"], ["registry-admin"]],
      ["dex", "url", ["dex"], []],
    ],
  );
  assert.ok(!snapshot.apps.some((app) => app.validators.includes("wallet")), "a validator of no app is in no app");
});
