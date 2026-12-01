import assert from "node:assert/strict";
import { test } from "node:test";
import { frozenDefinitionChanges } from "./frozen.ts";

const applied = {
  name: "st-e12",
  services: { canton: { image: "canton", restart: "no" } },
  networks: { default: { name: "st-e12", driver: "bridge", ipam: {} } },
  volumes: { postgres: { name: "st-e12_postgres", driver: "local" } },
};

test("service changes are not frozen", () => {
  const next = { ...applied, services: { canton: { image: "canton", restart: "no", environment: { A: "1" } }, splice: {} } };
  assert.deepEqual(frozenDefinitionChanges(applied, next), []);
});

test("key order does not count as a change", () => {
  const next = { ...applied, networks: { default: { ipam: {}, driver: "bridge", name: "st-e12" } } };
  assert.deepEqual(frozenDefinitionChanges(applied, next), []);
});

test("a changed network or volume definition is reported", () => {
  const next = {
    ...applied,
    networks: { default: { name: "st-e12", driver: "bridge", ipam: {}, labels: { "sandtable.network": "e12" } } },
    volumes: { postgres: { name: "st-e12_postgres", driver: "local", labels: { a: "b" } } },
  };
  assert.deepEqual(frozenDefinitionChanges(applied, next), [
    { section: "networks", key: "default", change: "changed" },
    { section: "volumes", key: "postgres", change: "changed" },
  ]);
});

test("added and removed entries are reported", () => {
  const next = { ...applied, networks: {}, volumes: { postgres: applied.volumes.postgres, extra: { name: "st-e12_extra" } } };
  assert.deepEqual(frozenDefinitionChanges(applied, next), [
    { section: "networks", key: "default", change: "removed" },
    { section: "volumes", key: "extra", change: "added" },
  ]);
  assert.deepEqual(frozenDefinitionChanges({ services: {} }, { services: {} }), []);
});

test("a config that is not an object is an error", () => {
  assert.throws(() => frozenDefinitionChanges(null, applied), /JSON object/);
  assert.throws(() => frozenDefinitionChanges({ networks: [] }, applied), /networks/);
});
