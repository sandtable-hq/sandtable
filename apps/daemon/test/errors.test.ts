import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeError, RouteError } from "@sandtable/model";
import { ServiceError } from "@sandtable/services";
import { ApiError, errorResponse } from "../src/index.ts";

test("every failure answers with the model's error body and its code's status", () => {
  assert.deepEqual(errorResponse(new RouteError("not-found", "no unit x", { unit: "x" })), {
    status: 404,
    body: { error: { code: "not-found", message: "no unit x", details: { unit: "x" } } },
  });
  assert.equal(errorResponse(new ServiceError("busy", "plan p is in progress")).status, 409);
  assert.equal(errorResponse(new ApiError("unauthorized", "token")).status, 401);
  assert.deepEqual(errorResponse(new Error("boom")), { status: 500, body: { error: { code: "internal", message: "boom" } } });
});

test("a node that cannot be reached, lacks something, or refuses answers with its own code", () => {
  assert.equal(errorResponse(new NodeError("unreachable", "refused")).body.error.code, "node-unreachable");
  assert.equal(errorResponse(new NodeError("not-found", "no user", "USER_NOT_FOUND")).status, 404);
  for (const reason of ["rejected", "conflict", "unauthorized", "protocol"] as const) {
    const answer = errorResponse(new NodeError(reason, `${reason} by the node`, "SOME_CODE"));
    assert.equal(answer.status, 502, reason);
    assert.deepEqual(answer.body.error, { code: "node-refused", message: `${reason} by the node`, details: { reason, code: "SOME_CODE" } });
  }
});
