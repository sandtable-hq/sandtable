# @sandtable/docs

The user documentation site. It renders the Markdown pages in `docs/site` with a small Vite and React app, and generates the reference pages there from the code. Pages are parsed by `@sandtable/markdown` (`packages/markdown`) and drawn by the UI kit's `Markdown` component, so HTML in a page is never interpreted.

```sh
npm run docs                     # the dev server at http://127.0.0.1:5180, from the repository's root
npm run build -w apps/docs       # a static site in apps/docs/dist
npm run docs:generate            # rewrite the generated reference pages
```

The built site is plain files: routes live in the URL's hash, asset paths are relative, and the script is a classic script rather than a module, so it works from any static host, at any path, and from `file://`. `.github/workflows/docs.yml` builds it and deploys it to GitHub Pages, at https://sandtable-hq.github.io/sandtable/, whenever a release tag is pushed.

## How it is built

| Path | Holds |
| --- | --- |
| `packages/doc-pages` | The site from `nav.json` and the pages, links between pages, hash routes, the checks the tests run, and search. Shared with the MCP server's documentation tools |
| `src/components/` | The layout, the page, "On this page", and the search dialog, on the UI kit's tokens and components. A page's text is the kit's `Markdown`, with the site's own classes, heading anchors, and links |
| `src/content.ts` | The pages and `nav.json`, bundled at build time with `import.meta.glob` |
| `scripts/generators.ts` | The list of generators. Each returns whole pages for `docs/site` |
| `scripts/cli-reference.ts`, `http-reference.ts`, `spec-reference.ts` | The command reference, the route reference, and the `sandtable.json` field reference |
| `scripts/descriptions.ts` | Words the code does not carry at run time: route, topic, error code, and spec field descriptions |

The modules in `src` that the tests import are pure TypeScript that Node runs directly. `tsconfig.json` checks the app with browser types; `tsconfig.node.json` checks the scripts, the tests, and `vite.config.ts` with Node types. The root `npm run typecheck` runs both.

## Tests

```sh
node --test apps/docs/src/*.test.ts apps/docs/scripts/*.test.ts   # or the root npm test
```

`src/site.test.ts` checks every page in `docs/site` against `nav.json` and every link and anchor between pages. `scripts/generate.test.ts` fails when a generated page differs from what its generator writes now. The others cover links and routes, and search. The Markdown parser and code blocks have their tests in `packages/markdown`.

`docs/site/contributing/docs.md` is the guide for writing pages.
