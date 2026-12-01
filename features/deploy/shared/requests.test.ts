import assert from "node:assert/strict";
import { test } from "node:test";
import { CreateUserRequestSchema, AdoptRequestSchema, AllocatePartyRequestSchema, SubmitRequestSchema, UploadDarRequestSchema } from "./requests.ts";
import { flagOf, hintForAlias, hintOf, isPartyId, jsonObjectOf, listOf, templateIdProblem } from "./requests.ts";
import { cliCommands } from "./cli.ts";
import { DEPLOY_FEATURE, deployRoutes } from "./routes.ts";
import { WatchBuildRequestSchema, WatchBumpRequestSchema } from "./watch.ts";

test("lists come from arrays or comma-separated text, without blanks or repeats", () => {
  assert.deepEqual(listOf(" bank-a, bank-b ,,bank-a"), ["bank-a", "bank-b"]);
  assert.deepEqual(listOf(["a", " a ", "b"]), ["a", "b"]);
  assert.deepEqual(listOf(undefined), []);
});

test("flags take booleans and the words true and false", () => {
  assert.equal(flagOf(undefined, true), true);
  assert.equal(flagOf("false", true), false);
  assert.equal(flagOf(true, false), true);
});

test("arguments must be a JSON object, given as a value or as text", () => {
  assert.deepEqual(jsonObjectOf('{"a": 1}'), { ok: true, value: { a: 1 } });
  assert.deepEqual(jsonObjectOf({ a: 1 }), { ok: true, value: { a: 1 } });
  assert.deepEqual(jsonObjectOf(undefined), { ok: true, value: {} });
  assert.deepEqual(jsonObjectOf("  "), { ok: true, value: {} });
  const notJson = jsonObjectOf("{a: 1}");
  assert.ok(!notJson.ok && /not JSON/.test(notJson.error));
  const array = jsonObjectOf("[1]");
  assert.ok(!array.ok && /not an array/.test(array.error));
  const text = jsonObjectOf('"hello"');
  assert.ok(!text.ok && /not string/.test(text.error));
});

test("template ids take the package-name form and the package-id form", () => {
  assert.equal(templateIdProblem("#app:Main:Iou"), null);
  assert.equal(templateIdProblem("#splice-amulet:Splice.Amulet:Amulet"), null);
  assert.equal(templateIdProblem(`${"a".repeat(64)}:Main:Iou`), null);
  assert.notEqual(templateIdProblem("Main:Iou"), null);
  assert.notEqual(templateIdProblem("#app:Main"), null);
  assert.notEqual(templateIdProblem(""), null);
});

test("the feature's name is the one the web entry point writes out", () => {
  assert.equal(DEPLOY_FEATURE, "deploy");
});

test("party ids and hints", () => {
  assert.equal(isPartyId("alice::1220ab"), true);
  assert.equal(isPartyId("alice"), false);
  assert.equal(hintOf("alice::1220ab"), "alice");
  assert.equal(hintForAlias("alice"), "alice");
});

test("request schemas accept what the CLI sends and refuse what the model's names forbid", () => {
  assert.equal(AllocatePartyRequestSchema.safeParse({ alias: "alice", on: "bank-a" }).success, true);
  assert.equal(AllocatePartyRequestSchema.safeParse({ alias: "9alice", on: "bank-a" }).success, false);
  assert.equal(AllocatePartyRequestSchema.safeParse({ alias: "alice", on: "Bank-A" }).success, false);
  assert.equal(CreateUserRequestSchema.safeParse({ id: "Alice", on: "bank-a" }).success, false);
  assert.equal(SubmitRequestSchema.safeParse({ on: "bank-a", actAs: "alice", templateId: "#a:B:C", arguments: "{}" }).success, true);
  assert.equal(AdoptRequestSchema.safeParse({ kind: "contract", id: "x" }).success, false);
  assert.equal(UploadDarRequestSchema.safeParse({ on: "bank-a", path: "a.dar", extra: 1 }).success, false);
});

test("every deploy CLI argument says how the CLI reads it: a DAR's path is a file, lists and flags are typed", () => {
  for (const command of cliCommands)
    for (const argument of command.arguments) assert.ok(argument.kind !== undefined, `${command.name} ${argument.name} has a kind`);
  const dar = cliCommands.find((command) => command.name === "deploy dar");
  assert.deepEqual(
    dar?.arguments.map((argument) => [argument.name, argument.kind]),
    [
      ["path", "file"],
      ["on", "list"],
      ["vetAllPackages", "boolean"],
      ["synchronizerId", "string"],
    ],
  );
  assert.equal(cliCommands.find((command) => command.name === "submit create")?.arguments.find((argument) => argument.name === "arguments")?.kind, "json");
});

test("every CLI command names a deploy route, and every argument has a place in it", () => {
  const routes = new Set(Object.values(deployRoutes));
  const bodies = new Map<string, string[]>([
    [deployRoutes.uploadDar.path + deployRoutes.uploadDar.method, Object.keys(UploadDarRequestSchema.shape)],
    [deployRoutes.allocateParty.path + deployRoutes.allocateParty.method, Object.keys(AllocatePartyRequestSchema.shape)],
    [deployRoutes.createUser.path + deployRoutes.createUser.method, Object.keys(CreateUserRequestSchema.shape)],
    [deployRoutes.submit.path + deployRoutes.submit.method, Object.keys(SubmitRequestSchema.shape)],
    [deployRoutes.adopt.path + deployRoutes.adopt.method, Object.keys(AdoptRequestSchema.shape)],
    [deployRoutes.watchBuild.path + deployRoutes.watchBuild.method, Object.keys(WatchBuildRequestSchema.unwrap().shape)],
    [deployRoutes.watchBump.path + deployRoutes.watchBump.method, Object.keys(WatchBumpRequestSchema.shape)],
  ]);
  const names = new Set<string>();
  for (const command of cliCommands) {
    assert.ok(!names.has(command.name), `${command.name} is declared once`);
    names.add(command.name);
    assert.ok(routes.has(command.route as (typeof deployRoutes)[keyof typeof deployRoutes]), `${command.name} uses a deploy route`);
    for (const argument of command.arguments) {
      if (argument.in === "path") assert.ok(command.route.path.includes(`:${argument.name}`), `${command.name} ${argument.name} is a path parameter`);
      if (argument.in === "body")
        assert.ok(bodies.get(command.route.path + command.route.method)?.includes(argument.name), `${command.name} ${argument.name} is a body field`);
    }
  }
});
