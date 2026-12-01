import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { linksOf } from "@sandtable/markdown";
import { guideLinkProblems, parseGuide, resolveGuideLink, SANDTABLE_SCREENS, unitOfPath } from "./guide.ts";

const GUIDE = `# Hello, Canton

An issuer gives alice a token. See [the network](sandtable:/network).

## Before you start

Open the example.

## 1. The issuer gives alice a token

Look at [the transaction](sandtable:/ledger/units/bank-a/updates/latest?since=step), its [privacy](sandtable:/ledger/privacy?update=x),
and [the app](sandtable:app/hello).

### What it shows

[Live](sandtable:/ledger/live?unit=bank-b&since=step&template=Hello:Token)
`;

describe("steps", () => {
  test("the # heading is the title, the text before the first ## the introduction, and each ## a step", () => {
    const guide = parseGuide(GUIDE);
    assert.equal(guide.title, "Hello, Canton");
    assert.deepEqual(
      guide.intro.map((block) => block.type),
      ["paragraph"],
    );
    assert.deepEqual(
      guide.steps.map((step) => [step.id, step.title]),
      [
        ["before-you-start", "Before you start"],
        ["1-the-issuer-gives-alice-a-token", "1. The issuer gives alice a token"],
      ],
    );
    assert.deepEqual(
      guide.steps[1]?.blocks.map((block) => block.type),
      ["paragraph", "heading", "paragraph"],
    );
  });

  test("sandtable: links stay links, and no other scheme does", () => {
    const guide = parseGuide("## A\n\n[a](sandtable:/connect) [b](javascript:alert(1)) [c](https://docs.canton.network)");
    assert.deepEqual(linksOf(guide.steps[0]?.blocks ?? []), ["sandtable:/connect", "https://docs.canton.network"]);
  });

  test("a guide without steps or a title still parses", () => {
    const guide = parseGuide("Just text.");
    assert.equal(guide.title, "");
    assert.equal(guide.intro.length, 1);
    assert.deepEqual(guide.steps, []);
  });

  test("HTML in a guide is text", () => {
    const guide = parseGuide("## Step\n\n<script>alert(1)</script> <img src=x onerror=alert(1)>");
    assert.deepEqual(guide.steps[0]?.blocks, [
      { type: "paragraph", children: [{ type: "text", value: "<script>alert(1)</script> <img src=x onerror=alert(1)>" }] },
    ]);
  });
});

describe("links", () => {
  const apps = { hello: "http://127.0.0.1:26300/", later: null };
  const marks = { "bank-a": 41, "bank-b": 17 };

  test("since=step becomes after=<the mark of the unit the path names>, in place", () => {
    assert.deepEqual(resolveGuideLink("sandtable:/ledger/units/bank-a/updates/latest?since=step", marks, apps), {
      kind: "screen",
      path: "/ledger/units/bank-a/updates/latest?after=41",
    });
    assert.deepEqual(resolveGuideLink("sandtable:/ledger/units/bank-b/parties/bob/updates/latest?since=step", marks, apps), {
      kind: "screen",
      path: "/ledger/units/bank-b/parties/bob/updates/latest?after=17",
    });
    assert.deepEqual(resolveGuideLink("sandtable:/ledger/live?unit=bank-b&since=step&template=Hello:Token", marks, apps), {
      kind: "screen",
      path: "/ledger/live?unit=bank-b&after=17&template=Hello:Token",
    });
  });

  test("since=step is dropped for a step not started, a unit without a mark, or a path that names no unit", () => {
    assert.deepEqual(resolveGuideLink("sandtable:/ledger/units/bank-a/updates/latest?since=step", null, apps), {
      kind: "screen",
      path: "/ledger/units/bank-a/updates/latest",
    });
    assert.deepEqual(resolveGuideLink("sandtable:/ledger/units/bank-c?since=step&x=1", marks, apps), { kind: "screen", path: "/ledger/units/bank-c?x=1" });
    assert.deepEqual(resolveGuideLink("sandtable:/ledger/privacy?update=abc&since=step", marks, apps), {
      kind: "screen",
      path: "/ledger/privacy?update=abc",
    });
  });

  test("a mark of offset 0 is kept", () => {
    assert.deepEqual(resolveGuideLink("sandtable:/ledger/units/bank-a?since=step", { "bank-a": 0 }, apps), {
      kind: "screen",
      path: "/ledger/units/bank-a?after=0",
    });
  });

  test("other links: screens as written, apps by address, web pages, and text for the rest", () => {
    assert.deepEqual(resolveGuideLink("sandtable:/connect", null, apps), { kind: "screen", path: "/connect" });
    assert.deepEqual(resolveGuideLink("sandtable:/ledger/units/bank-a/contracts?template=Hello:Token#top", null, apps), {
      kind: "screen",
      path: "/ledger/units/bank-a/contracts?template=Hello:Token#top",
    });
    assert.deepEqual(resolveGuideLink("sandtable:app/hello", null, apps), { kind: "app", id: "hello", url: "http://127.0.0.1:26300/" });
    assert.deepEqual(resolveGuideLink("sandtable:app/later", null, apps), { kind: "app", id: "later", url: null });
    assert.deepEqual(resolveGuideLink("sandtable:app/nope", null, apps), { kind: "app", id: "nope", url: null });
    assert.deepEqual(resolveGuideLink("https://docs.canton.network", null, apps), { kind: "external", href: "https://docs.canton.network" });
    for (const href of ["daml/src/Hello.daml", "#before-you-start", "sandtable:ledger", "sandtable://evil.example/x", "sandtable:/a\\b"])
      assert.equal(resolveGuideLink(href, null, apps).kind, "text", href);
  });

  test("the unit of a path: its units segment, or a unit parameter", () => {
    assert.equal(unitOfPath("/ledger/units/bank-a/contracts", new URLSearchParams()), "bank-a");
    assert.equal(unitOfPath("/ledger/units/bank%2Da", new URLSearchParams()), "bank-a");
    assert.equal(unitOfPath("/ledger/live", new URLSearchParams("unit=bank-b")), "bank-b");
    assert.equal(unitOfPath("/ledger/privacy", new URLSearchParams("update=x")), null);
  });
});

