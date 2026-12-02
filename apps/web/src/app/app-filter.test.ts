import assert from "node:assert/strict";
import { test } from "node:test";
import { toggledApps } from "./app-filter.ts";

test("toggling an app adds it to the filter or takes it away, and keeps an unknown id until it is removed", () => {
  assert.deepEqual(toggledApps({ selected: [], unknown: [] }, "dex"), ["dex"]);
  assert.deepEqual(toggledApps({ selected: ["dex"], unknown: [] }, "registry"), ["dex", "registry"]);
  assert.deepEqual(toggledApps({ selected: ["dex", "registry"], unknown: [] }, "dex"), ["registry"]);
  assert.deepEqual(toggledApps({ selected: ["dex"], unknown: ["nope"] }, "nope"), ["dex"]);
  assert.deepEqual(toggledApps({ selected: ["dex"], unknown: ["nope"] }, "registry"), ["dex", "nope", "registry"]);
});
