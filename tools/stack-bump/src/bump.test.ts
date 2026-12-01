import assert from "node:assert/strict";
import { test } from "node:test";
import { StackManifestSchema } from "@sandtable/model";
import { bumpStack, type BumpInput, type FileChange } from "./bump.ts";
import { fakeUpstream, manifestFor, sha256, type FakeFailure, type FakeTree, type FakeUpstreamOptions } from "./fake-upstream.ts";
import { BumpError } from "./upstream.ts";

// Made-up versions: upstream version strings belong in stacks/ only.
const REPO = "example/upstream";
const FOLDER = "cluster/compose";
const OLD = "9.9.1";
const NEW = "9.9.2";
const RAW_OLD = `https://raw.githubusercontent.com/${REPO}/${OLD}/${FOLDER}`;
const RAW_NEW = `https://raw.githubusercontent.com/${REPO}/${NEW}/${FOLDER}`;
const TREE_NEW = `https://api.github.com/repos/${REPO}/git/trees/${NEW}?recursive=1`;

const COMPOSE = [
  "services:",
  "  canton:",
  "    image: canton",
  "    ports:",
  "      - 5001:5001",
  "      - 5002:5002",
  "  splice:",
  "    image: splice",
  "",
].join("\n");
const START = '#!/bin/sh\nexport PARTY_HINT="${PARTY_HINT:-a-b-1}"\nexec docker compose up\n';
const LOGO = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x00, 0x01);

const OLD_TREE: FakeTree = {
  "localnet/compose.yaml": { content: COMPOSE },
  "localnet/env/common.env": { content: "DB_USER=cnadmin\nDB_PORT=5432\n" },
  "localnet/conf/nginx/extra.conf": { content: "server {}\n" },
  "localnet/docker/logo.png": { content: LOGO },
  "validator/start.sh": { content: START, executable: true },
  "validator/old-name.conf": { content: "moved = true\n" },
  "validator/unpinned.txt": { content: "not pinned\n" },
  "sv/notes.txt": { content: "notes\n" },
};
const PINNED = Object.keys(OLD_TREE).filter((path) => path !== "validator/unpinned.txt");
const PREVIOUS = manifestFor({ id: `splice-${OLD}`, version: OLD, repository: REPO, folder: FOLDER, tree: OLD_TREE, paths: PINNED });
const LAYOUT_FILES = ["localnet/compose.yaml", "localnet/env/common.env"];

function upstream(newTree: FakeTree, extra: Partial<FakeUpstreamOptions> = {}): ReturnType<typeof fakeUpstream> {
  return fakeUpstream({ repository: REPO, folder: FOLDER, tags: { [OLD]: OLD_TREE, [NEW]: newTree }, ...extra });
}

function input(fake: ReturnType<typeof fakeUpstream>, overrides: Partial<BumpInput> = {}): BumpInput {
  return {
    previous: PREVIOUS,
    id: `splice-${NEW}`,
    tag: NEW,
    splice: NEW,
    canton: "9.8.2",
    damlSdk: "9.7.2",
    minCompose: "9.0.0",
    layoutFiles: LAYOUT_FILES,
    fetch: fake.fetch,
    ...overrides,
  };
}

function byPath(files: FileChange[]): Map<string, FileChange> {
  return new Map(files.map((file) => [file.path, file]));
}

test("a bump with no upstream change pins the same files under the new tag", async () => {
  const fake = upstream(OLD_TREE);
  const result = await bumpStack(input(fake));
  assert.deepEqual(
    result.files.map((file) => [file.path, file.status]),
    PINNED.sort().map((path) => [path, "unchanged"]),
  );
  assert.deepEqual(result.manifest.upstreamFiles, PREVIOUS.upstreamFiles);
  assert.deepEqual(Object.keys(result.manifest.upstreamFiles), Object.keys(PREVIOUS.upstreamFiles));
  assert.deepEqual(result.manifest.upstream, { repository: REPO, tag: NEW, path: FOLDER });
  assert.equal(result.manifest.id, `splice-${NEW}`);
  assert.deepEqual(result.notPinned, ["validator/unpinned.txt"]);
  assert.equal(result.files.find((file) => file.path === "validator/start.sh")?.next?.executable, true);
  // The previous files are fetched only when their content changed.
  assert.equal(fake.requests.filter((request) => request.url.startsWith(RAW_OLD)).length, 0);
  assert.equal(fake.requests.filter((request) => request.url.startsWith(RAW_NEW)).length, PINNED.length);
});

