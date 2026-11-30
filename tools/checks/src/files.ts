import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface Violation {
  // Repository-relative path with forward slashes.
  file: string;
  // 1-based line.
  line: number;
  rule: string;
  message: string;
}

export interface CheckResult {
  violations: Violation[];
  // One line saying what was checked, for example "12 package.json files".
  summary: string;
}

export function formatViolation(violation: Violation): string {
  return `${violation.file}:${violation.line}: [${violation.rule}] ${violation.message}`;
}

export function byLocation(a: Violation, b: Violation): number {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line;
}

// Directory names listed as "name/" in the root .gitignore are skipped at any depth, as git does.
async function ignoredDirectoryNames(root: string): Promise<Set<string>> {
  const names = new Set(["node_modules"]);
  let text: string;
  try {
    text = await readFile(join(root, ".gitignore"), "utf8");
  } catch {
    return names;
  }
  for (const line of text.split("\n")) {
    const match = /^([\w.-]+)\/\s*$/.exec(line.trim());
    if (match?.[1]) names.add(match[1]);
  }
  return names;
}

// Every file in the repository, as sorted repository-relative paths with forward slashes. Skips
// node_modules, directories whose name starts with a dot (.git, .github, .claude and its worktrees),
// and directories the root .gitignore names. Symbolic links are not followed.
export async function listFiles(root: string): Promise<string[]> {
  const ignored = await ignoredDirectoryNames(root);
  const files: string[] = [];
  const walk = async (relative: string): Promise<void> => {
    const entries = await readdir(relative ? join(root, relative) : root, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && !ignored.has(entry.name)) await walk(path);
      } else if (entry.isFile()) {
        files.push(path);
      }
    }
  };
  await walk("");
  return files;
}

// 1-based line of the first line at or after `fromLine` that matches.
export function lineMatching(text: string, pattern: RegExp, fromLine = 1): number | undefined {
  const lines = text.split("\n");
  for (let index = Math.max(fromLine - 1, 0); index < lines.length; index++) {
    if (pattern.test(lines[index]!)) return index + 1;
  }
  return undefined;
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
