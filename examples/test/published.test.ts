// The hello example published as one spec URL (phase A4): its DAR, its UI as a zip archive, and its
// guide each named by URL with their sha256, served from 127.0.0.1. Opened from that URL, it checks,
// and reads, exactly as the folder does: the same DAR, UI files, guide, and guide links. Without
// Docker or the internet.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { makeZip } from "@sandtable/dar/testing";
import { fetchExample } from "@sandtable/home";
import { parseSpec } from "@sandtable/model";
import { checkExample } from "../../apps/cli/src/open.ts";
import { HashCache } from "../../features/apps/server/files.ts";
import { readExample } from "../../features/apps/server/review.ts";
import { exampleChecks } from "../../features/apps/shared/index.ts";

const HELLO = join(import.meta.dirname, "..", "hello");
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

// hello/ui as an author zips it: the files inside the folder, index.html at the root.
async function uiArchive(): Promise<Uint8Array> {
  const names = (await readdir(join(HELLO, "ui"))).sort();
  return makeZip(
    await Promise.all(names.map(async (name) => ({ name, data: new Uint8Array(await readFile(join(HELLO, "ui", name))), method: 8, unixMode: 0o100644 }))),
  );
}

test("hello published as one spec URL with checksummed files opens, checks, and reads as the folder does", async () => {
  const dar = new Uint8Array(await readFile(join(HELLO, "daml", "sandtable-hello-0.1.0.dar")));
  const guide = new Uint8Array(await readFile(join(HELLO, "GUIDE.md")));
  const ui = await uiArchive();
  const folderSpec = JSON.parse(await readFile(join(HELLO, "sandtable.json"), "utf8")) as Record<string, unknown> & {
    seed: Record<string, unknown> & { dars: { on: string[] }[] };
    apps: Record<string, unknown>[];
  };
  let base = "";
  const published = (): string =>
    JSON.stringify({
      ...folderSpec,
      seed: { ...folderSpec.seed, dars: [{ url: `${base}/files/sandtable-hello-0.1.0.dar`, sha256: sha(dar), on: folderSpec.seed.dars[0]?.on }] },
      apps: [{ ...folderSpec.apps[0], ui: { archive: { url: `${base}/files/ui.zip`, sha256: sha(ui) } } }],
      guide: { url: `${base}/files/GUIDE.md`, sha256: sha(guide) },
    });
  const files: Record<string, () => Uint8Array | string> = {
    "/hello/sandtable.json": published,
    "/files/sandtable-hello-0.1.0.dar": () => dar,
    "/files/ui.zip": () => ui,
    "/files/GUIDE.md": () => guide,
  };
  const server = createServer((request, response) => {
    const found = files[request.url ?? ""];
    if (found === undefined) response.writeHead(404).end();
    else response.end(found());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = await mkdtemp(join(tmpdir(), "st-published-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));

  // The spec is valid as published.
  const parsed = parseSpec(JSON.parse(published()));
  assert.ok(parsed.ok, JSON.stringify(parsed.ok ? null : parsed.problems));

  const fetched = await fetchExample(`${base}/hello/sandtable.json`, { cwd: home, home, fetch: (url, init) => fetch(url, init) });
  assert.equal(fetched.folder, join(home, "examples", "hello"));
  const checked = await checkExample(fetched.folder, fetched.spec, exampleChecks, { home });
  assert.deepEqual(checked.problems, []);
  assert.deepEqual(checked.warnings, [], "the guide's links lead where they do in the folder");
  assert.ok(checked.spec !== null);

  // What it brings is what the folder brings: the same DAR, UI files, and guide.
  const cache = new HashCache();
  const fromUrl = await readExample(checked.spec, fetched.folder, cache);
  const folder = parseSpec(folderSpec);
  assert.ok(folder.ok);
  const fromFolder = await readExample(folder.value, HELLO, cache);
  assert.deepEqual(fromUrl.review.problems, []);
  assert.equal(fromUrl.review.dars[0]?.sha256, fromFolder.review.dars[0]?.sha256);
  assert.deepEqual(fromUrl.review.dars[0]?.mainPackage, fromFolder.review.dars[0]?.mainPackage);
  assert.deepEqual(fromUrl.ui["hello"], fromFolder.ui["hello"]);
  assert.equal(fromUrl.review.guide?.sha256, fromFolder.review.guide?.sha256);
  assert.equal(fromUrl.review.apps[0]?.archive?.url, `${base}/files/ui.zip`);
});
