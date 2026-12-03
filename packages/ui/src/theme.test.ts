// Checks theme.css without a browser: the two dark blocks are the same, every light color has a dark
// value, colors are plain hex, and text and controls meet WCAG AA contrast in both themes.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("./theme.css", import.meta.url), "utf8");

/** The declarations inside the first block that opens with `opener`, read up to its closing brace. */
function block(opener: string): Map<string, string> {
  const start = css.indexOf(opener);
  assert.notEqual(start, -1, `theme.css has no block ${opener}`);
  let depth = 0;
  let end = -1;
  for (let i = start + opener.length - 1; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  assert.notEqual(end, -1, `block ${opener} is not closed`);
  const body = css.slice(start + opener.length, end).replace(/\/\*[\s\S]*?\*\//g, "");
  const entries = new Map<string, string>();
  for (const match of body.matchAll(/(--st-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (name && value) entries.set(name, value.trim().replace(/\s+/g, " "));
  }
  return entries;
}

const light = block(":root {");
const systemDark = block(':root:not([data-theme="light"]) {');
const forcedDark = block(':root[data-theme="dark"] {');

const themed = (name: string) =>
  name.startsWith("--st-color-") ||
  name.startsWith("--st-tone-") ||
  name.startsWith("--st-role-") ||
  name.startsWith("--st-shadow-") ||
  name === "--st-backdrop";
// An alias of another token, the same in both themes.
const ALIASES = new Set(["--st-shadow-raised"]);

test("the two dark blocks are identical", () => {
  assert.deepEqual([...forcedDark.entries()].sort(), [...systemDark.entries()].sort());
});

test("every light color has a dark value, and dark adds none", () => {
  const lightNames = [...light.keys()].filter((n) => themed(n) && !ALIASES.has(n)).sort();
  const darkNames = [...systemDark.keys()].sort();
  assert.deepEqual(darkNames, lightNames);
});

test("color and tone tokens are plain six-digit hex", () => {
  for (const theme of [light, systemDark]) {
    for (const [name, value] of theme) {
      if (!name.startsWith("--st-color-") && !name.startsWith("--st-tone-") && !name.startsWith("--st-role-")) continue;
      assert.match(value, /^#[0-9a-f]{6}$/, `${name} is ${value}`);
    }
  }
});

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = 4.5;
const GRAPHIC = 3;
const SURFACES = ["bg", "surface", "surface-raised", "surface-sunken", "surface-hover"].map((s) => `--st-color-${s}`);
const TONES = ["ok", "busy", "warn", "danger", "neutral", "attention", "unknown"];
const ROLES = [1, 2, 3, 4, 5, 6];

/** [foreground, background, minimum ratio] */
function pairs(): Array<[string, string, number]> {
  const list: Array<[string, string, number]> = [];
  for (const text of ["text", "text-muted", "text-faint"]) for (const s of SURFACES) list.push([`--st-color-${text}`, s, TEXT]);
  for (const s of ["--st-color-bg", "--st-color-surface", "--st-color-surface-raised", "--st-color-accent-soft"])
    list.push(["--st-color-accent-text", s, TEXT]);
  list.push(["--st-color-text", "--st-color-accent-soft", TEXT]);
  list.push(["--st-color-text", "--st-color-surface-active", TEXT]);
  for (const solid of ["accent", "accent-hover"]) list.push(["--st-color-accent-contrast", `--st-color-${solid}`, TEXT]);
  for (const kind of ["warn", "danger"]) {
    for (const solid of [`${kind}-solid`, `${kind}-solid-hover`]) list.push([`--st-color-${kind}-solid-text`, `--st-color-${solid}`, TEXT]);
  }
  for (const tone of TONES) {
    list.push([`--st-tone-${tone}-fg`, `--st-tone-${tone}-bg`, TEXT]);
    list.push([`--st-tone-${tone}-fg`, "--st-color-surface", TEXT]);
    list.push([`--st-tone-${tone}-fg`, "--st-color-bg", TEXT]);
    // Callouts set their title and body in the text colors on the tone's background.
    list.push(["--st-color-text", `--st-tone-${tone}-bg`, TEXT]);
    list.push(["--st-color-text-muted", `--st-tone-${tone}-bg`, TEXT]);
  }
  for (const s of ["--st-color-bg", "--st-color-surface", "--st-color-surface-raised"]) {
    list.push(["--st-color-focus", s, GRAPHIC]);
    list.push(["--st-color-border-control", s, GRAPHIC]);
  }
  // A role's color marks a dot, a bar, or a ring, and its name is written beside it in the text
  // colors, on the canvas, a surface, or the role's own soft fill.
  for (const role of ROLES) {
    for (const s of ["--st-color-bg", "--st-color-surface", `--st-role-${role}-soft`]) list.push([`--st-role-${role}`, s, GRAPHIC]);
    for (const text of ["text", "text-muted"]) list.push([`--st-color-${text}`, `--st-role-${role}-soft`, TEXT]);
  }
  return list;
}

for (const [label, theme] of [
  ["light", light],
  ["dark", systemDark],
] as const) {
  test(`${label}: text and controls meet WCAG AA contrast`, () => {
    const failures: string[] = [];
    for (const [fg, bg, min] of pairs()) {
      const a = theme.get(fg);
      const b = theme.get(bg);
      assert.ok(a && b, `${label} lacks ${a ? bg : fg}`);
      const ratio = contrast(a, b);
      if (ratio < min) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)} < ${min}`);
    }
    assert.deepEqual(failures, []);
  });
}
