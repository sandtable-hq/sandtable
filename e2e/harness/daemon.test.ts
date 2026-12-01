import assert from "node:assert/strict";
import { test } from "node:test";
import { redactToken } from "./daemon.ts";

test("the daemon log never keeps the session token from a printed URL", () => {
  const line = "open http://127.0.0.1:52011/#token=abc123-DEF_456 to use Sandtable\n";
  assert.equal(redactToken(line), "open http://127.0.0.1:52011/#token=<redacted> to use Sandtable\n");
  assert.equal(redactToken("no token here"), "no token here");
});
