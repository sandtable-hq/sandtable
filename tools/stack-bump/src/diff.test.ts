import assert from "node:assert/strict";
import { test } from "node:test";
import { diffLines, isText, splitLines, unifiedDiff, type Edit } from "./diff.ts";

const LABELS = { oldLabel: "a/f", newLabel: "b/f" };

function lines(count: number, prefix = "line"): string {
  return Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}\n`).join("");
}

// Applies a unified diff to `oldText`, checking every context and removed line against it.
function applyPatch(oldText: string, patch: string): string {
  const old = splitLines(oldText);
  const out: string[] = [];
  let cursor = 0;
  const patchLines = patch.split("\n").slice(2, -1);
  for (let index = 0; index < patchLines.length; index += 1) {
    const line = patchLines[index] as string;
    const next = patchLines[index + 1];
    const terminator = next === "\\ No newline at end of file" ? "" : "\n";
    const header = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@$/.exec(line);
    if (header) {
      const start = Number(header[1]);
      const count = header[2] === undefined ? 1 : Number(header[2]);
      const first = count === 0 ? start : start - 1;
      while (cursor < first) out.push(old[cursor++] as string);
      continue;
    }
    if (line === "\\ No newline at end of file") continue;
    const body = line.slice(1) + terminator;
    if (line.startsWith("+")) out.push(body);
    else {
      assert.equal(old[cursor], body, `line ${cursor + 1} of the old text`);
      if (line.startsWith(" ")) out.push(body);
      cursor += 1;
    }
  }
  while (cursor < old.length) out.push(old[cursor++] as string);
  return out.join("");
}

function editCount(edits: Edit[]): number {
  return edits.filter((edit) => edit.kind !== "equal").length;
}

// The length of the longest common subsequence, by dynamic programming, to check that the diff is
// as short as possible.
function lcs(a: readonly string[], b: readonly string[]): number {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i += 1)
    for (let j = 1; j <= b.length; j += 1)
      (table[i] as number[])[j] = a[i - 1] === b[j - 1] ? (table[i - 1]?.[j - 1] ?? 0) + 1 : Math.max(table[i - 1]?.[j] ?? 0, table[i]?.[j - 1] ?? 0);
  return table[a.length]?.[b.length] ?? 0;
}

// A small deterministic generator, so a failure can be replayed.
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

test("splitLines keeps each line's newline and a last line without one", () => {
  assert.deepEqual(splitLines(""), []);
  assert.deepEqual(splitLines("a"), ["a"]);
  assert.deepEqual(splitLines("a\n"), ["a\n"]);
  assert.deepEqual(splitLines("a\n\nb"), ["a\n", "\n", "b"]);
  assert.deepEqual(splitLines("\r\n"), ["\r\n"]);
});

test("isText accepts UTF-8 and refuses NUL bytes and invalid UTF-8", () => {
  assert.equal(isText(new TextEncoder().encode("plain text, and ünïcode\n")), true);
  assert.equal(isText(new Uint8Array()), true);
  assert.equal(isText(Uint8Array.of(0x41, 0x00, 0x42)), false);
  assert.equal(isText(Uint8Array.of(0xff, 0xfe, 0x41)), false);
});

test("equal texts have no diff", () => {
  assert.equal(unifiedDiff("a\nb\n", "a\nb\n", LABELS), "");
  assert.equal(unifiedDiff("", "", LABELS), "");
});

test("one changed line gets three lines of context on each side", () => {
  const before = lines(10);
  const after = before.replace("line 5\n", "line five\n");
  // prettier-ignore
  assert.equal(unifiedDiff(before, after, LABELS), [
    "--- a/f",
    "+++ b/f",
    "@@ -2,7 +2,7 @@",
    " line 2",
    " line 3",
    " line 4",
    "-line 5",
    "+line five",
    " line 6",
    " line 7",
    " line 8",
    "",
  ].join("\n"));
});

test("changes far apart get their own hunks, and close ones share one", () => {
  const before = lines(30);
  const far = before.replace("line 3\n", "line three\n").replace("line 25\n", "line twenty-five\n");
  const farDiff = unifiedDiff(before, far, LABELS);
  assert.deepEqual(farDiff.match(/^@@ .* @@$/gm), ["@@ -1,6 +1,6 @@", "@@ -22,7 +22,7 @@"]);
  // Six equal lines between the changes: within twice the context, so one hunk.
  const close = before.replace("line 10\n", "line ten\n").replace("line 17\n", "line seventeen\n");
  assert.deepEqual(unifiedDiff(before, close, LABELS).match(/^@@ .* @@$/gm), ["@@ -7,14 +7,14 @@"]);
  // Seven equal lines between them: two hunks.
  const apart = before.replace("line 10\n", "line ten\n").replace("line 18\n", "line eighteen\n");
  assert.deepEqual(unifiedDiff(before, apart, LABELS).match(/^@@ .* @@$/gm), ["@@ -7,7 +7,7 @@", "@@ -15,7 +15,7 @@"]);
});

test("ranges follow diff -u for empty files, single lines, and insertions", () => {
  assert.equal(unifiedDiff("", "a\nb\n", LABELS), "--- a/f\n+++ b/f\n@@ -0,0 +1,2 @@\n+a\n+b\n");
  assert.equal(unifiedDiff("a\n", "", LABELS), "--- a/f\n+++ b/f\n@@ -1 +0,0 @@\n-a\n");
  assert.equal(unifiedDiff("a\n", "b\n", LABELS), "--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n");
  assert.equal(unifiedDiff(lines(5), lines(5).replace("line 3\n", "line 3\nnew\n"), { ...LABELS, context: 0 }), "--- a/f\n+++ b/f\n@@ -3,0 +4 @@\n+new\n");
});

test("a last line without a newline is marked, and adding the newline is a change", () => {
  assert.equal(unifiedDiff("a\nb", "a\nb\n", LABELS), "--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b\n");
  assert.equal(unifiedDiff("a\n", "a\nb", LABELS), "--- a/f\n+++ b/f\n@@ -1 +1,2 @@\n a\n+b\n\\ No newline at end of file\n");
});

test("the edit script is as short as possible", () => {
  const next = random(7);
  for (let round = 0; round < 300; round += 1) {
    const a = Array.from({ length: Math.floor(next() * 12) }, () => "abcd"[Math.floor(next() * 4)] as string);
    const b = Array.from({ length: Math.floor(next() * 12) }, () => "abcd"[Math.floor(next() * 4)] as string);
    const edits = diffLines(a, b);
    assert.equal(editCount(edits), a.length + b.length - 2 * lcs(a, b), `${a.join("")} -> ${b.join("")}`);
    assert.deepEqual(
      edits.filter((edit) => edit.kind !== "insert").map((edit) => edit.line),
      a,
    );
    assert.deepEqual(
      edits.filter((edit) => edit.kind !== "delete").map((edit) => edit.line),
      b,
    );
  }
});

test("applying the diff to the old text gives the new text", () => {
  const next = random(11);
  const pick = (): string => (next() < 0.1 ? "last" : `line ${Math.floor(next() * 8)}`);
  for (let round = 0; round < 300; round += 1) {
    const make = (): string => {
      const body = Array.from({ length: Math.floor(next() * 30) }, pick).join("\n");
      return next() < 0.5 && body !== "" ? body : body === "" ? "" : `${body}\n`;
    };
    const before = make();
    const after = make();
    const patch = unifiedDiff(before, after, { ...LABELS, context: Math.floor(next() * 4) });
    assert.equal(patch === "" ? before : applyPatch(before, patch), after, JSON.stringify({ before, after }));
  }
});

test("a very different large file is still a correct diff", () => {
  const before = lines(3000, "old");
  const after = lines(3000, "new");
  const patch = unifiedDiff(before, after, LABELS);
  assert.equal(applyPatch(before, patch), after);
  assert.match(patch, /^@@ -1,3000 \+1,3000 @@$/m);
});
