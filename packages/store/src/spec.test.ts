// Reading a network from sandtable.json and, for sandtable/v2, the app specs it lists (PLAN.md v6,
// section 10.1): by path relative to sandtable.json, or from the checked copy of a download.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { downloadedPath, networkFileOf, parseSpec, type NetworkSpecInput } from "@sandtable/model";
import { V1_REFUSED, checkFiles, readSpec } from "./index.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const DEX_URL = "https://example.com/dex/sandtable.app.json";
const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const registry = {
  apiVersion: "sandtable-app/v1",
  app: "registry",
  synchronizer: "global",
  validators: [{ id: "registry" }],
  seed: { parties: [{ alias: "registry-admin", on: "registry" }] },
};
const dex = {
  apiVersion: "sandtable-app/v1",
  app: "dex",
  title: "DEX",
  synchronizer: "global",
  validators: [{ id: "dex" }],
};

// A workspace with the network in net/, the registry beside it in registry/, and the dex's spec as
// the checked copy of its download.
async function workspace(fields: Record<string, unknown> = {}): Promise<{ root: string; spec: string; dexText: string }> {
  const root = await mkdtemp(join(tmpdir(), "st-spec-v2-"));
  dirs.push(root);
  await mkdir(join(root, "net"));
  await mkdir(join(root, "registry"));
  await writeFile(join(root, "registry", "sandtable.app.json"), json(registry));
  const dexText = json(dex);
  const network = {
    apiVersion: "sandtable/v2",
    name: "tokens",
    stack: "splice-0.10.3",
    synchronizer: { id: "global" },
    apps: [{ path: "../registry/sandtable.app.json" }, { url: DEX_URL, sha256: sha(dexText) }],
    validators: [{ id: "wallet" }],
    seed: { parties: [{ alias: "alice", on: "wallet" }] },
    ...fields,
  };
  const spec = join(root, "net", "sandtable.json");
  await writeFile(spec, json(network));
  await mkdir(join(root, "net", ".sandtable", "_downloads"), { recursive: true });
  await writeFile(join(root, "net", downloadedPath("app-spec", sha(dexText))), dexText);
  return { root, spec, dexText };
}

test("a v2 network is read with its app specs, by path and from a download's checked copy", async () => {
  const { root, spec } = await workspace();
  const read = await readSpec(spec);
  assert.ok(read.ok, JSON.stringify(read));
  assert.deepEqual(
    read.spec.units.map((unit) => unit.id),
    ["global", "registry", "dex", "wallet"],
  );
  assert.deepEqual(
    read.apps.map((app) => [app.id, app.title, app.source.kind]),
    [
      ["registry", "registry", "path"],
      ["dex", "DEX", "url"],
    ],
  );
  assert.deepEqual(
    read.files.map((file) => [file.name, file.app, file.writable]),
    [
      ["sandtable.json", null, true],
      ["../registry/sandtable.app.json", "registry", true],
      [DEX_URL, "dex", false],
    ],
  );
  assert.equal(read.files[1]?.path, join(root, "registry", "sandtable.app.json"));

  // The revision covers every file: a change to an app spec is a change of the network.
  await writeFile(join(root, "registry", "sandtable.app.json"), json({ ...registry, title: "Token registry" }));
  const changed = await readSpec(spec);
  assert.ok(changed.ok);
  assert.notEqual(changed.revision, read.revision);
  // Whitespace is not a change.
  await writeFile(join(root, "registry", "sandtable.app.json"), JSON.stringify({ ...registry, title: "Token registry" }));
  const same = await readSpec(spec);
  assert.ok(same.ok);
  assert.equal(same.revision, changed.revision);
});

test("an app spec that is missing, not downloaded, changed since its download, or not JSON is a problem in its own name", async () => {
  const { root, spec, dexText } = await workspace();
  await rm(join(root, "registry", "sandtable.app.json"));
  await rm(join(root, "net", downloadedPath("app-spec", sha(dexText))));
  const missing = await readSpec(spec);
  assert.ok(!missing.ok);
  assert.deepEqual(
    missing.problems.map((problem) => [problem.file, problem.message.replace(root, "<root>")]),
    [
      ["../registry/sandtable.app.json", "<root>/registry/sandtable.app.json does not exist"],
      [DEX_URL, "has not been downloaded yet: sandtable start and sandtable check download it and check its sha256"],
    ],
  );

  await writeFile(join(root, "registry", "sandtable.app.json"), "{ half");
  await writeFile(join(root, "net", downloadedPath("app-spec", sha(dexText))), dexText.replace("DEX", "Tampered"));
  const broken = await readSpec(spec);
  assert.ok(!broken.ok);
  const byFile = Object.fromEntries(broken.problems.map((problem) => [problem.file, problem.message]));
  assert.match(byFile["../registry/sandtable.app.json"] ?? "", /^not JSON/);
  assert.match(byFile[DEX_URL] ?? "", new RegExp(`has sha256 [0-9a-f]{64}, but sandtable.json says ${sha(dexText)}`));
});

test("the rules across files report the file they are in", async () => {
  const { spec } = await workspace({ validators: [{ id: "registry" }] });
  const read = await readSpec(spec);
  assert.ok(!read.ok);
  assert.ok(
    read.problems.some(
      (problem) => problem.file === "../registry/sandtable.app.json" && /validator id "registry" is also declared in sandtable\.json/.test(problem.message),
    ),
    JSON.stringify(read.problems),
  );
});

test("a v1 spec is refused, saying how to write it as v2", async () => {
  const root = await mkdtemp(join(tmpdir(), "st-spec-v1-"));
  dirs.push(root);
  const v1 = {
    apiVersion: "sandtable/v1",
    name: "demo",
    stack: "splice-0.10.3",
    units: [
      { id: "global", kind: "sv" },
      { id: "bank-a", kind: "validator" },
    ],
  };
  await writeFile(join(root, "sandtable.json"), json(v1));
  const read = await readSpec(join(root, "sandtable.json"));
  assert.ok(!read.ok);
  assert.deepEqual(read.problems, [{ file: "sandtable.json", path: "apiVersion", message: V1_REFUSED }]);
  assert.match(V1_REFUSED, /sv unit becomes `synchronizer`, the other units `validators`/);
  assert.deepEqual(read.raw, v1, "the file as written, for its v2 form");
  // That form reads.
  await writeFile(join(root, "sandtable.json"), json(networkFileOf(v1 as NetworkSpecInput)));
  const converted = await readSpec(join(root, "sandtable.json"));
  assert.ok(converted.ok, JSON.stringify(converted));
  const parsed = parseSpec(v1);
  assert.ok(parsed.ok);
  assert.deepEqual(converted.spec, parsed.value, "the same network");
});

test("files given in memory are resolved without reading the disk", async () => {
  const network = {
    apiVersion: "sandtable/v2",
    name: "tokens",
    stack: "splice-0.10.3",
    synchronizer: { id: "global" },
    apps: [{ path: "registry.json" }],
  };
  const files = [
    { name: "sandtable.json", path: "/nowhere/sandtable.json", writable: true, app: null, raw: network },
    { name: "registry.json", path: "/nowhere/registry.json", writable: true, app: null, raw: registry },
  ];
  const read = await checkFiles(files, null);
  assert.ok(read.ok, JSON.stringify(read));
  assert.equal(read.files[1]?.app, "registry");
  assert.equal(files[1]?.app, null, "the files given are left as they were");
  const alone = await checkFiles([files[0] as (typeof files)[number]], null);
  assert.ok(!alone.ok);
  assert.deepEqual(alone.problems[0], { file: "registry.json", path: "", message: "the app spec is not read here" });
});
