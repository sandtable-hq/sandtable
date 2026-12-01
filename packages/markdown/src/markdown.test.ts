import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { blockText, inlineText, isSafeHref, linksOf, parseInlines, parseMarkdown, slugify, splitSections, type Block } from "./markdown.ts";

function blocks(source: string): Block[] {
  return parseMarkdown(source).blocks;
}

describe("headings", () => {
  it("gives each heading a GitHub-style anchor, and the first level-1 heading is the title", () => {
    const doc = parseMarkdown("# Plans and approvals\n\n## What a plan is\n\n### `sandtable approve`\n");
    assert.equal(doc.title, "Plans and approvals");
    assert.deepEqual(
      doc.headings.map((heading) => [heading.level, heading.id, heading.text]),
      [
        [1, "plans-and-approvals", "Plans and approvals"],
        [2, "what-a-plan-is", "What a plan is"],
        [3, "sandtable-approve", "sandtable approve"],
      ],
    );
  });

  it("numbers repeated headings", () => {
    const doc = parseMarkdown("## Example\n\n## Example\n\n## Example");
    assert.deepEqual(
      doc.headings.map((heading) => heading.id),
      ["example", "example-1", "example-2"],
    );
  });

  it("drops punctuation from anchors and keeps hyphens and underscores", () => {
    assert.equal(slugify("What `sandtable help` prints"), "what-sandtable-help-prints");
    assert.equal(slugify("seed.users[].rights[]"), "seedusersrights");
    assert.equal(slugify("Run intent: running, stopped, offline"), "run-intent-running-stopped-offline");
    assert.equal(slugify("snake_case and kebab-case"), "snake_case-and-kebab-case");
  });

  it("needs a space after the hashes", () => {
    assert.equal(blocks("#hashtag")[0]?.type, "paragraph");
  });
});

describe("inlines", () => {
  it("reads bold, italic, code, and links", () => {
    assert.deepEqual(parseInlines("a **b** *c* _d_ `e` [f](g.md)"), [
      { type: "text", value: "a " },
      { type: "strong", children: [{ type: "text", value: "b" }] },
      { type: "text", value: " " },
      { type: "em", children: [{ type: "text", value: "c" }] },
      { type: "text", value: " " },
      { type: "em", children: [{ type: "text", value: "d" }] },
      { type: "text", value: " " },
      { type: "code", value: "e" },
      { type: "text", value: " " },
      { type: "link", href: "g.md", children: [{ type: "text", value: "f" }] },
    ]);
  });

  it("leaves underscores inside words and lone stars alone", () => {
    assert.deepEqual(parseInlines("snake_case_name and 2 * 3 * 4"), [{ type: "text", value: "snake_case_name and 2 * 3 * 4" }]);
  });

  it("does not read markup inside code", () => {
    assert.deepEqual(parseInlines("`**not bold** [x](y)`"), [{ type: "code", value: "**not bold** [x](y)" }]);
  });

  it("takes longer backtick fences for code with backticks", () => {
    assert.deepEqual(parseInlines("`` a`b ``"), [{ type: "code", value: "a`b" }]);
  });

  it("keeps an unclosed backtick, bracket, or star as text", () => {
    assert.equal(inlineText(parseInlines("a ` b [c **d")), "a ` b [c **d");
  });

  it("reads markup inside link text and bold inside links", () => {
    const [link] = parseInlines("[**the** `plan`](plans.md#approvals)");
    assert.deepEqual(link, {
      type: "link",
      href: "plans.md#approvals",
      children: [
        { type: "strong", children: [{ type: "text", value: "the" }] },
        { type: "text", value: " " },
        { type: "code", value: "plan" },
      ],
    });
  });

  it("does not close emphasis inside a link", () => {
    assert.deepEqual(parseInlines("*see [a*b](x.md)*"), [
      {
        type: "em",
        children: [
          { type: "text", value: "see " },
          { type: "link", href: "x.md", children: [{ type: "text", value: "a*b" }] },
        ],
      },
    ]);
  });

  it("honors backslash escapes", () => {
    assert.equal(inlineText(parseInlines("\\*not em\\* and \\`not code\\` and a\\_b")), "*not em* and `not code` and a_b");
  });
});

