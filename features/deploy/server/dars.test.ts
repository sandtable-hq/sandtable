import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { NodeError, type PackageRef } from "@sandtable/model";
import { UploadDarRequestSchema } from "../shared/requests.ts";
import { MAX_DAR_BYTES } from "../shared/types.ts";
import { createFileDarStore, createMemoryDarStore, sha256Of } from "./dar-store.ts";
import { findMainPackage, listDars, nameAndVersionOf, unitPackages, uploadDar } from "./dars.ts";
import { DeployError } from "./errors.ts";
import { harness, memoryDeps, specOf, temporaryDir, SYNC } from "./testing.ts";
import { resolveDeps } from "./context.ts";

const APP: PackageRef = { packageId: "app-pkg", name: "app", version: "1.0.0" };
const LIB: PackageRef = { packageId: "lib-pkg", name: "app-lib", version: "1.0.0" };
// Starts with a zip local file header, as every DAR does.
const DAR_TEXT = "PK\u0003\u0004pretend this is a zip";
const DAR_BASE64 = Buffer.from(DAR_TEXT).toString("base64");
const DAR_SHA = sha256Of(new TextEncoder().encode(DAR_TEXT));

function withDar(h: ReturnType<typeof harness>, units: string[], contents: PackageRef[] = [APP, LIB]): void {
  for (const unit of units) h.nodes[unit]!.darContents.set(DAR_TEXT, contents);
}

test("an upload stores the bytes by checksum, uploads to every validator named, and reports packages and vetting", async () => {
  const h = harness();
  withDar(h, ["bank-a", "bank-b"]);
  const store = createMemoryDarStore("/project/.sandtable/demo/dars");
  const deps = memoryDeps("/project", store);
  const result = await uploadDar({ on: "bank-a, bank-b", content: { fileName: "app-1.0.0.dar", base64: DAR_BASE64 } }, h.ctx, deps);

  assert.equal(result.dar.sha256, DAR_SHA);
  assert.equal(new TextDecoder().decode(store.bytes.get(DAR_SHA)), DAR_TEXT);
  assert.equal(result.dar.storedPath, `./.sandtable/demo/dars/${DAR_SHA}.dar`);
  assert.equal(result.dar.specPath, result.dar.storedPath);
  assert.deepEqual(result.dar.mainPackage, { ...APP, basis: "file-name" });
  assert.deepEqual(result.dar.uploadedTo, ["bank-a", "bank-b"]);
  assert.equal(result.vetAllPackages, true);
  assert.deepEqual(
    result.units.map((unit) => unit.outcome),
    ["uploaded", "uploaded"],
  );
  const [first] = result.units;
  assert.ok(first?.outcome === "uploaded");
  assert.deepEqual(first.added, [APP, LIB]);
  assert.deepEqual(first.vetting, [{ synchronizerId: SYNC, vetted: 2, of: 2 }]);
  // Probe, act, probe: list, upload, list, then vetting.
  assert.deepEqual(h.nodes["bank-a"]!.calls.slice(0, 3), ["packages", "uploadDar", "packages"]);
  assert.deepEqual(h.events, [{ topic: "deploy/dars", data: { sha256: DAR_SHA, units: ["bank-a", "bank-b"] } }]);
  assert.deepEqual(result.inSpecOn, []);
  // The spec is not touched.
  assert.equal(h.changes.length, 0);
});

test("uploading the same DAR again keeps what the first upload learned", async () => {
  const h = harness();
  withDar(h, ["bank-a"]);
  const deps = memoryDeps();
  await uploadDar({ on: ["bank-a"], content: { fileName: "app-1.0.0.dar", base64: DAR_BASE64 } }, h.ctx, deps);
  const again = await uploadDar({ on: ["bank-a"], content: { fileName: "renamed.dar", base64: DAR_BASE64 } }, h.ctx, deps);
  const [unit] = again.units;
  assert.ok(unit?.outcome === "uploaded");
  assert.deepEqual(unit.added, []);
  assert.deepEqual(again.dar.mainPackage, { ...APP, basis: "file-name" });
  assert.deepEqual(again.dar.packages.map((ref) => ref.packageId).sort(), ["app-pkg", "lib-pkg"]);
  assert.equal(again.dar.firstUploadedAt, "2026-11-30T12:00:00.000Z");
});

