import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPath, isWithin, matchPath, normalizePath } from "./match.ts";

test("paths are normalized", () => {
  assert.equal(normalizePath(""), "/");
  assert.equal(normalizePath("/"), "/");
  assert.equal(normalizePath("network"), "/network");
  assert.equal(normalizePath("//network///units/"), "/network/units");
});

test("static and parameter segments match, parameters decoded", () => {
  assert.deepEqual(matchPath("/network", "/network/"), { params: {}, rest: "/" });
  assert.equal(matchPath("/network", "/network/x"), null);
  assert.equal(matchPath("/network", "/ledger"), null);
  assert.deepEqual(matchPath("/plans/:id", "/plans/p%2F1"), { params: { id: "p/1" }, rest: "/" });
  assert.equal(matchPath("/plans/:id", "/plans"), null);
});

test("a trailing star matches the rest", () => {
  assert.deepEqual(matchPath("/network/*", "/network"), { params: {}, rest: "/" });
  assert.deepEqual(matchPath("/network/*", "/network/units/bank-a"), { params: {}, rest: "/units/bank-a" });
  assert.deepEqual(matchPath("/u/:id/*", "/u/a/logs"), { params: { id: "a" }, rest: "/logs" });
  assert.equal(matchPath("/network/*", "/networks"), null);
});

test("malformed escapes do not match instead of throwing", () => {
  assert.equal(matchPath("/plans/:id", "/plans/%E0%A4%A"), null);
});

test("bad patterns are rejected", () => {
  assert.throws(() => matchPath("/a/*/b", "/a/x/b"));
  assert.throws(() => matchPath("/a/:1x", "/a/b"));
});

test("paths are built with encoded parameters", () => {
  assert.equal(buildPath("/api/plans/:id/approve", { id: "p 1/2" }), "/api/plans/p%201%2F2/approve");
  assert.equal(buildPath("/api/network"), "/api/network");
  assert.throws(() => buildPath("/api/plans/:id", {}), /Missing parameter "id"/);
  assert.throws(() => buildPath("/network/*"));
});

test("isWithin checks segment boundaries", () => {
  assert.equal(isWithin("/network", "/network"), true);
  assert.equal(isWithin("/network", "/network/units"), true);
  assert.equal(isWithin("/network", "/networks"), false);
  assert.equal(isWithin("/", "/anything"), true);
});
