import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parseSpec } from "@sandtable/model";
import { temporaryDir } from "./testing.ts";
import {
  bumpVersion,
  findProject,
  nestedProjects,
  normalizeSource,
  parseDamlYaml,
  readDarPackage,
  seedDarPath,
  seedDarsOf,
  withNextVersion,
  type SeedDar,
} from "./watch-project.ts";
import { makeDar, PACKAGE_A, REPO } from "./watch-testing.ts";

async function specOfExample(example: string) {
  const parsed = parseSpec(JSON.parse(await readFile(join(REPO, "examples", example, "sandtable.json"), "utf8")));
  assert.ok(parsed.ok);
  return parsed.value;
}

test("daml.yaml's top-level fields, with comments, quotes, and lists around them", () => {
  const yaml = parseDamlYaml(
    [
      "# A comment",
      "sdk-version: 3.4.11",
      "name: 'my-app' # the package",
      'version: "1.2.0"',
      "source: src/",
      "dependencies:",
      "  - daml-prim",
      "  - name: not-this",
      "build-options:",
      "  - --target=2.1",
    ].join("\n"),
  );
  assert.deepEqual(yaml, { name: "my-app", version: "1.2.0", sdkVersion: "3.4.11", source: "src/" });
  assert.deepEqual(parseDamlYaml(""), { name: null, version: null, sdkVersion: null, source: null });
});

test("the examples' daml.yaml files read as dpm reads them", async () => {
  const hello = parseDamlYaml(await readFile(join(REPO, "examples/hello/daml/daml.yaml"), "utf8"));
  assert.deepEqual(hello, { name: "sandtable-hello", version: "0.1.0", sdkVersion: "3.4.11", source: "src" });
  const template = parseDamlYaml(await readFile(join(REPO, "examples/template/daml/daml.yaml"), "utf8"));
  assert.equal(template.name, "my-example");
});

test("a source folder is normalized, and a source file stands for its folder", () => {
  assert.equal(normalizeSource("src"), "src");
  assert.equal(normalizeSource("./src/"), "src");
  assert.equal(normalizeSource("."), ".");
  assert.equal(normalizeSource(null), ".");
  assert.equal(normalizeSource("daml/Main.daml"), "daml");
  assert.equal(normalizeSource("Main.daml"), ".");
});

test("the next version changes only the version line, keeping its quotes, comment, and the file's line endings", () => {
  const text = "sdk-version: 3.4.11\r\nname: app\r\nversion: '0.1.9'   # bump me\r\nsource: src\r\n";
  const edited = withNextVersion(text);
  assert.equal(edited.text, "sdk-version: 3.4.11\r\nname: app\r\nversion: '0.1.10'   # bump me\r\nsource: src\r\n");
  assert.deepEqual([edited.from, edited.to], ["0.1.9", "0.1.10"]);
  // A nested "version:" is not the package's.
  assert.equal(withNextVersion("name: a\n  version: 9\nversion: 1.0.0\n").text, "name: a\n  version: 9\nversion: 1.0.1\n");
  assert.throws(() => withNextVersion("name: app\n"), /no version line/);
  assert.throws(() => withNextVersion("version: ${BUILD}\n"), /version line is not one Sandtable can change|not numbers and dots/);
  assert.throws(() => withNextVersion("version: 1.0.0-rc1\n"), /not numbers and dots/);
});

test("a version bump writes daml.yaml, unless it no longer says what the person saw", async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  const file = join(dir, "daml.yaml");
  await writeFile(file, "name: app\nversion: 0.1.0\n");
  assert.deepEqual(await bumpVersion(file, "0.1.0"), { from: "0.1.0", to: "0.1.1" });
  assert.equal(await readFile(file, "utf8"), "name: app\nversion: 0.1.1\n");
  await assert.rejects(bumpVersion(file, "0.1.0"), /says version 0\.1\.1 now, not 0\.1\.0\. Nothing was changed/);
  assert.equal(await readFile(file, "utf8"), "name: app\nversion: 0.1.1\n");
  assert.deepEqual(await bumpVersion(file), { from: "0.1.1", to: "0.1.2" });
});

test("a DAR's main package comes from its manifest: the examples' DARs as dpm built them", async () => {
  const hello = readDarPackage(new Uint8Array(await readFile(join(REPO, "examples/hello/daml/sandtable-hello-0.1.0.dar"))));
  assert.deepEqual(hello, { name: "sandtable-hello", version: "0.1.0", packageId: "07279af7560762b2492f00b12595decf093b00df9975da134d51a316047647d5" });
  const template = readDarPackage(new Uint8Array(await readFile(join(REPO, "examples/template/daml/my-example-0.1.0.dar"))));
  assert.equal(template.name, "my-example");
  assert.equal(template.version, "0.1.0");
  assert.match(template.packageId ?? "", /^[0-9a-f]{64}$/);
  assert.deepEqual(readDarPackage(makeDar("app-v2", "3", PACKAGE_A)), { name: "app-v2", version: "3", packageId: PACKAGE_A });
  assert.throws(() => readDarPackage(new TextEncoder().encode("not a zip")), /not a DAR/);
});

