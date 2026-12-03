import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pageHref, pageIdOf, parseHash, resolveLink } from "../src/links.ts";

describe("resolveLink", () => {
  it("resolves a page relative to the page it is on", () => {
    assert.deepEqual(resolveLink("concepts/spec", "plans.md"), { kind: "page", page: "concepts/plans", anchor: null });
    assert.deepEqual(resolveLink("concepts/spec", "../cli/reference.md#sandtable-up"), { kind: "page", page: "cli/reference", anchor: "sandtable-up" });
    assert.deepEqual(resolveLink("start/overview", "./status.md"), { kind: "page", page: "start/status", anchor: null });
  });

  it("resolves an anchor on the same page", () => {
    assert.deepEqual(resolveLink("concepts/plans", "#approvals"), { kind: "page", page: "concepts/plans", anchor: "approvals" });
  });

  it("passes web and mail addresses through", () => {
    assert.deepEqual(resolveLink("a/b", "https://docs.canton.network/"), { kind: "external", href: "https://docs.canton.network/" });
    assert.equal(resolveLink("a/b", "mailto:x@example.com").kind, "external");
  });

  it("refuses files that are not pages, paths outside the site, absolute paths, and other schemes", () => {
    for (const href of ["../../PLAN.md", "../../../README.md", "/concepts/plans.md", "image.png", "ftp://x", "javascript:x"]) {
      assert.equal(resolveLink("concepts/spec", href).kind, "invalid", href);
    }
  });
});

describe("hash routes", () => {
  it("writes and reads a page and a heading", () => {
    assert.equal(pageHref("concepts/plans"), "#/concepts/plans");
    assert.equal(pageHref("concepts/plans", "approvals"), "#/concepts/plans#approvals");
    assert.deepEqual(parseHash("#/concepts/plans#approvals"), { page: "concepts/plans", anchor: "approvals" });
    assert.deepEqual(parseHash("#/concepts/plans/"), { page: "concepts/plans", anchor: null });
  });

  it("reads an empty or foreign hash as the first page", () => {
    assert.deepEqual(parseHash(""), { page: null, anchor: null });
    assert.deepEqual(parseHash("#/"), { page: null, anchor: null });
    assert.deepEqual(parseHash("#token=abc"), { page: null, anchor: null });
  });

  it("survives malformed escapes", () => {
    assert.deepEqual(parseHash("#/a#%E0%A4%A"), { page: "a", anchor: "%E0%A4%A" });
  });

  it("names pages by their path without .md", () => {
    assert.equal(pageIdOf("concepts/plans.md"), "concepts/plans");
  });
});