test("changed text files get a unified diff and are flagged when Sandtable depends on them", async () => {
  const newTree: FakeTree = {
    ...OLD_TREE,
    "localnet/compose.yaml": { content: COMPOSE.replace("      - 5002:5002\n", "      - 5002:5002\n      - 5003:5003\n") },
    "localnet/env/common.env": { content: "DB_USER=cnadmin\nDB_PORT=5433\n" },
    "localnet/conf/nginx/extra.conf": { content: "server { listen 80; }\n" },
    "localnet/docker/logo.png": { content: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x00, 0x02, 0x03) },
    "validator/start.sh": { content: START },
  };
  const fake = upstream(newTree);
  const result = await bumpStack(input(fake));
  const files = byPath(result.files);

  const compose = files.get("localnet/compose.yaml");
  assert.equal(compose?.status, "changed");
  assert.equal(
    compose?.diff,
    [
      "--- a/localnet/compose.yaml",
      "+++ b/localnet/compose.yaml",
      "@@ -4,5 +4,6 @@",
      "     ports:",
      "       - 5001:5001",
      "       - 5002:5002",
      "+      - 5003:5003",
      "   splice:",
      "     image: splice",
      "",
    ].join("\n"),
  );
  assert.equal(compose?.coupling.length, 2, "read by the shared layout, and a Compose file");
  assert.match(compose?.coupling[0] ?? "", /shared layout reads or mounts/);

  const env = files.get("localnet/env/common.env");
  assert.equal(env?.status, "changed");
  assert.match(env?.diff ?? "", /^-DB_PORT=5432\n\+DB_PORT=5433$/m);
  assert.ok((env?.coupling.length ?? 0) >= 2);

  const extra = files.get("localnet/conf/nginx/extra.conf");
  assert.equal(extra?.status, "changed");
  assert.deepEqual(extra?.coupling, []);

  const logo = files.get("localnet/docker/logo.png");
  assert.equal(logo?.status, "changed");
  assert.equal(logo?.binary, true);
  assert.equal(logo?.diff, null);

  const start = files.get("validator/start.sh");
  assert.equal(start?.status, "changed");
  assert.equal(start?.diff, null);
  assert.deepEqual(start?.notes, ["No longer executable."]);
  assert.deepEqual(result.manifest.upstreamFiles["validator/start.sh"], { sha256: sha256(START) });

  assert.equal(files.get("sv/notes.txt")?.status, "unchanged");
  // The previous content is fetched for the four files whose content changed, and checked.
  assert.deepEqual(
    fake.requests
      .filter((request) => request.url.startsWith(RAW_OLD))
      .map((request) => request.url.slice(RAW_OLD.length + 1))
      .sort(),
    ["localnet/compose.yaml", "localnet/conf/nginx/extra.conf", "localnet/docker/logo.png", "localnet/env/common.env"],
  );
  assert.equal(result.manifest.upstreamFiles["localnet/compose.yaml"]?.sha256, sha256(newTree["localnet/compose.yaml"]?.content ?? ""));
});

test("removed, moved, and added files are reported, and only tracked folders gain files", async () => {
  const newTree: FakeTree = { ...OLD_TREE };
  delete newTree["sv/notes.txt"];
  delete newTree["localnet/env/common.env"];
  delete newTree["validator/old-name.conf"];
  newTree["validator/conf/old-name.conf"] = { content: "moved = true\n" };
  newTree["validator/compose-new.yaml"] = { content: "services: {}\n" };
  newTree["validator/new-tool.sh"] = { content: "#!/bin/sh\n", executable: true };
  newTree["localnet/env/common2.env"] = { content: "DB_USER=cnadmin\n" };
  newTree["elsewhere/new.txt"] = { content: "outside the tracked folders\n" };
  newTree["validator/link"] = { content: "start.sh", symlink: true };
  const result = await bumpStack(input(upstream(newTree)));
  const files = byPath(result.files);

  assert.equal(files.get("sv/notes.txt")?.status, "removed");
  assert.equal(files.get("sv/notes.txt")?.next, null);
  const env = files.get("localnet/env/common.env");
  assert.equal(env?.status, "removed");
  assert.match(env?.coupling[0] ?? "", /shared layout/);

  const moved = files.get("validator/conf/old-name.conf");
  assert.equal(moved?.status, "moved");
  assert.equal(moved?.movedFrom, "validator/old-name.conf");
  assert.equal(files.has("validator/old-name.conf"), false, "a moved file appears once, under its new path");

  const compose = files.get("validator/compose-new.yaml");
  assert.equal(compose?.status, "added");
  assert.equal(compose?.diff, "--- /dev/null\n+++ b/validator/compose-new.yaml\n@@ -0,0 +1 @@\n+services: {}\n");
  assert.match(compose?.coupling[0] ?? "", /Compose file/);
  assert.equal(files.get("validator/new-tool.sh")?.next?.executable, true);
  assert.match(files.get("validator/link")?.notes[0] ?? "", /symbolic link/);
  assert.equal(files.get("localnet/env/common2.env")?.status, "added");
  assert.equal(files.has("elsewhere/new.txt"), false);
  assert.deepEqual(result.notPinned, ["validator/unpinned.txt"]);

  assert.deepEqual(Object.keys(result.manifest.upstreamFiles), [
    "localnet/compose.yaml",
    "localnet/conf/nginx/extra.conf",
    "localnet/docker/logo.png",
    "localnet/env/common2.env",
    "validator/compose-new.yaml",
    "validator/conf/old-name.conf",
    "validator/link",
    "validator/new-tool.sh",
    "validator/start.sh",
  ]);
  assert.deepEqual(result.manifest.upstreamFiles["validator/new-tool.sh"], { sha256: sha256("#!/bin/sh\n"), executable: true });
});