test("the Daml project of the hello and template examples' seed DARs is their daml/ folder", async () => {
  for (const [example, name] of [
    ["hello", "sandtable-hello"],
    ["template", "my-example"],
  ] as const) {
    const specDir = join(REPO, "examples", example);
    const [seed] = seedDarsOf(await specOfExample(example), specDir);
    assert.ok(seed);
    assert.deepEqual(seed.on, ["bank-a", "bank-b"]);
    const found = await findProject(seed, specDir);
    assert.ok(found.found, found.found ? "" : found.problem);
    assert.equal(found.project.dir, join(specDir, "daml"));
    assert.equal(found.project.name, name);
    assert.equal(found.project.source, "src");
    assert.equal(found.current?.name, name);
  }
  // hello's test package is a project of its own inside it.
  assert.deepEqual(await nestedProjects(join(REPO, "examples/hello/daml")), ["test"]);
  assert.deepEqual(await nestedProjects(join(REPO, "examples/template/daml")), []);
});

async function layout(t: { after(fn: () => Promise<void>): void }, files: Record<string, string | Uint8Array>): Promise<string> {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

function seed(specDir: string, path: string): SeedDar {
  return { dar: path, file: join(specDir, path), on: ["bank-a"] };
}

test("the nearest daml.yaml at or above the DAR that names its package wins; one naming another package is passed over", async (t) => {
  const dir = await layout(t, {
    "daml.yaml": "name: app\nversion: 1.0.0\nsource: daml\n",
    "pkg/daml.yaml": "name: other\nversion: 1.0.0\n",
    "pkg/dist/app-1.0.0.dar": makeDar("app", "1.0.0", PACKAGE_A),
  });
  const found = await findProject(seed(dir, "./pkg/dist/app-1.0.0.dar"), dir);
  assert.ok(found.found);
  assert.equal(found.project.dir, dir);
  assert.equal(found.project.source, "daml");
  assert.equal(found.current?.packageId, PACKAGE_A);
});

test("a DAR not built yet is matched by its file name, as dpm names its output", async (t) => {
  const dir = await layout(t, { "daml/daml.yaml": "name: app\nversion: 1.0.0\nsource: src\n" });
  const found = await findProject(seed(dir, "./daml/app-1.0.0.dar"), dir);
  assert.ok(found.found);
  assert.equal(found.current, null);
});

test("no project is said with the reason: none names the package, the DAR is outside the spec's folder, or nothing says its package", async (t) => {
  const dir = await layout(t, {
    "daml/daml.yaml": "name: other\nversion: 1.0.0\n",
    "daml/app-1.0.0.dar": makeDar("app", "1.0.0", PACKAGE_A),
    "daml/unnamed.dar": "not a zip",
  });
  const none = await findProject(seed(dir, "./daml/app-1.0.0.dar"), dir);
  assert.ok(!none.found);
  assert.equal(none.problem, "No daml.yaml in ./daml or a folder above it, inside the spec's folder, names the package app (./daml/daml.yaml names other)");
  // The DAR's own package is still reported.
  assert.equal(none.current?.name, "app");

  const outside = await findProject({ dar: "../elsewhere/app-1.0.0.dar", file: join(dir, "..", "elsewhere", "app-1.0.0.dar"), on: [] }, dir);
  assert.ok(!outside.found);
  assert.match(outside.problem, /outside the spec's folder/);

  const unnamed = await findProject(seed(dir, "./daml/unnamed.dar"), dir);
  assert.ok(!unnamed.found);
  assert.match(unnamed.problem, /does not say which package it holds: it is not a DAR/);
});

test("seed entries that name the same file are one DAR, with every validator they name", () => {
  const parsed = parseSpec({
    apiVersion: "sandtable/v1",
    name: "demo",
    stack: "splice-0.10.3",
    units: [
      { id: "global", kind: "sv" },
      { id: "bank-a", kind: "validator" },
      { id: "bank-b", kind: "validator" },
    ],
    seed: {
      dars: [
        { path: "./daml/app-1.0.0.dar", on: ["bank-a"] },
        { path: "daml/app-1.0.0.dar", on: ["bank-b"] },
      ],
    },
  });
  assert.ok(parsed.ok);
  const seeds = seedDarsOf(parsed.value, "/project");
  assert.deepEqual(seeds, [{ dar: "./daml/app-1.0.0.dar", file: "/project/daml/app-1.0.0.dar", on: ["bank-a", "bank-b"] }]);
});

test("only seed DARs given by a path are watched: an entry without one, such as a DAR named by URL, is passed over", () => {
  assert.equal(seedDarPath({ path: "./daml/app-1.0.0.dar", on: ["bank-a"] }), "./daml/app-1.0.0.dar");
  assert.equal(seedDarPath({ url: "https://example.com/app-1.0.0.dar", sha256: "0".repeat(64), on: ["bank-a"] }), null);
  assert.equal(seedDarPath({ path: "", on: [] }), null);
  assert.equal(seedDarPath({ path: 7, on: [] }), null);
});
