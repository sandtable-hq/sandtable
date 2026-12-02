import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { installAt } from "../src/index.ts";
import { staleWebBuild, staleWebBuildMessage } from "../src/web-build.ts";

async function file(path: string, at: Date): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "x");
  await utimes(path, at, at);
}

test("a checkout's web build older than its sources is stale; the package's never is", async () => {
  const root = await mkdtemp(join(tmpdir(), "st-web-build-"));
  try {
    const checkout = installAt(join(root, "packages", "install", "src", "index.ts"));
    const early = new Date("2026-12-01T10:00:00Z");
    const built = new Date("2026-12-01T12:00:00Z");
    const later = new Date("2026-12-01T14:00:00Z");
    assert.equal(await staleWebBuild(checkout), null, "no build yet: the daemon says that itself");

    await file(join(root, "apps", "web", "dist", "index.html"), built);
    await file(join(root, "apps", "web", "src", "main.tsx"), early);
    await file(join(root, "features", "connect", "web", "ConnectScreen.tsx"), early);
    // Tests and docs do not count.
    await file(join(root, "features", "connect", "web", "view.test.ts"), later);
    await file(join(root, "packages", "ui", "README.md"), later);
    assert.equal(await staleWebBuild(checkout), null, "built after every source");

    await file(join(root, "features", "apps", "web", "AppsScreen.tsx"), later);
    const stale = await staleWebBuild(checkout);
    assert.ok(stale !== null);
    assert.equal(stale.changed, join("features", "apps", "web", "AppsScreen.tsx"));
    assert.equal(stale.builtAt.getTime(), built.getTime());
    assert.match(staleWebBuildMessage(stale), /before its sources last changed \(features\/apps\/web\/AppsScreen\.tsx, .*npm run build -w apps\/web$/);

    assert.equal(await staleWebBuild(installAt(join(root, "packages", "install", "src", "index.js"))), null, "the package's build always matches");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
