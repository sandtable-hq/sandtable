# Keeping the docs current

These pages are Sandtable's user documentation. They live in the repository next to the code and change with it. Every change that adds or changes something a user can see, such as a command, a route, a screen, a spec field, a flag, or a tool, updates the matching page in the same change.

## Where the pages are

```text
docs/site/
  nav.json              the sections, and the order of their pages
  start/overview.md     one Markdown file per page, in a folder per section
  concepts/plans.md
  ...
apps/docs/              the site that renders them: a small Vite and React app
packages/markdown/      the Markdown parser the site shares with the UI kit
```

- **A page's title** is its first `#` heading.
- **`nav.json`** lists every page by its path without `.md`, such as `concepts/plans`. A page that is not in `nav.json`, or an entry without a page, fails the tests.
- **Links between pages** are relative paths to their files, with an anchor when they point at a heading, such as `[approving](../concepts/plans.md#approving)`, and they work on GitHub too. An anchor is the heading in lowercase, without punctuation, with hyphens for spaces. A link to a page or heading that does not exist fails the tests.

## Read and build the site

```sh
npm run docs                    # the site at http://127.0.0.1:5180, reloading as you edit
npm run build -w apps/docs      # a static site in apps/docs/dist
```

The built site is plain files, with each page's address in the URL's hash, so it works from any static web server, at any path, and when you open `apps/docs/dist/index.html` from disk.

## What Markdown the site reads

The site renders its own subset of Markdown, written for these pages, with the parser in `packages/markdown` and the UI kit's `Markdown` component.

- Headings from `#` to `####`. Headings from `##` down get an anchor and appear in "On this page".
- Paragraphs, `**bold**`, `*italic*`, `` `code` ``, and `[links](page.md)`.
- Ordered and unordered lists, nested by indentation, with code blocks inside items.
- Fenced code blocks with a language, such as `sh`, `json`, or `text`. Each has a copy button, and a shell block copies its commands without their comments.
- Pipe tables.
- Callouts, which are quotes that start with **Note**, **Tip**, **Warning**, or **Danger**:

  ```text
  > **Warning** Removing a validator deletes its databases.
  ```

The site never renders HTML, so a tag shows as text. It drops HTML comments, which lets a page carry a note for its editors.

## Pages generated from the code

Four pages are written from the code by `npm run docs:generate`, and say so in their first line:

| Page | From |
| --- | --- |
| `cli/reference.md` | The CLI's command table: `CORE_COMMANDS` in `apps/cli/src/commands.ts` and each feature's `cliCommands` |
| `api/routes.md` | `coreRoutes` in `packages/model`, each feature's route declarations, the event topics, and the error codes |
| `reference/spec-fields.md` | The spec's schema in `packages/model/src/spec.ts` |
| `agents/tools.md` | The tools the MCP server builds: its core tools in `apps/mcp/src/tools.ts` and one per feature CLI command |

Do not edit them. Change the code, then run:

```sh
npm run docs:generate
```

`npm test` fails when a generated page differs from what its generator writes now, and says to run it.

The code does not carry every description the generated pages need. A route that no single feature command describes, every event topic, every error code, and every spec field need a description in `apps/docs/scripts/descriptions.ts`. When one is missing, the generator stops and names it, and it also names anything that is described but no longer exists.

To add a generated page, write a module in `apps/docs/scripts` that exports a `Generator`, add it to `GENERATORS` in `scripts/generators.ts`, add its page to `nav.json`, and run `npm run docs:generate`.

## Tests

| Test | Checks |
| --- | --- |
| `apps/docs/src/site.test.ts` | Every page in `nav.json` exists and has a title, every page is in `nav.json`, and every link and anchor between pages resolves |
| `apps/docs/scripts/generate.test.ts` | Every generated page matches the code |
| `packages/markdown/src/markdown.test.ts`, `code.test.ts` | The Markdown subset, that HTML is never rendered, and code blocks |
| `apps/docs/src/search.test.ts`, `links.test.ts` | Search, and links and routes |

They run with the root `npm test`.

## How to write a page

- Write for a person using Sandtable, in the second person, in short, plain sentences.
- Say what is there. Check every claim against the code, and say "planned" for what is not built.
- Lead with what the reader can do, then how, then the details.
- Use a table for facts that line up, and a code block for anything to type.
- Say what an action interrupts or loses, as Sandtable does.
