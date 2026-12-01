import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { claimsOf } from "./test-support.ts";
import { LOCALNET_AUDIENCE, LOCALNET_SECRET, signToken } from "./tokens.ts";

test("a token is an HS256 JWT with the user as sub and LocalNet's audience", () => {
  const token = signToken("ledger-api-user");
  const [header, payload, signature] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header ?? "", "base64url").toString()), { alg: "HS256", typ: "JWT" });
  assert.deepEqual(JSON.parse(Buffer.from(payload ?? "", "base64url").toString()), { sub: "ledger-api-user", aud: LOCALNET_AUDIENCE });
  assert.equal(signature, createHmac("sha256", LOCALNET_SECRET).update(`${header}.${payload}`).digest("base64url"));
});

test("the audience and secret can be set", () => {
  const token = signToken("alice-app", { audience: "https://example.test", secret: "other" });
  const [header, payload, signature] = token.split(".");
  assert.deepEqual(claimsOf(`Bearer ${token}`), { sub: "alice-app", aud: "https://example.test" });
  assert.equal(signature, createHmac("sha256", "other").update(`${header}.${payload}`).digest("base64url"));
});

test("a token is the same every time for the same user, so it can be shown and copied", () => {
  assert.equal(signToken("bank-a"), signToken("bank-a"));
  assert.notEqual(signToken("bank-a"), signToken("bank-b"));
});
