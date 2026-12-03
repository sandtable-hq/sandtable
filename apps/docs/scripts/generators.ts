// The reference pages written from the code, so the docs cannot drift from it. Each generator reads
// what the code declares and returns whole pages for docs/site. `npm run docs:generate` writes them,
// and generate.test.ts fails when a page on disk differs from what its generator returns now.
//
// To add one: write a module that exports a Generator, add it to GENERATORS, add its pages to
// docs/site/nav.json, and run `npm run docs:generate`.

import { resolve } from "node:path";
import { GENERATED_MARKER } from "@sandtable/doc-pages";
import { cliReference } from "./cli-reference.ts";
import { httpReference } from "./http-reference.ts";
import { mcpReference } from "./mcp-reference.ts";
import { specReference } from "./spec-reference.ts";

export interface GeneratorContext {
  // The repository's root directory.
  root: string;
}

export interface GeneratedPage {
  // Relative to the repository's root, such as "docs/site/cli/reference.md".
  path: string;
  // The page's Markdown, without the marker line: runGenerators adds it.
  content: string;
}

export interface Generator {
  name: string;
  generate(ctx: GeneratorContext): Promise<GeneratedPage[]>;
}

export const GENERATORS: readonly Generator[] = [cliReference, httpReference, specReference, mcpReference];

export const REPO_ROOT = resolve(import.meta.dirname, "../../..");

/** Runs every generator and returns its pages, each starting with the marker that says not to edit it. */
export async function runGenerators(ctx: GeneratorContext = { root: REPO_ROOT }, generators: readonly Generator[] = GENERATORS): Promise<GeneratedPage[]> {
  const pages: GeneratedPage[] = [];
  const seen = new Set<string>();
  for (const generator of generators) {
    for (const page of await generator.generate(ctx)) {
      if (seen.has(page.path)) throw new Error(`two generators write ${page.path}`);
      seen.add(page.path);
      pages.push({ path: page.path, content: `${GENERATED_MARKER}\n\n${page.content}` });
    }
  }
  return pages;
}