test("a node that rejects the DAR is reported with its reason, and the others still get it", async () => {
  const h = harness();
  withDar(h, ["bank-a", "bank-b"]);
  h.nodes["bank-b"]!.failures.uploadDar = new NodeError("rejected", "upgrade check failed", "KNOWN_DAR_VERSION");
  const result = await uploadDar({ on: ["bank-a", "bank-b"], content: { fileName: "app-1.0.0.dar", base64: DAR_BASE64 } }, h.ctx, memoryDeps());
  assert.deepEqual(result.units[1], {
    unit: "bank-b",
    outcome: "failed",
    reason: "rejected",
    code: "KNOWN_DAR_VERSION",
    message: "upgrade check failed",
    mayHaveUploaded: false,
  });
  assert.equal(result.units[0]?.outcome, "uploaded");
  assert.deepEqual(result.dar.uploadedTo, ["bank-a"]);
});

test("an unreachable node may have taken the DAR, and a failed listing makes what was added unknown", async () => {
  const h = harness();
  withDar(h, ["bank-a", "bank-b"]);
  h.nodes["bank-a"]!.failures.uploadDar = new NodeError("unreachable", "connection refused");
  h.nodes["bank-b"]!.failures.packages = new NodeError("unreachable", "timed out");
  const result = await uploadDar({ on: ["bank-a", "bank-b"], content: { fileName: "x.dar", base64: DAR_BASE64 } }, h.ctx, memoryDeps());
  assert.ok(result.units[0]?.outcome === "failed" && result.units[0].mayHaveUploaded);
  const second = result.units[1];
  assert.ok(second?.outcome === "uploaded");
  assert.equal(second.added, null);
  assert.equal(second.packageCount, null);
  assert.equal(result.dar.mainPackage, null);
});

test("without a matching file name, the one package an upload added is the main package", async () => {
  const h = harness();
  h.nodes["bank-a"]!.packages.push(LIB);
  withDar(h, ["bank-a", "bank-b"]);
  const result = await uploadDar({ on: ["bank-a", "bank-b"], content: { fileName: "build.dar", base64: DAR_BASE64 } }, h.ctx, memoryDeps());
  assert.deepEqual(result.dar.mainPackage, { ...APP, basis: "only-new-package" });
});

test("vetting off is passed to the node and shows as not vetted", async () => {
  const h = harness();
  withDar(h, ["bank-a"]);
  const result = await uploadDar({ on: "bank-a", vetAllPackages: "false", content: { fileName: "app-1.0.0.dar", base64: DAR_BASE64 } }, h.ctx, memoryDeps());
  const [unit] = result.units;
  assert.ok(unit?.outcome === "uploaded");
  assert.deepEqual(unit.vetting, []);
  assert.equal(result.vetAllPackages, false);
});

test("requests that name the wrong units or bad bytes are refused before anything is uploaded", async () => {
  const h = harness();
  const deps = memoryDeps();
  const content = { fileName: "app.dar", base64: DAR_BASE64 };
  await assert.rejects(uploadDar({ on: "nowhere", content }, h.ctx, deps), (error: unknown) => error instanceof DeployError && error.code === "not-found");
  await assert.rejects(uploadDar({ on: "global", content }, h.ctx, deps), /sv unit/);
  await assert.rejects(uploadDar({ on: " , ", content }, h.ctx, deps), /at least one validator/);
  await assert.rejects(uploadDar({ on: "bank-a", content: { fileName: "a.dar", base64: "not base64!" } }, h.ctx, deps), /not base64/);
  const tooBig = "A".repeat(Math.ceil((MAX_DAR_BYTES + 3) / 3) * 4);
  await assert.rejects(uploadDar({ on: "bank-a", content: { fileName: "a.dar", base64: tooBig } }, h.ctx, deps), /largest DAR/);
  assert.deepEqual(h.nodes["bank-a"]!.calls, []);
  assert.equal(UploadDarRequestSchema.safeParse({ on: "bank-a" }).success, false);
  assert.equal(UploadDarRequestSchema.safeParse({ on: "bank-a", path: "a.dar", content }).success, false);
  assert.equal(UploadDarRequestSchema.safeParse({ on: ["bank-a"], path: "a.dar", vetAllPackages: true }).success, true);
});