describe("checks for authors", () => {
  const facts = { units: ["global", "bank-a", "bank-b"], apps: ["hello"], parties: ["issuer", "alice", "bob"] };

  test("a guide whose links lead somewhere has no problems", () => {
    assert.deepEqual(guideLinkProblems(GUIDE, facts), []);
  });

  test("names each link that leads nowhere, with the step it is in", () => {
    const source = `Intro [x](sandtable:/ledger/units/bank-a?since=step).

## One

[a](sandtable:/nowhere) [b](sandtable:app/other) [c](sandtable:/ledger/units/bank-z/updates/latest)
[d](sandtable:/ledger/units/bank-a/parties/carol) [e](sandtable:/ledger/privacy?since=step) [f](sandtable:ledger)
[g](sandtable:/ledger/units/bank-a/parties/carol::1220ab) [h](https://example.com/nowhere)
`;
    const problems = guideLinkProblems(source, facts);
    assert.deepEqual(
      problems.map((problem) => `${problem.path}: ${problem.message}`),
      [
        "guide: sandtable:/ledger/units/bank-a?since=step: since=step outside a step is dropped: there is no step to start",
        `guide "One": sandtable:/nowhere: no Sandtable screen is at /nowhere. The screens: ${SANDTABLE_SCREENS.join(", ")}`,
        'guide "One": sandtable:app/other: the spec has no app other. Its apps: hello',
        'guide "One": sandtable:/ledger/units/bank-z/updates/latest: the spec has no unit bank-z',
        'guide "One": sandtable:/ledger/units/bank-a/parties/carol: the seed allocates no party carol: use an alias of seed.parties or a full party id',
        'guide "One": sandtable:/ledger/privacy?since=step: since=step needs a path that names a unit, such as /ledger/units/<unit>/…, or a unit= parameter',
        'guide "One": sandtable:ledger: a Sandtable link is sandtable:/<screen path> or sandtable:app/<app id>',
      ],
    );
  });

  test("the screens are the web modules Sandtable ships", () => {
    const features = join(import.meta.dirname, "..", "..");
    const paths: string[] = [];
    for (const name of readdirSync(features)) {
      for (const file of ["index.tsx", "index.ts"]) {
        let text: string;
        try {
          text = readFileSync(join(features, name, "web", file), "utf8");
        } catch {
          continue;
        }
        const path = /nav:\s*\{[^}]*path:\s*"([^"]+)"/.exec(text)?.[1];
        if (path !== undefined) paths.push(path);
      }
    }
    assert.deepEqual([...paths].sort(), [...SANDTABLE_SCREENS].sort());
  });
});
