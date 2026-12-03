// Fails when a generated reference page in docs/site differs from what its generator writes from the
// code now, so a change to a command, a route, or the spec cannot leave the docs behind.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseMarkdown } from "@sandtable/markdown";
import { GENERATED_MARKER } from "@sandtable/doc-pages";
import { GENERATORS, REPO_ROOT, runGenerators, type Generator } from "./generators.ts";

async function onDisk(path: string): Promise<string | null> {
  try {
    return await readFile(join(REPO_ROOT, path), "utf8");
  } catch {
    return null;
  }
}

describe("generated reference pages", () => {
  it("match the code. If not, run: npm run docs:generate", async () => {
    const stale: string[] = [];
    for (const page of await runGenerators()) {
      const current = await onDisk(page.path);
      if (current !== page.content) stale.push(`${page.path} is ${current === null ? "missing" : "out of date"}`);
    }
    assert.deepEqual(stale, [], `\n${stale.join("\n")}\nRun: npm run docs:generate`);
  });

  it("each start with the marker that says not to edit them, and have a title", async () => {
    for (const page of await runGenerators()) {
      assert.ok(page.content.startsWith(`${GENERATED_MARKER}\n`), page.path);
      assert.notEqual(parseMarkdown(page.content).title, "", page.path);
    }
  });

  it("list every command, route, and spec field the code declares", async () => {
    const pages = new Map((await runGenerators()).map((page) => [page.path, page.content]));
    const cli = pages.get("docs/site/cli/reference.md") ?? "";
    for (const name of ["status", "approve", "deploy dar", "privacy", "offline", "user delete", "topology members"])
      assert.ok(cli.includes(`sandtable ${name}\``), name);
    const routes = pages.get("docs/site/api/routes.md") ?? "";
    for (const route of ["GET /api/network", "GET /api/events", "POST /api/deploy/dars", "GET /api/ledger/privacy/updates/:updateId"])
      assert.ok(routes.includes(route), route);
    const spec = pages.get("docs/site/reference/spec-fields.md") ?? "";
    for (const field of ["`portBase`", "`synchronizer`", "`apps[]`", "`primaryParty`", "`participantAdmin`"]) assert.ok(spec.includes(field), field);
    const app = pages.get("docs/site/reference/app-spec-fields.md") ?? "";
    for (const field of ["`app`", "`synchronizer`", "`validators[]`", "`primaryParty`"]) assert.ok(app.includes(field), field);
  });

  it("refuse two generators that write the same page", async () => {
    const twice: Generator = { name: "twice", generate: async () => [{ path: "docs/site/x.md", content: "# X\n" }] };
    await assert.rejects(runGenerators({ root: REPO_ROOT }, [twice, twice]), /two generators write docs\/site\/x\.md/);
  });

  it("come from generators with distinct names", () => {
    const names = GENERATORS.map((generator) => generator.name);
    assert.equal(new Set(names).size, names.length);
  });
});
