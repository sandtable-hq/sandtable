import assert from "node:assert/strict";
import { test } from "node:test";
import { Tagged, override, toYaml } from "./yaml.ts";

test("maps, lists, and scalars", () => {
  assert.equal(
    toYaml({ services: { canton: { restart: "no", mem_limit: "3826m", ports: ["127.0.0.1:21001:4901"], read_only: true, replicas: 1, none: null } } }),
    `services:
  canton:
    restart: "no"
    mem_limit: "3826m"
    ports:
      - "127.0.0.1:21001:4901"
    read_only: true
    replicas: 1
    none: null
`,
  );
});

test("a tagged value is written after its key", () => {
  assert.equal(toYaml({ ports: override(["127.0.0.1:1:2"]) }), 'ports: !override\n  - "127.0.0.1:1:2"\n');
  assert.equal(toYaml({ ports: override([]) }), "ports: !override []\n");
  assert.equal(toYaml({ environment: override({}) }), "environment: !override {}\n");
  assert.throws(() => toYaml([override([])]), /map entry/);
  assert.throws(() => new Tagged("override", []), /not a YAML tag/);
});

test("strings are double-quoted with escapes, so newlines and quotes survive", () => {
  assert.equal(toYaml({ a: 'line 1\nline "2"' }), 'a: "line 1\\nline \\"2\\""\n');
});

test("keys YAML could read as something other than a string are quoted", () => {
  assert.equal(
    toYaml({ on: 1, "1": 2, "with space": 3, "sandtable.network": 4, SANDTABLE_SECRET: 5 }),
    '"1": 2\n"on": 1\n"with space": 3\nsandtable.network: 4\nSANDTABLE_SECRET: 5\n',
  );
});

test("lists of maps and empty values", () => {
  assert.equal(toYaml({ items: [{ a: 1, b: [] }, [], {}] }), "items:\n  - a: 1\n    b: []\n  - []\n  - {}\n");
});

test("numbers that YAML cannot hold are refused", () => {
  assert.throws(() => toYaml({ a: Number.NaN }), /cannot write/);
});