test("a path from the CLI resolves against the spec's directory, and the spec path is the source when it is inside it", async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  await mkdir(join(dir, ".daml", "dist"), { recursive: true });
  await writeFile(join(dir, ".daml", "dist", "app-1.0.0.dar"), DAR_TEXT);
  const h = harness();
  withDar(h, ["bank-a"]);
  const deps = resolveDeps({
    paths: async () => ({ specDir: dir, stateDir: join(dir, ".sandtable", "demo") }),
    now: () => new Date("2026-11-30T12:00:00.000Z"),
  });
  const result = await uploadDar({ on: "bank-a", path: ".daml/dist/app-1.0.0.dar" }, h.ctx, deps);
  assert.equal(result.dar.specPath, "./.daml/dist/app-1.0.0.dar");
  assert.equal(result.dar.storedPath, `./.sandtable/demo/dars/${DAR_SHA}.dar`);
  assert.equal(await readFile(join(dir, ".sandtable", "demo", "dars", `${DAR_SHA}.dar`), "utf8"), DAR_TEXT);
  const index = JSON.parse(await readFile(join(dir, ".sandtable", "demo", "dars", "index.json"), "utf8")) as { dars: { sha256: string }[] };
  assert.deepEqual(
    index.dars.map((dar) => dar.sha256),
    [DAR_SHA],
  );
  await assert.rejects(uploadDar({ on: "bank-a", path: "missing.dar" }, h.ctx, deps), /cannot be read/);
});

test("a path that is not a DAR is refused before it is read: other extensions, symlinks to other files, and non-zip content", async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  await writeFile(join(dir, "secrets.txt"), "not for the participants");
  await symlink(join(dir, "secrets.txt"), join(dir, "looks-like.dar"));
  await writeFile(join(dir, "plain.dar"), "not a zip");
  const h = harness();
  withDar(h, ["bank-a"]);
  const deps = resolveDeps({ paths: async () => ({ specDir: dir, stateDir: join(dir, ".sandtable", "demo") }) });
  await assert.rejects(uploadDar({ on: "bank-a", path: "secrets.txt" }, h.ctx, deps), /is not a \.dar file/);
  await assert.rejects(uploadDar({ on: "bank-a", path: "looks-like.dar" }, h.ctx, deps), /is not a \.dar file/);
  await assert.rejects(uploadDar({ on: "bank-a", path: "plain.dar" }, h.ctx, deps), /not a DAR: a DAR is a zip archive/);
  assert.equal(h.nodes["bank-a"]!.calls.includes("uploadDar"), false);
});

