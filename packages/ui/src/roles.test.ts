import assert from "node:assert/strict";
import { test } from "node:test";
import { ROLE_COLORS, roleSlots, roleStyle } from "./roles.ts";

test("roles take the role colors in order, and the colors never repeat", () => {
  const ids = ["buyer", "seller", "venue", "cash-registry", "bond-registry", "auditor", "regulator", "buyer"];
  const slots = roleSlots(ids);
  assert.deepEqual(
    [...slots.entries()],
    [
      ["buyer", 1],
      ["seller", 2],
      ["venue", 3],
      ["cash-registry", 4],
      ["bond-registry", 5],
      ["auditor", 6],
      ["regulator", null],
    ],
  );
  assert.equal(ROLE_COLORS, 6);
});

test("a role's marks read its own color, and a role past the sixth the neutral tone", () => {
  assert.deepEqual(roleStyle(3), { "--role": "var(--st-role-3)", "--role-soft": "var(--st-role-3-soft)", "--role-border": "var(--st-role-3-border)" });
  assert.equal((roleStyle(null) as Record<string, string>)["--role"], "var(--st-tone-neutral-fg)");
});
