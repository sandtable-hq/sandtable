# @sandtable/docs

The user documentation site. It renders the Markdown pages in `docs/site` with a small Vite and React app, and generates the reference pages there from the code.

```sh
npm run docs                     # the dev server at http://127.0.0.1:5180, from the repository's root
npm run build -w apps/docs       # a static site in apps/docs/dist
npm run docs:generate            # rewrite the generated reference pages
```

The built site is plain files: routes live in the URL's hash, asset paths are relative, and the script is a classic script rather than a module, so it works from any static host, at any path, and from `file://`.

## How it is built

| Path | Holds |
| --- | --- |
| `src/markdown.ts` | The Markdown parser for the subset the pages use. It returns a tree; React renders it, so HTML in a page is never interpreted |
| `src/site.ts`, `src/links.ts` | The site from `nav.json` and the pages, links between pages, hash routes, and the checks the tests run |
| `src/search.ts` | The search index over titles, headings, and text, and its ranking |
| `src/code.ts` | What a code block's label says and its copy button copies |
| `src/components/` | The layout, the page, "On this page", and the search dialog, on the UI kit's tokens and components |
| `src/content.ts` | The pages and `nav.json`, bundled at build time with `import.meta.glob` |
| `scripts/generators.ts` | The list of generators. Each returns whole pages for `docs/site` |
| `scripts/cli-reference.ts`, `http-reference.ts`, `spec-reference.ts` | The command reference, the route reference, and the `sandtable.json` field reference |
| `scripts/descriptions.ts` | Words the code does not carry at run time: route, topic, error code, and spec field descriptions |

The modules in `src` that the tests import are pure TypeScript that Node runs directly. `tsconfig.json` checks the app with browser types; `tsconfig.node.json` checks the scripts, the tests, and `vite.config.ts` with Node types. The root `npm run typecheck` runs both.

## Tests

```sh
node --test apps/docs/src/*.test.ts apps/docs/scripts/*.test.ts   # or the root npm test
```

`src/site.test.ts` checks every page in `docs/site` against `nav.json` and every link and anchor between pages. `scripts/generate.test.ts` fails when a generated page differs from what its generator writes now. The others cover the Markdown parser, links and routes, search, and code blocks.

`docs/site/contributing/docs.md` is the guide for writing pages.
