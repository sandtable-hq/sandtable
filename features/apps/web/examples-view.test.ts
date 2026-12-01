import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApprovalInfo, PreparedExample, Review } from "../shared/types.ts";
import { ONE_NETWORK_AT_A_TIME, folderName, preparedApproval, preparedSummary, recentRows, sourceHint, viewOf } from "./examples-view.ts";

const NOW = Date.parse("2026-12-01T12:00:00Z");

const approval = (state: ApprovalInfo["state"]): ApprovalInfo => ({
  state,
  fingerprint: "a".repeat(64),
  approvedAt: null,
  approvedFingerprint: null,
  changed: [],
  problem: null,
});

function review(state: ApprovalInfo["state"]): Review {
  return { network: "hello", units: [], dars: [], apps: [], parties: [], users: [], guide: null, problems: [], approval: approval(state) };
}

function prepared(fields: Partial<PreparedExample>): PreparedExample {
  return {
    source: "https://github.com/acme/hello",
    steps: [],
    folder: "/home/me/Sandtable/examples/hello",
    how: "cloned",
    review: review("not-approved"),
    problems: [],
    command: "sandtable open /home/me/Sandtable/examples/hello",
    current: false,
    ...fields,
  };
}

test("the Apps screen has two views: this example, and the examples", () => {
  assert.equal(viewOf("/"), "example");
  assert.equal(viewOf(""), "example");
  assert.equal(viewOf("/examples"), "examples");
  assert.equal(viewOf("/examples/whatever"), "examples");
  assert.equal(viewOf("/examplesx"), "example");
});

test("recent examples: their name, when, source, command, and whether each is current or gone", () => {
  const rows = recentRows(
    {
      examples: [
        {
          folder: "/x/hello",
          source: "https://github.com/acme/hello",
          network: "hello",
          at: "2026-12-01T11:55:00Z",
          event: "opened",
          current: true,
          exists: true,
          command: "sandtable open /x/hello",
        },
        {
          folder: "/x/vaults",
          source: "/x/vaults",
          network: null,
          at: "2026-11-20T10:00:00Z",
          event: "prepared",
          current: false,
          exists: false,
          command: "sandtable open /x/vaults",
        },
      ],
    },
    NOW,
  );
  assert.deepEqual(
    rows.map((row) => [row.name, row.when, row.source, row.current, row.missing, row.command]),
    [
      ["hello", "opened 5 minutes ago", "https://github.com/acme/hello", true, false, "sandtable open /x/hello"],
      ["vaults", "fetched on 2026-11-20, not opened yet", null, false, true, "sandtable open /x/vaults"],
    ],
  );
  assert.equal(folderName("/x/y/hello/"), "hello");
});

test("what preparing did, and what opening the example will ask", () => {
  assert.deepEqual(preparedSummary(prepared({})), {
    tone: "ok",
    title: "Ready to open",
    body: "Cloned with your git into /home/me/Sandtable/examples/hello. Opening it shows this review and asks you to approve it.",
  });
  assert.match(
    preparedSummary(prepared({ how: "reused", review: review("approved") })).body,
    /^Found in .*, as it was\. You approved it before, and it has not changed since\.$/,
  );
  assert.match(preparedSummary(prepared({ review: review("changed") })).body, /It changed since you approved it: opening it asks again\./);
  assert.equal(preparedSummary(prepared({ problems: [{ path: "seed.dars.0.sha256", message: "x" }] })).tone, "warn");
  assert.equal(preparedSummary(prepared({ current: true, how: "in-place" })).title, "This is the example open now");
  assert.deepEqual(preparedSummary(prepared({ folder: null, how: null, review: null, problems: [{ path: "", message: "git could not clone it" }] })), {
    tone: "danger",
    title: "Not prepared",
    body: "git could not clone it",
  });
  assert.equal(preparedApproval(review("not-approved")), "Not approved yet: opening it asks.");
});

test("the screen says plainly that one network runs at a time, and where URLs go", () => {
  assert.match(ONE_NETWORK_AT_A_TIME, /^One network runs at a time\. To switch, stop this one with Ctrl-C in the terminal running sandtable open/);
  assert.match(sourceHint("/home/me/Sandtable"), /cloned or downloaded, and hello is copied, into \/home\/me\/Sandtable\/examples\. Nothing starts\.$/);
});
