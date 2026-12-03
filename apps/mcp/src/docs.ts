// The documentation as tools. docs_search and docs_read serve docs/site, the pages of the Sandtable
// this server runs from (packages/install docsPages), so an agent can look up how Sandtable works and
// how its files are written instead of guessing. They read files only: no daemon is asked, so they
// answer before a network exists too.

import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import {
  buildIndex,
  buildSite,
  GENERATED_MARKER,
  pageIdOf,
  parseNav,
  resolveLink,
  search,
  type SearchEntry,
  type SearchResult,
  type Site,
} from "@sandtable/doc-pages";
import { ArgumentError, coreTool, READ, type Tool } from "./tools.ts";

export interface DocsLibrary {
  site: Site;
  index: SearchEntry[];
  // Each page's Markdown, by page id.
  sources: ReadonlyMap<string, string>;
}

async function markdownFiles(dir: string, under = dir): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(under, { withFileTypes: true })) {
    const path = join(under, entry.name);
    if (entry.isDirectory()) found.push(...(await markdownFiles(dir, path)));
    else if (entry.isFile() && entry.name.endsWith(".md")) found.push(relative(dir, path).split(sep).join("/"));
  }
  return found;
}

/** Reads nav.json and every page under `dir`, as the docs site builds them. */
export async function loadDocs(dir: string): Promise<DocsLibrary> {
  const nav = parseNav(JSON.parse(await readFile(join(dir, "nav.json"), "utf8")));
  const files: Record<string, string> = {};
  for (const path of await markdownFiles(dir)) files[path] = await readFile(join(dir, path), "utf8");
  const { site } = buildSite(nav, files);
  return { site, index: buildIndex(site.order), sources: new Map(Object.entries(files).map(([path, text]) => [pageIdOf(path), text])) };
}

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,4})\s+\S/;

// A link to another page, `../concepts/spec.md#seed`, as the page and section docs_read takes:
// `concepts/spec#seed`. Links elsewhere stay as they are.
function rewriteLinks(page: string, line: string): string {
  return line.replace(/\]\(([^)\s]+)\)/g, (whole, href: string) => {
    const target = resolveLink(page, href);
    if (target.kind !== "page") return whole;
    return `](${target.page}${target.anchor === null ? "" : `#${target.anchor}`})`;
  });
}

// A page's Markdown for an agent: without the generated pages' marker, with links between pages
// rewritten, and, given a section, only that heading and what is under it up to the next heading of
// the same or a higher level. Headings in code blocks are not headings.
export function pageText(library: DocsLibrary, page: string, section?: string): string {
  const found = library.site.byId.get(page);
  const source = library.sources.get(page);
  if (found === undefined || source === undefined)
    throw new ArgumentError(`There is no page ${page}. Call docs_read without a page for the list of pages, or docs_search to find one.`);
  const lines = source.split("\n").filter((line) => line.trim() !== GENERATED_MARKER);
  let fenced = false;
  let heading = 0;
  let start = section === undefined ? 0 : -1;
  let level = 0;
  let end = lines.length;
  const out: string[] = [];
  lines.forEach((line, index) => {
    if (FENCE.test(line)) fenced = !fenced;
    const match = fenced ? null : HEADING.exec(line);
    if (match !== null && section !== undefined) {
      const info = found.doc.headings[heading];
      const depth = match[1]?.length ?? 0;
      if (start === -1 && info?.id === section) {
        start = index;
        level = depth;
      } else if (start !== -1 && end === lines.length && depth <= level) end = index;
      heading += 1;
    }
    out.push(fenced || FENCE.test(line) ? line : rewriteLinks(page, line));
  });
  if (start === -1) {
    const ids = found.doc.headings.filter((item) => item.level === 2 || item.level === 3).map((item) => item.id);
    throw new ArgumentError(`The page ${page} has no section ${section}. Its sections: ${ids.join(", ") || "none"}.`);
  }
  const header =
    section === undefined
      ? `Page ${page}: ${found.title}. A link to another page is written as its page and section, such as concepts/spec#seed, which docs_read takes.`
      : `Page ${page}: ${found.title}, section ${section}.`;
  return `${header}\n\n${out.slice(start, end).join("\n").trim()}\n`;
}

// The pages by section, for an agent to choose from.
export function contents(library: DocsLibrary): string {
  const lines = [`Sandtable's documentation, ${library.site.order.length} pages. Read one with docs_read and its page, or search them with docs_search.`];
  for (const section of library.site.sections) {
    lines.push("", section.title);
    for (const page of section.pages) lines.push(`- ${page.id}: ${page.title}`);
  }
  return lines.join("\n");
}

function snippetOf(result: SearchResult): string {
  if (result.snippet === null) return "";
  const { before, match, after } = result.snippet;
  return `${before}${match}${after}`.replace(/\s+/g, " ").trim();
}

function where(entry: SearchEntry): string {
  return entry.anchor === null ? `page: ${entry.page}` : `page: ${entry.page}, section: ${entry.anchor}`;
}

