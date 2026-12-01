// A line diff in unified format, for the review report. Myers' algorithm (1986) on lines, after the
// common prefix and suffix are set aside, with hunks of three lines of context as `diff -u` prints
// them. Each line keeps its terminator, so a last line without a newline differs from the same line
// with one, and the output marks it with "\ No newline at end of file".

export type EditKind = "equal" | "delete" | "insert";

export interface Edit {
  kind: EditKind;
  // The line with its terminator, if it has one.
  line: string;
}

export interface UnifiedDiffOptions {
  // The labels on the `---` and `+++` lines.
  oldLabel: string;
  newLabel: string;
  // Lines of context around each change. Default 3.
  context?: number;
}

// Past this many edits the diff stops searching for the shortest script and replaces the middle of
// the file as a whole. The search keeps O(D^2) numbers for D edits, so this bounds its memory.
const MAX_EDITS = 2000;

// Splits text into lines, each with its "\n". The last line has none when the text does not end
// with one. Empty text has no lines.
export function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

// Whether bytes read as text: valid UTF-8 with no NUL byte.
export function isText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

// The shortest edit script from `a` to `b`, or one with every middle line replaced when it would
// take more than MAX_EDITS edits.
export function diffLines(a: readonly string[], b: readonly string[]): Edit[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const equal = (line: string): Edit => ({ kind: "equal", line });
  return [...a.slice(0, start).map(equal), ...middle(a.slice(start, endA), b.slice(start, endB)), ...a.slice(endA).map(equal)];
}

function middle(a: readonly string[], b: readonly string[]): Edit[] {
  const n = a.length;
  const m = b.length;
  const deleteAll = (): Edit[] => a.map((line) => ({ kind: "delete", line }));
  const insertAll = (): Edit[] => b.map((line) => ({ kind: "insert", line }));
  if (n === 0 || m === 0) return [...deleteAll(), ...insertAll()];

  // v[k + offset] is the furthest x reached on diagonal k = x - y. trace[d] holds diagonals -d..d
  // of v as they were before step d, which is all the backtrack reads.
  const max = Math.min(n + m, MAX_EDITS);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  search: for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && at(v, offset + k - 1) < at(v, offset + k + 1)) ? at(v, offset + k + 1) : at(v, offset + k - 1) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break search;
      }
    }
  }
  if (found < 0) return [...deleteAll(), ...insertAll()];

  const edits: Edit[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    const before = trace[d] as Int32Array;
    const k = x - y;
    const down = k === -d || (k !== d && at(before, k - 1 + d) < at(before, k + 1 + d));
    const previousK = down ? k + 1 : k - 1;
    const previousX = at(before, previousK + d);
    const previousY = previousX - previousK;
    while (x > previousX && y > previousY) {
      x -= 1;
      y -= 1;
      edits.push({ kind: "equal", line: a[x] as string });
    }
    if (down) {
      y -= 1;
      edits.push({ kind: "insert", line: b[y] as string });
    } else {
      x -= 1;
      edits.push({ kind: "delete", line: a[x] as string });
    }
  }
  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    edits.push({ kind: "equal", line: a[x] as string });
  }
  return edits.reverse();
}

function at(values: Int32Array, index: number): number {
  return values[index] ?? 0;
}

// A unified diff from `oldText` to `newText`, or "" when they are equal.
export function unifiedDiff(oldText: string, newText: string, options: UnifiedDiffOptions): string {
  if (oldText === newText) return "";
  const context = options.context ?? 3;
  const edits = diffLines(splitLines(oldText), splitLines(newText));

  // Where each edit sits in the old and the new file, counted in lines from 0.
  const oldAt: number[] = [];
  const newAt: number[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const edit of edits) {
    oldAt.push(oldLine);
    newAt.push(newLine);
    if (edit.kind !== "insert") oldLine += 1;
    if (edit.kind !== "delete") newLine += 1;
  }

  let out = `--- ${options.oldLabel}\n+++ ${options.newLabel}\n`;
  let index = 0;
  while (index < edits.length) {
    if (edits[index]?.kind === "equal") {
      index += 1;
      continue;
    }
    // A hunk runs from `context` lines before its first change to `context` lines after its last.
    // Changes separated by at most twice the context share a hunk.
    const start = Math.max(0, index - context);
    let end = index;
    let scan = index;
    while (scan < edits.length) {
      if (edits[scan]?.kind !== "equal") {
        scan += 1;
        end = scan;
        continue;
      }
      let after = scan;
      while (after < edits.length && edits[after]?.kind === "equal") after += 1;
      if (after < edits.length && after - scan <= 2 * context) {
        scan = after;
        continue;
      }
      break;
    }
    const stop = Math.min(edits.length, end + context);
    const hunk = edits.slice(start, stop);
    const oldCount = hunk.filter((edit) => edit.kind !== "insert").length;
    const newCount = hunk.filter((edit) => edit.kind !== "delete").length;
    out += `@@ -${range(oldAt[start] ?? 0, oldCount)} +${range(newAt[start] ?? 0, newCount)} @@\n`;
    for (const edit of hunk) {
      const sign = edit.kind === "equal" ? " " : edit.kind === "delete" ? "-" : "+";
      out += edit.line.endsWith("\n") ? `${sign}${edit.line}` : `${sign}${edit.line}\n\\ No newline at end of file\n`;
    }
    index = stop;
  }
  return out;
}

// A hunk's range as `diff -u` writes it: the first line counted from 1 and the number of lines, the
// number left out when it is 1, and an empty range named by the line before it.
function range(start: number, count: number): string {
  if (count === 0) return `${start},0`;
  if (count === 1) return `${start + 1}`;
  return `${start + 1},${count}`;
}
