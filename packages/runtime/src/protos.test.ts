import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, test } from "node:test";
import { StackManifestSchema, type StackManifest } from "@sandtable/model";
import { failed, fakeRunner, ok, type RecordedCall } from "./fake-runner.ts";
import { checkProtoFiles, ensureProtoFiles, PROTO_CONTAINER_LABEL } from "./protos.ts";

const repo = (path: string): string => join(import.meta.dirname, "..", "..", "..", path);

const IMAGE = "registry.example/canton:pinned";
const IMAGE_ID = `sha256:${"ab".repeat(32)}`;
const IN_IMAGE: Record<string, string> = {
  "community/com/example/v30/a.proto": 'syntax = "proto3";\npackage a;\n',
  "admin-api/com/example/v30/b.proto": 'syntax = "proto3";\npackage b;\nimport "com/example/v30/a.proto";\n',
  "admin-api/buf.yaml": "version: v1\n",
};

function sha256(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

const manifest: StackManifest = {
  id: "test-stack",
  splice: "x",
  canton: "x",
  damlSdk: "x",
  minCompose: "2.26.0",
  upstream: { repository: "example/upstream", tag: "t1", path: "cluster/compose" },
  upstreamFiles: {},
  protos: {
    image: IMAGE,
    path: "/app/protobuf",
    files: {
      "community/com/example/v30/a.proto": { sha256: sha256(IN_IMAGE["community/com/example/v30/a.proto"]!) },
      "admin-api/com/example/v30/b.proto": { sha256: sha256(IN_IMAGE["admin-api/com/example/v30/b.proto"]!) },
    },
  },
};

const roots: string[] = [];
async function emptyDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "st-protos-"));
  roots.push(root);
  return root;
}
after(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function writeTree(dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}

// Fake docker: the image is present, and `docker cp` copies `files` into the destination as the
// real one copies the folder's content.
function docker(
  files: Record<string, string> = IN_IMAGE,
  overrides: { inspect?: ReturnType<typeof ok>; cp?: ReturnType<typeof ok>; rm?: ReturnType<typeof ok> } = {},
) {
  return fakeRunner([
    { startsWith: ["image", "inspect"], answer: overrides.inspect ?? ok(`${IMAGE_ID}\n`) },
    { startsWith: ["create"], answer: ok("4f1c0ffee\n") },
    {
      startsWith: ["cp"],
      answer: async (call: RecordedCall) => {
        if (overrides.cp !== undefined) return overrides.cp;
        await writeTree(call.argv[3]!, files);
        return ok();
      },
    },
    { startsWith: ["rm"], answer: overrides.rm ?? ok("st-protos\n") },
  ]);
}

async function mode(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

test("an empty cache is filled from the local image: inspect, create a stopped container, copy, remove it", async () => {
  const root = await emptyDir();
  const fake = docker();
  const result = await ensureProtoFiles(manifest, root, { run: fake.run, baseEnv: { PATH: "/usr/bin" } });
  assert.equal(result.dir, join(root, "test-stack"));
  assert.deepEqual(result.extracted, ["admin-api/com/example/v30/b.proto", "community/com/example/v30/a.proto"]);
  assert.deepEqual(result.verified, []);
  assert.equal(result.leftoverContainer, null);

  const argv = fake.calls.map((call) => call.argv);
  assert.deepEqual(argv[0], ["docker", "image", "inspect", "--format", "{{.Id}}", IMAGE]);
  const name = argv[1]?.[argv[1].indexOf("--name") + 1];
  assert.match(name ?? "", /^st-protos-[0-9a-f-]{12}$/);
  assert.deepEqual(argv[1], ["docker", "create", "--pull", "never", "--network", "none", "--label", PROTO_CONTAINER_LABEL, "--name", name, IMAGE_ID]);
  assert.equal(argv[2]?.[2], `${name}:/app/protobuf/.`);
  assert.ok(argv[2]?.[3]?.startsWith(join(root, ".test-stack.protos.")), "copied into a staging folder next to the cache");
  assert.deepEqual(argv[3], ["docker", "rm", name]);
  assert.equal(argv.length, 4);
  assert.ok(
    fake.calls.every((call) => call.options.env.PATH === "/usr/bin" && Object.keys(call.options.env).length === 1),
    "docker runs with the minimal environment",
  );

  const a = join(root, "test-stack", "community/com/example/v30/a.proto");
  assert.equal(await readFile(a, "utf8"), IN_IMAGE["community/com/example/v30/a.proto"]);
  assert.equal(await mode(a), 0o444);
  assert.deepEqual((await readdir(root)).sort(), ["test-stack"], "the staging folder is gone");
  assert.equal((await readdir(join(root, "test-stack", "admin-api"))).includes("buf.yaml"), false, "only pinned files are kept");
});

test("a cache that matches costs no docker call; a writable file is made read-only", async () => {
  const root = await emptyDir();
  await ensureProtoFiles(manifest, root, { run: docker().run });
  const b = join(root, "test-stack", "admin-api/com/example/v30/b.proto");
  await chmod(b, 0o644);
  const fake = docker();
  const result = await ensureProtoFiles(manifest, root, { run: fake.run });
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(result.extracted, []);
  assert.equal(result.verified.length, 2);
  assert.equal(await mode(b), 0o444);
});

test("a changed or missing cached file is copied again; the others are kept", async () => {
  const root = await emptyDir();
  await ensureProtoFiles(manifest, root, { run: docker().run });
  const a = join(root, "test-stack", "community/com/example/v30/a.proto");
  await chmod(a, 0o644);
  await writeFile(a, "edited");
  const result = await ensureProtoFiles(manifest, root, { run: docker().run });
  assert.deepEqual(result.extracted, ["community/com/example/v30/a.proto"]);
  assert.deepEqual(result.verified, ["admin-api/com/example/v30/b.proto"]);
  assert.equal(await readFile(a, "utf8"), IN_IMAGE["community/com/example/v30/a.proto"]);
});

test("an image that is not on this machine is never pulled: nothing is created or written", async () => {
  const root = await emptyDir();
  const fake = docker(IN_IMAGE, { inspect: failed(1, `Error: No such image: ${IMAGE}\n`) });
  await assert.rejects(ensureProtoFiles(manifest, root, { run: fake.run }), /is not on this machine.*does not pull it/);
  assert.deepEqual(
    fake.calls.map((call) => call.argv[1]),
    ["image"],
  );
  assert.deepEqual(await readdir(root), []);
});

test("a failed copy still removes the temporary container, and writes nothing", async () => {
  const root = await emptyDir();
  const fake = docker(IN_IMAGE, { cp: failed(1, "Error: could not find the file /app/protobuf in container\n") });
  await assert.rejects(ensureProtoFiles(manifest, root, { run: fake.run }), /could not find the file/);
  assert.deepEqual(
    fake.calls.map((call) => call.argv[1]),
    ["image", "create", "cp", "rm"],
  );
  assert.deepEqual(await readdir(root), []);
});

test("an image whose file does not match the manifest writes nothing and names the file", async () => {
  const root = await emptyDir();
  const fake = docker({ ...IN_IMAGE, "community/com/example/v30/a.proto": "changed upstream" });
  await assert.rejects(
    ensureProtoFiles(manifest, root, { run: fake.run }),
    /\/app\/protobuf\/community\/com\/example\/v30\/a\.proto in .* has sha256 .* but the stack manifest pins/,
  );
  assert.equal(fake.calls.at(-1)?.argv[1], "rm");
  assert.deepEqual(await readdir(root), []);
});

test("an image without a pinned file writes nothing", async () => {
  const root = await emptyDir();
  const { ["admin-api/com/example/v30/b.proto"]: _, ...without } = IN_IMAGE;
  await assert.rejects(ensureProtoFiles(manifest, root, { run: docker(without).run }), /has no file \/app\/protobuf\/admin-api\/com\/example\/v30\/b\.proto/);
  assert.deepEqual(await readdir(root), []);
});

test("a container that cannot be removed after a good copy is reported, and the cache is still filled", async () => {
  const root = await emptyDir();
  const result = await ensureProtoFiles(manifest, root, { run: docker(IN_IMAGE, { rm: failed(1, "Error response from daemon: busy\n") }).run });
  assert.match(result.leftoverContainer ?? "", /^st-protos-/);
  assert.equal(result.extracted.length, 2);
});

test("cancelling before the copy starts creates nothing", async () => {
  const root = await emptyDir();
  const fake = docker();
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await assert.rejects(ensureProtoFiles(manifest, root, { run: fake.run, signal: controller.signal }), /cancelled/);
  assert.equal(fake.calls.length, 0);
});

test("a manifest without protos is refused", async () => {
  const { protos: _, ...bare } = manifest;
  await assert.rejects(ensureProtoFiles(bare, await emptyDir(), { run: docker().run }), /pins no Admin API protos/);
});

test("checkProtoFiles reports each pinned file without changing anything", async () => {
  const dir = await emptyDir();
  await writeTree(dir, { "community/com/example/v30/a.proto": "something else" });
  assert.deepEqual(await checkProtoFiles(manifest, dir), [
    { file: "admin-api/com/example/v30/b.proto", status: "missing" },
    { file: "community/com/example/v30/a.proto", status: "mismatch" },
  ]);
});

// The proto files under fixtures/<stack>/protos are unmodified copies of files the stack pins: tests
// load them in place of the cache, so they must be byte for byte what the image holds.
test("the committed proto fixtures are unmodified copies of pinned files", async () => {
  const fixtures = repo("fixtures");
  let checked = 0;
  for (const stack of await readdir(fixtures)) {
    const dir = join(fixtures, stack, "protos");
    let files: string[];
    try {
      files = (await readdir(dir, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.endsWith(".proto"))
        .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split("\\").join("/"));
    } catch {
      continue;
    }
    const stackManifest = StackManifestSchema.parse(JSON.parse(await readFile(repo(`stacks/${stack}.json`), "utf8")));
    const pinnedFiles: Record<string, { sha256: string }> = stackManifest.protos?.files ?? {};
    assert.ok(stackManifest.protos, `stacks/${stack}.json pins no protos, but fixtures/${stack}/protos exists`);
    for (const file of files) {
      const entry = pinnedFiles[file];
      assert.ok(entry, `fixtures/${stack}/protos/${file} is not pinned by stacks/${stack}.json`);
      assert.equal(sha256(await readFile(join(dir, file))), entry.sha256, `fixtures/${stack}/protos/${file} differs from the pinned file`);
      checked++;
    }
  }
  assert.ok(checked > 0, "no proto fixtures found");
});

// Set SANDTABLE_PROTO_CACHE to a folder of protos, such as .sandtable/cache/protos/<stack>, to check a real
// copy. SANDTABLE_PROTO_STACK names the stack when the folder's name is not its id.
test("a real proto folder matches its stack", { skip: process.env.SANDTABLE_PROTO_CACHE === undefined }, async () => {
  const dir = process.env.SANDTABLE_PROTO_CACHE!;
  const stack = process.env.SANDTABLE_PROTO_STACK ?? dir.split(/[\\/]/).filter(Boolean).at(-1)!;
  const stackManifest = StackManifestSchema.parse(JSON.parse(await readFile(repo(`stacks/${stack}.json`), "utf8")));
  const checks = await checkProtoFiles(stackManifest, dir);
  assert.deepEqual(
    checks.filter((check) => check.status === "missing" || check.status === "mismatch"),
    [],
  );
});
