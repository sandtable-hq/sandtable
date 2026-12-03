// The documentation tools: docs_search and docs_read over docs/site, with no daemon. Pages built
// here, and then every page of the real documentation.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { GENERATED_MARKER } from "@sandtable/doc-pages";
import { parseMarkdown } from "@sandtable/markdown";
import { ArgumentError, buildTools, contents, docsTools, loadDocs, pageText, searchText, type DocsLibrary, type Tool } from "../src/index.ts";

const REPO = resolve(import.meta.dirname, "..", "..", "..");
let dir = "";
let library: DocsLibrary;

const SPEC = [
  "# The spec",
  "",
  "A network is one file. See [Seed](seed.md#parties) and [plans](../concepts/plans.md).",
  "",
  "## Seed",
  "",
  "The seed lists parties with alsoOn and threshold.",
  "",
  "```sh",
  "# not a heading, and [not](seed.md) a link to rewrite",
  "```",
  "",
  "### Order",
  "",
  "Parties first.",
  "",
  "## Apps",
  "",
  "An app spec names its validators.",
].join("\n");

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "st-docs-tools-"));
  await mkdir(join(dir, "concepts"));
  await mkdir(join(dir, "reference"));
  await writeFile(
    join(dir, "nav.json"),
    JSON.stringify({
      sections: [
        { title: "Concepts", pages: ["concepts/spec", "concepts/seed", "concepts/plans"] },
        { title: "Reference", pages: ["reference/fields"] },
      ],
    }),
  );
  await writeFile(join(dir, "concepts", "spec.md"), SPEC);
  await writeFile(join(dir, "concepts", "seed.md"), "# Seed\n\n## Parties\n\nAliases name parties.\n");
  await writeFile(join(dir, "concepts", "plans.md"), "# Plans\n\nEvery change is a plan, and approvals wait for you.\n");
  await writeFile(join(dir, "reference", "fields.md"), `${GENERATED_MARKER}\n\n# Fields\n\n## seed\n\nThe seed field holds parties, users, and DARs.\n`);
  library = await loadDocs(dir);
});

