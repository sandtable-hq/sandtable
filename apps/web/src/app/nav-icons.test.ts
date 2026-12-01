import assert from "node:assert/strict";
import { test } from "node:test";
import { isIconName } from "@sandtable/ui/icons";
import { FALLBACK_NAV_ICON, navIcon } from "./nav-icons.ts";

test("every feature module gets its own icon", () => {
  for (const name of ["network", "deploy", "ledger", "topology", "permissions"]) {
    const icon = navIcon({ name, nav: { path: `/${name}` } });
    assert.equal(icon, name);
    assert.ok(isIconName(icon));
  }
  assert.equal(navIcon({ name: "ui-kit", nav: { path: "/kit" } }), "kit");
  assert.equal(navIcon({ name: "connect", nav: { path: "/connect" } }), "plug");
  assert.equal(navIcon({ name: "apps", nav: { path: "/apps" } }), "apps");
  assert.equal(navIcon({ name: "agents", nav: { path: "/agents" } }), "key");
});

test("a module is matched by its path when its name is unknown", () => {
  assert.equal(navIcon({ name: "ledger-v2", nav: { path: "/ledger" } }), "ledger");
});

test("an unknown module gets the neutral icon, and object keys are not icons", () => {
  assert.equal(navIcon({ name: "traffic", nav: { path: "/traffic" } }), FALLBACK_NAV_ICON);
  assert.equal(navIcon({ name: "constructor", nav: { path: "/toString" } }), FALLBACK_NAV_ICON);
});
