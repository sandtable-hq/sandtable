// @sandtable/doc-pages: Sandtable's documentation as data. Pure, with no Node or browser imports: the
// docs site (apps/docs) builds it from files bundled by Vite, and the MCP server (apps/mcp) from the
// files on disk.

export { brokenLinks, buildSite, GENERATED_MARKER, GENERATED_NOTE, neighbors, parseNav, SITE_DIR } from "./site.ts";
export type { Nav, NavSection, Page, Site } from "./site.ts";
export { pageHref, pageIdOf, parseHash, resolveLink } from "./links.ts";
export type { LinkTarget } from "./links.ts";
export { buildIndex, search, terms } from "./search.ts";
export type { SearchEntry, SearchResult } from "./search.ts";
