import assert from "node:assert/strict";
import { test } from "node:test";
import { applyThemePreference, loadThemePreference, parseThemePreference, saveThemePreference } from "./theme.ts";

test("anything but light or dark follows the system", () => {
  assert.equal(parseThemePreference("dark"), "dark");
  assert.equal(parseThemePreference("light"), "light");
  assert.equal(parseThemePreference("blue"), "system");
  assert.equal(parseThemePreference(null), "system");
});

test("the preference survives storage that throws", () => {
  const throwing = {
    getItem(): string | null {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
  };
  assert.equal(loadThemePreference(throwing), "system");
  assert.doesNotThrow(() => saveThemePreference(throwing, "dark"));
  assert.equal(loadThemePreference(null), "system");
});

test("the root element carries the choice, or nothing for the system", () => {
  const attributes = new Map<string, string>();
  const root = {
    setAttribute: (n: string, v: string) => void attributes.set(n, v),
    removeAttribute: (n: string) => void attributes.delete(n),
  };
  applyThemePreference(root, "dark");
  assert.equal(attributes.get("data-theme"), "dark");
  applyThemePreference(root, "system");
  assert.equal(attributes.has("data-theme"), false);
});
