# @sandtable/doc-pages

Sandtable's documentation as data: `docs/site/nav.json` and the pages it lists, each parsed by `@sandtable/markdown`, the links between pages, and search. The docs site (`apps/docs`) renders it in the browser, from files Vite bundles. The MCP server (`apps/mcp`) serves it to agents through `docs_search` and `docs_read`, from the files on disk.

Pure TypeScript with no Node or browser imports.

| Export | Does |
| --- | --- |
| `parseNav(value)` | Checks the shape of `nav.json` |
| `buildSite(nav, files)` | The site from the navigation and the pages keyed by their path under `docs/site`, with the problems found: a page the navigation lists without a file, or a file it does not list |
| `brokenLinks(site)` | Every link that does not lead to a page and heading of the site |
| `neighbors(site, id)` | The pages before and after a page, in reading order |
| `resolveLink(from, href)`, `pageIdOf(path)` | Where a link written on a page goes, and the id of a page's file |
| `pageHref(page, anchor)`, `parseHash(hash)` | The site's hash routes, `#/concepts/plans#approvals` |
| `buildIndex(pages)`, `search(index, query, limit)`, `terms(query)` | The search index, one entry for the top of each page and one per level-2 and level-3 section, and its ranking: a word in the title counts most, then in the heading, then in the text |
| `GENERATED_MARKER` | The first line of every page `npm run docs:generate` writes |

## Tests

```sh
node --test packages/doc-pages/test/*.test.ts   # or the root npm test
```

`apps/docs/src/site.test.ts` checks the real pages: every page listed and titled, and no broken link.
