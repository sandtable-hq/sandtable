import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildIndex, search, terms } from "../src/search.ts";
import { buildSite } from "../src/site.ts";

const { site } = buildSite(
  { sections: [{ title: "Concepts", pages: ["concepts/plans", "concepts/seed"] }] },
  {
    "concepts/plans.md":
      "# Plans and approvals\n\nEvery change becomes a plan.\n\n## Step classes\n\nA destructive step loses data.\n\n## Approving\n\nApprove the steps by name.",
    "concepts/seed.md": "# Seed\n\nThe seed adds parties.\n\n### Order\n\nParties first, then users, then DARs. Nothing destructive.",
  },
);
const index = buildIndex(site.order);

describe("the index", () => {
  it("has the top of each page and each level-2 and level-3 section", () => {
    assert.deepEqual(
      index.map((entry) => [entry.page, entry.heading, entry.anchor]),
      [
        ["concepts/plans", null, null],
        ["concepts/plans", "Step classes", "step-classes"],
        ["concepts/plans", "Approving", "approving"],
        ["concepts/seed", null, null],
        ["concepts/seed", "Order", "order"],
      ],
    );
    assert.equal(index[0]?.text, "Every change becomes a plan.");
  });
});

describe("search", () => {
  it("splits a query into lowercase words", () => {
    assert.deepEqual(terms("  Step  CLASSES "), ["step", "classes"]);
  });

  it("finds nothing for an empty query", () => {
    assert.deepEqual(search(index, "   "), []);
  });

  it("ranks a page title above text that mentions it", () => {
    const results = search(index, "seed");
    assert.equal(results[0]?.entry.page, "concepts/seed");
    assert.equal(results[0]?.entry.heading, null);
  });

  it("breaks ties in reading order", () => {
    const results = search(index, "destructive");
    assert.deepEqual(
      results.map((result) => [result.entry.page, result.entry.heading]),
      [
        ["concepts/plans", "Step classes"],
        ["concepts/seed", "Order"],
      ],
    );
  });

  it("needs every word of the query in one entry", () => {
    assert.deepEqual(
      search(index, "approve name").map((result) => result.entry.heading),
      ["Approving"],
    );
    assert.deepEqual(search(index, "approve parties"), []);
  });

  it("gives the text around the first match", () => {
    const [result] = search(index, "loses");
    assert.deepEqual(result?.snippet, { before: "A destructive step ", match: "loses", after: " data." });
  });

  it("finds words inside headings and titles by their start", () => {
    assert.equal(search(index, "approv")[0]?.entry.heading, "Approving");
  });
});
