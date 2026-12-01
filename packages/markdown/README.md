# @sandtable/markdown

The Markdown parser that the docs site (`apps/docs`) and the guide panel (`features/apps`) share. It turns text into a tree of blocks and inlines, and the UI kit's `Markdown` component renders that tree with React, which escapes every string. HTML in a document is never interpreted: a tag is text, and an HTML comment is dropped.

Pure TypeScript with no Node or browser imports, so it runs in the browser, in the daemon, and in the CLI.

## Use

```ts
import { parseMarkdown, splitSections, linksOf } from "@sandtable/markdown";

const doc = parseMarkdown(source, { schemes: ["sandtable:"] });
doc.title; // the first level-1 heading
doc.headings; // every heading with its GitHub-style anchor
const { before, sections } = splitSections(doc.blocks, 2); // the text before the first ##, and one section per ##
linksOf(doc.blocks); // every link target, for checks
```

| Export | Does |
| --- | --- |
| `parseMarkdown(source, { schemes })` | The tree, the title, and the headings. Headings get unique anchors as GitHub makes them |
| `parseInlines`, `inlineText`, `blockText`, `slugify` | Inline markup alone, the plain text of inlines or blocks, and an anchor |
| `isSafeHref(href, schemes)` | Whether a link target stays a link: a relative path, an anchor, `http`, `https`, `mailto`, or one of `schemes`. Anything else, such as `javascript:`, is kept as text |
| `splitSections(blocks, level)` | The blocks before the first heading of a level, and one section per heading of it |
| `linksOf(blocks)` | Every link target, in order |
| `languageLabel(lang)`, `copyText(lang, value)` | What a code block shows above its text, and what its copy button copies: for a shell example, the commands without comments or a leading `$ ` |

The subset: ATX headings (`#` to `####`), paragraphs, `**bold**`, `*italic*` and `_italic_`, `` `code` ``, `[links](target)`, ordered and unordered lists nested by indentation, fenced code blocks with a language, pipe tables with alignment, blockquotes, callouts (a blockquote that starts with **Note**, **Tip**, **Warning**, or **Danger**), thematic breaks, and backslash escapes.

A link with a scheme the reader does not allow is not a link. The docs site allows none beyond the safe three; the guide panel allows `sandtable:`, which it turns into a Sandtable screen or an app's address, never into an href the browser follows by itself.

## Tests

```sh
npm test -w packages/markdown
```
