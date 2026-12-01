import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";

export const ALLOWLIST = JSON.stringify({
  runtime: [{ name: "react" }, { name: "zod" }, { name: "@grpc/grpc-js" }],
  development: [{ name: "typescript" }, { name: "eslint" }],
});

// Writes a small repository into a fresh temporary directory, removed when the test ends.
// Keys are repository-relative paths, values are file contents.
export async function tree(t: TestContext, files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "sandtable-checks-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

export function manifest(fields: Record<string, unknown>): string {
  return JSON.stringify(fields, null, 2) + "\n";
}