test("a removed file with an added namesake is pointed out as perhaps moved and edited", async () => {
  const newTree: FakeTree = { ...OLD_TREE };
  delete newTree["validator/old-name.conf"];
  newTree["validator/conf/old-name.conf"] = { content: "moved = true\nedited = true\n" };
  const result = await bumpStack(input(upstream(newTree)));
  const files = byPath(result.files);
  assert.equal(files.get("validator/old-name.conf")?.status, "removed");
  assert.deepEqual(files.get("validator/old-name.conf")?.notes, ["Added with the same name, perhaps moved and edited: validator/conf/old-name.conf."]);
  assert.equal(files.get("validator/conf/old-name.conf")?.status, "added");
});

test("the new manifest passes the stack manifest schema", async () => {
  const result = await bumpStack(input(upstream(OLD_TREE)));
  assert.deepEqual(StackManifestSchema.parse(JSON.parse(JSON.stringify(result.manifest))), result.manifest);
  assert.deepEqual(Object.keys(result.manifest), ["id", "splice", "canton", "damlSdk", "minCompose", "upstream", "upstreamFiles"]);
  await assert.rejects(bumpStack(input(upstream(OLD_TREE), { canton: "" })), (error) => error instanceof BumpError && /not valid/.test(error.message));
});

test("a failed request stops the bump with the URL in the message", async () => {
  const cases: { failures: Record<string, FakeFailure>; message: RegExp }[] = [
    { failures: { [`${RAW_NEW}/validator/start.sh`]: { status: 500 } }, message: /validator\/start\.sh failed with HTTP 500/ },
    { failures: { [`${RAW_NEW}/sv/notes.txt`]: { error: "socket hang up" } }, message: /sv\/notes\.txt failed: socket hang up/ },
    { failures: { [TREE_NEW]: { status: 404 } }, message: /HTTP 404\. Check that the repository and the tag exist/ },
    { failures: { [TREE_NEW]: { status: 403 } }, message: /set GITHUB_TOKEN/ },
  ];
  for (const { failures, message } of cases) {
    await assert.rejects(bumpStack(input(upstream(OLD_TREE, { failures }))), (error) => error instanceof BumpError && message.test(error.message));
  }
});

test("previous content that does not match the previous pin stops the bump", async () => {
  const newTree: FakeTree = { ...OLD_TREE, "sv/notes.txt": { content: "new notes\n" } };
  const fake = upstream(newTree, { served: { [`${RAW_OLD}/sv/notes.txt`]: "rewritten under the old tag\n" } });
  await assert.rejects(bumpStack(input(fake)), /pins .*Upstream changed under the tag 9\.9\.1/);
});

test("a tree listing that is truncated, not JSON, or empty under the folder stops the bump", async () => {
  await assert.rejects(bumpStack(input(upstream(OLD_TREE, { served: { [TREE_NEW]: '{"tree": [], "truncated": true}' } }))), /truncated/);
  await assert.rejects(bumpStack(input(upstream(OLD_TREE, { served: { [TREE_NEW]: "<html>" } }))), /did not return JSON/);
  await assert.rejects(bumpStack(input(upstream({}))), /has no files under cluster\/compose\. If upstream moved the folder/);
  await assert.rejects(bumpStack(input(upstream({ "docs/readme.txt": { content: "x" } }))), /none of the files/);
});

test("a previous manifest that pins a file its own tag lacks is refused", async () => {
  const previous = { ...PREVIOUS, upstreamFiles: { ...PREVIOUS.upstreamFiles, "sv/ghost.txt": { sha256: sha256("ghost") } } };
  await assert.rejects(
    bumpStack(input(upstream(OLD_TREE), { previous })),
    /pins files that its own tag 9\.9\.1 does not have under cluster\/compose: "sv\/ghost\.txt"/,
  );
});

test("a moved upstream folder is read from --upstream-path", async () => {
  const fake = fakeUpstream({ repository: REPO, folder: FOLDER, tags: { [OLD]: OLD_TREE } });
  const moved = fakeUpstream({ repository: REPO, folder: "deploy/compose", tags: { [NEW]: OLD_TREE } });
  const fetch: BumpInput["fetch"] = (url, init) => (url.includes(`/${OLD}`) ? fake.fetch(url, init) : moved.fetch(url, init));
  const result = await bumpStack(input(fake, { fetch, upstreamPath: "deploy/compose" }));
  assert.equal(result.manifest.upstream.path, "deploy/compose");
  assert.ok(result.files.every((file) => file.status === "unchanged"));
});

test("the GitHub token goes to the API only", async () => {
  const fake = upstream(OLD_TREE);
  await bumpStack(input(fake, { token: "test-token" }));
  for (const request of fake.requests) {
    const api = request.url.startsWith("https://api.github.com/");
    assert.equal(request.headers["Authorization"], api ? "Bearer test-token" : undefined, request.url);
  }
});
