import assert from "node:assert/strict";
import { test } from "node:test";
import { isDsoPage } from "./snapshot.ts";

test("a snapshot's source is a page that republishes a Scan's DSO info, or a Scan", () => {
  // MainNet's Scans answer only allowlisted addresses, so its snapshot is read from the Foundation's copy.
  assert.equal(isDsoPage("https://docs.global.canton.network.sync.global/dso"), true);
  assert.equal(isDsoPage("https://example.org/dso/"), true);
  for (const scan of ["https://scan.example.org", "https://scan.example.org/api/scan", "https://scan.example.org/api/scan/v1/dso", "not a url"])
    assert.equal(isDsoPage(scan), false, scan);
});