// Words a question is made of that say nothing about what it asks, left out when no section holds
// every word.
const FILLER = new Set(
  "a an and are can do does for from get how i in into is it its me my of on or should that the this to use what when where which with you your".split(" "),
);

// The sections that hold every word of the query, best first. When none holds every word, the
// sections that hold the most of its telling words, so a question asked in a sentence still finds
// something.
export function searchText(library: DocsLibrary, query: string, limit: number): string {
  // A generated reference, such as the CLI's help listing, holds most words somewhere, so its sections
  // count half: they still come first when their title or heading matches.
  const generated = new Set(library.site.order.filter((page) => page.generated).map((page) => page.id));
  const weight = (entry: SearchEntry): number => (generated.has(entry.page) ? 0.5 : 1);
  let results = search(library.index, query, library.index.length)
    .map((result) => ({ ...result, score: result.score * weight(result.entry) }))
    .sort((a, b) => b.score - a.score || a.entry.rank - b.entry.rank)
    .slice(0, limit);
  let some = false;
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9.-]+/)
    .filter((word) => word.length > 1 && !FILLER.has(word));
  if (results.length === 0 && words.length > 0) {
    const scores = new Map<SearchEntry, { result: SearchResult; words: number; score: number }>();
    for (const word of words)
      for (const result of search(library.index, word, library.index.length)) {
        const known = scores.get(result.entry) ?? { result, words: 0, score: 0 };
        scores.set(result.entry, { result: known.result, words: known.words + 1, score: known.score + result.score * weight(result.entry) });
      }
    results = [...scores.values()]
      // A word in a title or heading counts most (doc-pages search), and every word found adds to it,
      // so a long reference that holds many words in passing does not outrank the section about them.
      .sort((a, b) => b.score * b.words - a.score * a.words || a.result.entry.rank - b.result.entry.rank)
      .slice(0, limit)
      .map((item) => item.result);
    some = results.length > 0;
  }
  if (results.length === 0) return `Nothing in the documentation matches "${query}". Try other words, or call docs_read without a page for the list of pages.`;
  const lines = [
    some
      ? `No section has every word of "${query}". These have the most of them. Read one with docs_read and its page and section.`
      : `${results.length} ${results.length === 1 ? "section matches" : "sections match"} "${query}". Read one with docs_read and its page and section.`,
  ];
  results.forEach((result, index) => {
    const { entry } = result;
    lines.push("", `${index + 1}. ${entry.pageTitle}${entry.heading === null ? "" : ` > ${entry.heading}`} (${where(entry)})`);
    const snippet = snippetOf(result);
    if (snippet !== "") lines.push(`   ${snippet}`);
  });
  return lines.join("\n");
}

// The two tools. The library is read the first time one is called, and again after a failed read.
export function docsTools(load: () => Promise<DocsLibrary>): Tool[] {
  let library: Promise<DocsLibrary> | null = null;
  const read = async (): Promise<DocsLibrary> => {
    library ??= load().catch((error: unknown) => {
      library = null;
      throw new ArgumentError(`Sandtable's documentation could not be read: ${error instanceof Error ? error.message : String(error)}`);
    });
    return library;
  };
  return [
    coreTool(
      {
        name: "docs_search",
        title: "Search the documentation",
        description:
          "Search Sandtable's documentation, for the version this server runs: how to write sandtable.json and app specs, how plans, seeding, apps, and each screen work, and what to do when something fails. Answers the best sections with their page and section for docs_read. Look things up here before guessing a file's format or a workflow.",
        access: "read",
        annotations: READ,
        input: z.strictObject({
          query: z.string().trim().min(1).describe("Words to look for, such as alsoOn threshold, or app spec dars"),
          limit: z.number().int().min(1).max(20).optional().describe("How many sections to answer. Default 8"),
        }),
      },
      async ({ query, limit }) => ({ text: searchText(await read(), query, limit ?? 8) }),
    ),
    coreTool(
      {
        name: "docs_read",
        title: "Read the documentation",
        description:
          "Read a page of Sandtable's documentation as Markdown, or one section of it. Without a page, lists every page. reference/spec-fields and reference/app-spec-fields describe every field of sandtable.json and of an app spec; concepts/spec, concepts/seed, and concepts/plans explain them.",
        access: "read",
        annotations: READ,
        input: z.strictObject({
          page: z
            .string()
            .regex(/^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/, "a page is a path such as concepts/spec")
            .optional()
            .describe("The page, such as concepts/spec. Without it, the list of pages"),
          section: z.string().min(1).optional().describe("A section's anchor on the page, such as seed, as docs_search and the page's links give it"),
        }),
      },
      async ({ page, section }) => {
        const docs = await read();
        if (page === undefined) {
          if (section !== undefined) throw new ArgumentError("A section needs its page.");
          return { text: contents(docs) };
        }
        return { text: pageText(docs, page, section) };
      },
    ),
  ];
}
