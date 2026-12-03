// Checks the pages in docs/site: every page in nav.json exists, every page file is in nav.json, every
// page has a title, and every link between pages, and every heading a link names, resolves.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { describe, it } from "node:test";
import { brokenLinks, buildSite, neighbors, parseNav, SITE_DIR } from "@sandtable/doc-pages";

const root = resolve(import.meta.dirname, "../../..");
const siteDir = join(root, SITE_DIR);

async function markdownFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await markdownFiles(path)));
    else if (entry.name.endsWith(".md")) found.push(path);
  }
  return found;
}

async function load() {
  const nav = parseNav(JSON.parse(await readFile(join(siteDir, "nav.json"), "utf8")));
  const files: Record<string, string> = {};
  for (const path of await markdownFiles(siteDir)) files[relative(siteDir, path).split("\\").join("/")] = await readFile(path, "utf8");
  return { nav, ...buildSite(nav, files) };
}

describe("docs/site", () => {
  it("lists every page in nav.json, and every page in nav.json exists and has a title", async () => {
    const { problems } = await load();
    assert.deepEqual(problems, [], `\n${problems.join("\n")}`);
  });

  it("has no link that goes nowhere", async () => {
    const { site } = await load();
    const broken = brokenLinks(site);
    assert.deepEqual(broken, [], `\n${broken.join("\n")}`);
  });

  it("gives every page a unique title", async () => {
    const { site } = await load();
    const titles = site.order.map((page) => page.title);
    assert.deepEqual(
      titles.filter((title, index) => titles.indexOf(title) !== index),
      [],
    );
  });

  it("starts with the overview", async () => {
    const { site } = await load();
    assert.equal(site.order[0]?.id, "start/overview");
    assert.equal(neighbors(site, "start/overview").previous, null);
  });
});

describe("the site's checks", () => {
  it("report a missing page, a page not in the navigation, a missing heading, and a link outside the site", () => {
    const { site, problems } = buildSite(
      { sections: [{ title: "A", pages: ["a", "missing"] }] },
      { "a.md": "# A\n\n[b](b.md) [gone](a.md#gone) [plan](../PLAN.md) [here](#a) [web](https://example.com)", "b.md": "# B" },
    );
    assert.deepEqual(problems, ["nav.json lists missing, but docs/site/missing.md does not exist", "docs/site/b.md is not in nav.json: add it to a section"]);
    assert.deepEqual(brokenLinks(site), [
      "docs/site/a.md: the link to b.md names docs/site/b.md, which is not a page of the site",
      "docs/site/a.md: the link to a.md#gone names the heading #gone, which docs/site/a.md does not have",
      "docs/site/a.md: the link to ../PLAN.md goes nowhere: ../PLAN.md is outside docs/site",
    ]);
  });

  it("refuse a navigation file of the wrong shape", () => {
    assert.throws(() => parseNav({ pages: [] }), /sections/);
    assert.throws(() => parseNav({ sections: [{ title: "", pages: ["a"] }] }), /title/);
    assert.throws(() => parseNav({ sections: [{ title: "A", pages: [] }] }), /page ids/);
  });
});
