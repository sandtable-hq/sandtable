// Search over the site: page titles, headings, and text. The index has one entry per page for its
// title and the text before its first section, and one per section (a level-2 or level-3 heading
// with the text under it). Pure.

import { blockText, inlineText, type Block } from "@sandtable/markdown";
import type { Page } from "./site.ts";

export interface SearchEntry {
  page: string;
  pageTitle: string;
  section: string;
  // The heading the entry is under, and its anchor. Null for the top of the page.
  heading: string | null;
  anchor: string | null;
  text: string;
  // Position in reading order, to break ties.
  rank: number;
}

export interface SearchResult {
  entry: SearchEntry;
  score: number;
  // Text around the first match, cut at word boundaries. Empty when only a title matched.
  snippet: { before: string; match: string; after: string } | null;
}

/** One entry for the top of each page, and one for each level-2 and level-3 section. */
export function buildIndex(pages: readonly Page[]): SearchEntry[] {
  const entries: SearchEntry[] = [];
  for (const page of pages) {
    let heading: { text: string; id: string } | null = null;
    let body: Block[] = [];
    const close = (): void => {
      entries.push({
        page: page.id,
        pageTitle: page.title,
        section: page.section,
        heading: heading?.text ?? null,
        anchor: heading?.id ?? null,
        text: blockText(body),
        rank: entries.length,
      });
      body = [];
    };
    for (const block of page.doc.blocks) {
      if (block.type === "heading" && block.level === 1) continue;
      if (block.type === "heading" && (block.level === 2 || block.level === 3)) {
        close();
        heading = { text: inlineText(block.children), id: block.id };
        continue;
      }
      body.push(block);
    }
    close();
  }
  return entries;
}

/** The words of a query: lowercase, split at spaces. */
export function terms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.trim())
    .filter((term) => term !== "");
}

function count(haystack: string, needle: string): number {
  let found = 0;
  let at = haystack.indexOf(needle);
  while (at !== -1 && found < 5) {
    found++;
    at = haystack.indexOf(needle, at + needle.length);
  }
  return found;
}

// A term that starts a word counts more than one inside a word.
function startsWord(haystack: string, needle: string): boolean {
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(haystack[at - 1] ?? "")) return true;
    at = haystack.indexOf(needle, at + 1);
  }
  return false;
}

function snippetOf(text: string, words: string[], radius = 60): SearchResult["snippet"] {
  const lower = text.toLowerCase();
  let at = -1;
  let length = 0;
  for (const word of words) {
    const found = lower.indexOf(word);
    if (found !== -1 && (at === -1 || found < at)) {
      at = found;
      length = word.length;
    }
  }
  if (at === -1) return null;
  let start = Math.max(0, at - radius);
  let end = Math.min(text.length, at + length + radius * 2);
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space !== -1 && space < at) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space > at + length) end = space;
  }
  return {
    before: `${start > 0 ? "…" : ""}${text.slice(start, at)}`,
    match: text.slice(at, at + length),
    after: `${text.slice(at + length, end)}${end < text.length ? "…" : ""}`,
  };
}

/**
 * The entries that contain every word of the query, best first. A word in the page title counts
 * most, then in the heading, then in the text.
 */
export function search(index: readonly SearchEntry[], query: string, limit = 12): SearchResult[] {
  const words = terms(query);
  if (words.length === 0) return [];
  const results: SearchResult[] = [];
  for (const entry of index) {
    const title = entry.pageTitle.toLowerCase();
    const heading = (entry.heading ?? "").toLowerCase();
    const text = entry.text.toLowerCase();
    let score = 0;
    let all = true;
    for (const word of words) {
      const inTitle = title.includes(word);
      const inHeading = heading.includes(word);
      const inText = count(text, word);
      if (!inTitle && !inHeading && inText === 0) {
        all = false;
        break;
      }
      // Title words count for the page's top entry, so a page does not fill the list with its sections.
      if (inTitle) score += entry.heading === null ? 10 + (startsWord(title, word) ? 3 : 0) : 2;
      if (inHeading) score += 8 + (startsWord(heading, word) ? 3 : 0);
      score += Math.min(inText, 3) + (inText > 0 && startsWord(text, word) ? 1 : 0);
    }
    if (!all) continue;
    if (title === words.join(" ") || heading === words.join(" ")) score += 10;
    results.push({ entry, score, snippet: snippetOf(entry.text, words) });
  }
  results.sort((a, b) => b.score - a.score || a.entry.rank - b.entry.rank);
  return results.slice(0, limit);
}