test("the DAR list joins the store, the spec, the lock, and what each validator lists", async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  await writeFile(join(dir, "app.dar"), DAR_TEXT);
  const otherSha = "b".repeat(64);
  const spec = specOf({
    seed: {
      dars: [
        { path: "./app.dar", on: ["bank-a"] },
        { path: "./gone.dar", on: ["bank-b"] },
      ],
    },
  });
  const h = harness({ spec });
  // The network service's lock: the feature never reads sandtable.lock.json itself.
  h.lock = {
    lockVersion: 1,
    sandtable: "0.1.0",
    stack: { id: "splice-0.10.3", manifest: "c".repeat(64) },
    images: {},
    portBlocks: {},
    dars: { "./gone.dar": { sha256: otherSha, mainPackageId: "gone-pkg" } },
  };
  withDar(h, ["bank-a", "bank-b"]);
  h.nodes["bank-b"]!.packages.push({ packageId: "gone-pkg", name: null, version: null });
  const store = createFileDarStore(join(dir, ".sandtable", "demo", "dars"));
  const deps = resolveDeps({ paths: async () => ({ specDir: dir, stateDir: join(dir, ".sandtable", "demo") }), store: () => store });

  const uploaded = await uploadDar({ on: "bank-a,bank-b", content: { fileName: "app-1.0.0.dar", base64: DAR_BASE64 } }, h.ctx, deps);
  assert.deepEqual(uploaded.inSpecOn, ["bank-a"]);

  h.nodes["bank-b"]!.failures.packages = new NodeError("unauthorized", "token expired");
  const list = await listDars(h.ctx, deps);
  assert.deepEqual(list.validators, ["bank-a", "bank-b"]);
  assert.equal(list.dars.length, 2);
  const [app, gone] = list.dars;
  assert.equal(app?.sha256, DAR_SHA);
  assert.deepEqual(app?.specEntries, [{ path: "./app.dar", on: ["bank-a"] }]);
  assert.deepEqual(app?.units, [
    { unit: "bank-a", inSpec: true, onNode: "yes", reason: null },
    { unit: "bank-b", inSpec: false, onNode: "unknown", reason: "unauthorized: token expired" },
  ]);
  assert.equal(gone?.sha256, otherSha);
  assert.equal(gone?.stored, null);
  assert.deepEqual(gone?.mainPackage, { packageId: "gone-pkg", name: null, version: null, basis: "lock" });
  assert.match(list.notes.join("\n"), /\.\/gone\.dar from the spec could not be read .*lock's checksum is used/);
});

test("a lock the network service cannot read is a note, and checksums come from the files", async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  await writeFile(join(dir, "app.dar"), DAR_TEXT);
  // A lock file next to the spec is not read by the feature.
  await writeFile(join(dir, "sandtable.lock.json"), "{ broken");
  const h = harness({ spec: specOf({ seed: { dars: [{ path: "./app.dar", on: ["bank-a"] }] } }) });
  h.lockError = new Error("sandtable.lock.json is not valid");
  withDar(h, ["bank-a"]);
  const deps = resolveDeps({ paths: async () => ({ specDir: dir, stateDir: join(dir, ".sandtable", "demo") }) });
  const list = await listDars(h.ctx, deps);
  assert.match(list.notes.join("\n"), /The lock could not be read, so checksums come from the files only: sandtable\.lock\.json is not valid/);
  assert.equal(list.dars[0]?.sha256, DAR_SHA);
});

test("a store that cannot be read is a note, not an empty list", async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  await mkdir(join(dir, "dars"), { recursive: true });
  await writeFile(join(dir, "dars", "index.json"), "{ broken");
  const h = harness();
  const deps = resolveDeps({ paths: async () => ({ specDir: dir, stateDir: dir }) });
  const list = await listDars(h.ctx, deps);
  assert.match(list.notes.join("\n"), /DAR store could not be read/);
});

test("packages of a unit come from its node, sorted, for any unit of the spec", async () => {
  const h = harness();
  h.nodes["global"]!.packages.push(APP);
  const result = await unitPackages("global", h.ctx);
  assert.deepEqual(
    result.packages.map((ref) => ref.packageId),
    ["app-pkg", "stdlib"],
  );
  await assert.rejects(unitPackages("nowhere", h.ctx), /not a unit/);
});

test("file names give a name and version the way dpm writes them", () => {
  assert.deepEqual(nameAndVersionOf("app-1.0.0.dar"), { name: "app", version: "1.0.0" });
  assert.deepEqual(nameAndVersionOf("my-app-lib-0.2.dar"), { name: "my-app-lib", version: "0.2" });
  assert.equal(nameAndVersionOf("app.dar"), null);
  assert.deepEqual(findMainPackage("app.dar", [[APP]], [[APP, LIB], [APP]]), { ...APP, basis: "only-new-package" });
  assert.equal(findMainPackage("app.dar", [[APP]], [[APP, LIB]]), null);
  assert.equal(findMainPackage("app.dar", [], [[APP], [LIB]]), null);
  assert.deepEqual(findMainPackage("app.dar", [], [[], [APP]]), { ...APP, basis: "only-new-package" });
});
