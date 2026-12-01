import assert from "node:assert/strict";
import { test } from "node:test";
import type { WebModule } from "@sandtable/model";
import { arrangeModules, findModule, homePath } from "./registry.ts";

function module(name: string, path: string, order = 0, section: "main" | "development" = "main"): WebModule<string> {
  return { name, nav: { label: name, path, order, section }, screen: async () => `screen of ${name}` };
}

test("modules are ordered by section, then order", () => {
  const arranged = arrangeModules([module("kit", "/kit", 0, "development"), module("ledger", "/ledger", 20), module("network", "/network", 10)]);
  assert.deepEqual(
    arranged.map((m) => m.name),
    ["network", "ledger", "kit"],
  );
  assert.equal(homePath(arranged), "/network");
  assert.equal(homePath([]), null);
});

test("duplicate names and paths are refused", () => {
  assert.throws(() => arrangeModules([module("a", "/a"), module("a", "/b")]), /named a/);
  assert.throws(() => arrangeModules([module("a", "/x"), module("b", "/x/")]), /own \/x/);
  assert.throws(() => arrangeModules([module("a", "/")]), /root/);
});

test("the module that owns a path is found, with the rest of the path", () => {
  const modules = [module("network", "/network"), module("units", "/network/units"), module("ledger", "/ledger")];
  assert.deepEqual((({ module: m, ...rest }) => ({ name: m.name, ...rest }))(findModule(modules, "/network/bank-a")!), {
    name: "network",
    base: "/network",
    rest: "/bank-a",
  });
  assert.equal(findModule(modules, "/network/units/x")?.module.name, "units");
  assert.equal(findModule(modules, "/network")?.rest, "/");
  assert.equal(findModule(modules, "/networks"), null);
  assert.equal(findModule(modules, "/"), null);
});