after(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

test("the list of pages, by section", () => {
  assert.equal(
    contents(library),
    [
      "Sandtable's documentation, 4 pages. Read one with docs_read and its page, or search them with docs_search.",
      "",
      "Concepts",
      "- concepts/spec: The spec",
      "- concepts/seed: Seed",
      "- concepts/plans: Plans",
      "",
      "Reference",
      "- reference/fields: Fields",
    ].join("\n"),
  );
});

test("a page: its Markdown, with links to other pages as page and section, and code left as it is", () => {
  const text = pageText(library, "concepts/spec");
  assert.match(text, /^Page concepts\/spec: The spec\. A link to another page is written as its page and section/);
  assert.match(text, /See \[Seed\]\(concepts\/seed#parties\) and \[plans\]\(concepts\/plans\)\./);
  assert.match(text, /# not a heading, and \[not\]\(seed\.md\) a link to rewrite/);
  assert.ok(!pageText(library, "reference/fields").includes(GENERATED_MARKER));
});

test("a section: its heading and what is under it, up to the next heading of its level", () => {
  const seed = pageText(library, "concepts/spec", "seed");
  assert.match(seed, /^Page concepts\/spec: The spec, section seed\.\n\n## Seed\n/);
  assert.match(seed, /### Order\n\nParties first\.\n$/, "a lower heading stays in, and a heading in code does not end it");
  assert.ok(!seed.includes("## Apps"));
  assert.equal(pageText(library, "concepts/spec", "order"), "Page concepts/spec: The spec, section order.\n\n### Order\n\nParties first.\n");
  assert.throws(
    () => pageText(library, "concepts/spec", "nowhere"),
    (error: unknown) => error instanceof ArgumentError && /Its sections: seed, order, apps\./.test(error.message),
  );
  assert.throws(
    () => pageText(library, "concepts/nothing"),
    (error: unknown) => error instanceof ArgumentError && /There is no page concepts\/nothing/.test(error.message),
  );
});

test("search: sections with every word, else those with the most telling ones, and a generated page counts half", () => {
  const both = searchText(library, "alsoOn threshold", 5);
  assert.match(both, /^1 section matches "alsoOn threshold"/);
  assert.match(both, /1\. The spec > Seed \(page: concepts\/spec, section: seed\)\n {3}.*alsoOn/);
  const sentence = searchText(library, "how do I approve a plan", 5);
  assert.match(sentence, /^No section has every word of "how do I approve a plan"\. These have the most of them/);
  assert.match(sentence, /1\. Plans \(page: concepts\/plans\)/);
  // "seed" is a heading in both; the hand-written page comes first.
  const seed = searchText(library, "seed", 5);
  assert.ok(seed.indexOf("page: concepts/spec, section: seed") < seed.indexOf("page: reference/fields, section: seed"));
  assert.match(searchText(library, "kubernetes", 5), /^Nothing in the documentation matches "kubernetes"/);
});

async function call(tools: readonly Tool[], name: string, args: Record<string, unknown>): Promise<string> {
  const tool = tools.find((item) => item.description.name === name);
  assert.ok(tool !== undefined, name);
  const answer = await tool.run(args, undefined as never);
  assert.ok("text" in answer);
  return answer.text;
}

test("the two tools: read access, read-only, no daemon, and the docs read once", async () => {
  let loads = 0;
  const tools = docsTools(async () => {
    loads += 1;
    return library;
  });
  assert.deepEqual(
    tools.map((tool) => [tool.description.name, tool.access, tool.description.annotations?.readOnlyHint]),
    [
      ["docs_search", "read", true],
      ["docs_read", "read", true],
    ],
  );
  assert.match(await call(tools, "docs_read", {}), /^Sandtable's documentation, 4 pages/);
  assert.match(await call(tools, "docs_read", { page: "concepts/seed", section: "parties" }), /## Parties\n\nAliases name parties\./);
  assert.match(await call(tools, "docs_search", { query: "aliases" }), /Seed > Parties/);
  assert.equal(loads, 1);
  await assert.rejects(call(tools, "docs_read", { section: "parties" }), /A section needs its page/);
  await assert.rejects(call(tools, "docs_read", { page: "../secrets" }), /a page is a path such as concepts\/spec/);
  await assert.rejects(call(tools, "docs_search", { query: " " }), ArgumentError);
});

test("a failed read says why, and is tried again on the next call", async () => {
  let fail = true;
  const tools = docsTools(async () => {
    if (fail) throw new Error("nav.json is missing");
    return library;
  });
  await assert.rejects(call(tools, "docs_read", {}), /documentation could not be read: nav\.json is missing/);
  fail = false;
  assert.match(await call(tools, "docs_read", {}), /4 pages/);
});

test("buildTools puts them after the core's, and refuses a second tool with one name", () => {
  const tools = buildTools(
    [],
    docsTools(async () => library),
  );
  assert.deepEqual(
    tools.slice(-2).map((tool) => tool.description.name),
    ["docs_search", "docs_read"],
  );
  assert.throws(() => buildTools([], [...docsTools(async () => library), ...docsTools(async () => library)]), /two tools are named docs_search/);
});

test("every page of the real documentation reads whole and by each of its sections", async () => {
  const real = await loadDocs(join(REPO, "docs", "site"));
  assert.ok(real.site.order.length > 20);
  for (const page of real.site.order) {
    assert.match(pageText(real, page.id), new RegExp(`^Page ${page.id}: `));
    // A section starts at the heading asked for: the page's headings outside code are its headings.
    for (const heading of page.doc.headings.filter((item) => item.level > 1)) {
      const body = pageText(real, page.id, heading.id).split("\n").slice(2).join("\n");
      assert.equal(parseMarkdown(body).headings[0]?.text, heading.text, `${page.id}#${heading.id}`);
    }
  }
  assert.match(searchText(real, "alsoOn", 3), /concepts\/seed/);
});