describe("HTML is never interpreted", () => {
  it("keeps tags as text", () => {
    const doc = parseMarkdown('<script>alert("x")</script>\n\nA <b>bold</b> <img src=x onerror=alert(1)> word.');
    assert.deepEqual(doc.blocks, [
      { type: "paragraph", children: [{ type: "text", value: '<script>alert("x")</script>' }] },
      { type: "paragraph", children: [{ type: "text", value: "A <b>bold</b> <img src=x onerror=alert(1)> word." }] },
    ]);
  });

  it("drops HTML comments, on one line or several", () => {
    assert.deepEqual(blocks("<!-- Generated. Do not edit. -->\n\n# Title\n\n<!--\nnote\n-->\nText"), [
      { type: "heading", level: 1, id: "title", children: [{ type: "text", value: "Title" }] },
      { type: "paragraph", children: [{ type: "text", value: "Text" }] },
    ]);
  });

  it("does not link to scripts or data", () => {
    for (const href of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "vbscript:x", "java\nscript:x"]) {
      const nodes = parseInlines(`[click](${href})`);
      assert.ok(!nodes.some((node) => node.type === "link"), href);
    }
    assert.ok(isSafeHref("https://docs.canton.network"));
    assert.ok(isSafeHref("mailto:someone@example.com"));
    assert.ok(isSafeHref("../concepts/plans.md#approvals"));
    assert.ok(!isSafeHref(" javascript:x"));
  });
});

describe("paragraphs and rules", () => {
  it("joins the lines of a paragraph and splits paragraphs at blank lines", () => {
    assert.deepEqual(blocks("one\ntwo\n\nthree"), [
      { type: "paragraph", children: [{ type: "text", value: "one\ntwo" }] },
      { type: "paragraph", children: [{ type: "text", value: "three" }] },
    ]);
  });

  it("reads thematic breaks", () => {
    assert.deepEqual(blocks("a\n\n---\n\nb")[1], { type: "rule" });
  });
});

describe("code blocks", () => {
  it("keeps the text as written, with its language", () => {
    assert.deepEqual(blocks("```sh\nnpm run demo   # comment\n  indented <b>\n```"), [
      { type: "code", lang: "sh", value: "npm run demo   # comment\n  indented <b>" },
    ]);
  });

  it("closes only on a fence at least as long as the opening one", () => {
    assert.deepEqual(blocks("````md\n```sh\nx\n```\n````"), [{ type: "code", lang: "md", value: "```sh\nx\n```" }]);
  });

  it("runs to the end when it is never closed", () => {
    assert.deepEqual(blocks("```\na\nb"), [{ type: "code", lang: "", value: "a\nb" }]);
  });
});

describe("lists", () => {
  it("reads a tight unordered list", () => {
    assert.deepEqual(blocks("- one\n- two"), [
      {
        type: "list",
        ordered: false,
        start: 1,
        tight: true,
        items: [[{ type: "paragraph", children: [{ type: "text", value: "one" }] }], [{ type: "paragraph", children: [{ type: "text", value: "two" }] }]],
      },
    ]);
  });

  it("reads an ordered list with its start, and continuation lines", () => {
    const [list] = blocks("3. first\ncontinued\n4. second");
    assert.ok(list?.type === "list");
    assert.equal(list.ordered, true);
    assert.equal(list.start, 3);
    assert.deepEqual(list.items[0], [{ type: "paragraph", children: [{ type: "text", value: "first\ncontinued" }] }]);
  });

  it("nests by indentation", () => {
    const [list] = blocks("- outer\n  - inner\n  - inner two\n- next");
    assert.ok(list?.type === "list");
    assert.equal(list.items.length, 2);
    const nested = list.items[0]?.[1];
    assert.ok(nested?.type === "list");
    assert.equal(nested.items.length, 2);
  });

  it("holds code blocks in an item, and is loose when blank lines separate its items", () => {
    const [list] = blocks("1. Start the daemon:\n\n   ```sh\n   node apps/daemon/src/main.ts\n   ```\n\n2. Open the URL.");
    assert.ok(list?.type === "list");
    assert.equal(list.tight, false);
    assert.equal(list.items.length, 2);
    assert.deepEqual(list.items[0]?.[1], { type: "code", lang: "sh", value: "node apps/daemon/src/main.ts" });
  });

  it("ends at a different kind of marker", () => {
    const parsed = blocks("- a\n1. b");
    assert.equal(parsed.length, 2);
  });

  it("is interrupted by nothing but a blank line and a block that is not indented", () => {
    const parsed = blocks("- a\n\nParagraph after.");
    assert.equal(parsed[1]?.type, "paragraph");
  });
});

describe("tables", () => {
  it("reads the head, the alignment, and the rows, with escaped pipes", () => {
    assert.deepEqual(blocks("| Code | Status |\n| :--- | ---: |\n| `a\\|b` | 401 |\n| x |"), [
      {
        type: "table",
        align: ["left", "right"],
        head: [[{ type: "text", value: "Code" }], [{ type: "text", value: "Status" }]],
        rows: [
          [[{ type: "code", value: "a|b" }], [{ type: "text", value: "401" }]],
          [[{ type: "text", value: "x" }], []],
        ],
      },
    ]);
  });

  it("is not a table when the separator does not match the head", () => {
    assert.equal(blocks("a | b\n---")[0]?.type, "paragraph");
  });
});

describe("quotes and callouts", () => {
  it("reads a callout from a quote that starts with a label", () => {
    assert.deepEqual(blocks("> **Warning** This deletes data.\n> Approve it by name."), [
      {
        type: "quote",
        kind: "warning",
        title: "Warning",
        children: [{ type: "paragraph", children: [{ type: "text", value: "This deletes data.\nApprove it by name." }] }],
      },
    ]);
  });

  it("takes a label alone on its line, with a colon", () => {
    const [quote] = blocks("> **Note:**\n>\n> - one\n> - two");
    assert.ok(quote?.type === "quote");
    assert.equal(quote.kind, "note");
    assert.equal(quote.children[0]?.type, "list");
  });

  it("keeps a quote without a label as a quote", () => {
    const [quote] = blocks("> **Bold** start, no label.");
    assert.ok(quote?.type === "quote");
    assert.equal(quote.kind, null);
  });
});

describe("text and links of a page", () => {
  it("lists every link, in tables, lists, and callouts too", () => {
    const doc = parseMarkdown("[a](a.md)\n\n- [b](b.md)\n\n| x |\n| - |\n| [c](c.md) |\n\n> **Tip** [d](d.md)");
    assert.deepEqual(linksOf(doc.blocks), ["a.md", "b.md", "c.md", "d.md"]);
  });

  it("gives the words of a page for search", () => {
    const doc = parseMarkdown("# T\n\nSome **bold** text.\n\n```sh\nnpm run demo\n```\n\n| A | B |\n| - | - |\n| c | d |");
    assert.equal(blockText(doc.blocks), "T Some bold text. npm run demo A B c d");
  });
});

describe("schemes a reader allows", () => {
  it("drops a link with any other scheme, and keeps one the reader names", () => {
    const text = "[tx](sandtable:/ledger/units/bank-a/updates/latest?since=step)";
    assert.deepEqual(parseInlines(text), [{ type: "text", value: "tx" }]);
    assert.deepEqual(parseInlines(text, ["sandtable:"]), [
      { type: "link", href: "sandtable:/ledger/units/bank-a/updates/latest?since=step", children: [{ type: "text", value: "tx" }] },
    ]);
    assert.ok(isSafeHref("SANDTABLE:app/hello", ["sandtable:"]));
    assert.ok(!isSafeHref("javascript:alert(1)", ["sandtable:"]));
  });

  it("applies them everywhere: paragraphs, headings, lists, tables, and emphasis", () => {
    const source = "## [Step](sandtable:/a)\n\n- *[b](sandtable:/b)*\n\n| x |\n| - |\n| [c](sandtable:/c) |\n\n> **Tip** [d](sandtable:/d)";
    assert.deepEqual(linksOf(parseMarkdown(source, { schemes: ["sandtable:"] }).blocks), ["sandtable:/a", "sandtable:/b", "sandtable:/c", "sandtable:/d"]);
    assert.deepEqual(linksOf(parseMarkdown(source).blocks), []);
  });
});

describe("sections", () => {
  it("splits at the headings of a level, with what comes before the first", () => {
    const doc = parseMarkdown("# Guide\n\nIntro.\n\n## One\n\nA.\n\n### Detail\n\nB.\n\n## Two\n\nC.");
    const { before, sections } = splitSections(doc.blocks, 2);
    assert.deepEqual(
      before.map((block) => block.type),
      ["heading", "paragraph"],
    );
    assert.deepEqual(
      sections.map((section) => [section.heading.id, section.blocks.map((block) => block.type)]),
      [
        ["one", ["paragraph", "heading", "paragraph"]],
        ["two", ["paragraph"]],
      ],
    );
  });

  it("has no sections when there is no heading of the level", () => {
    const { before, sections } = splitSections(parseMarkdown("# Only\n\ntext").blocks, 2);
    assert.equal(before.length, 2);
    assert.deepEqual(sections, []);
  });
});
