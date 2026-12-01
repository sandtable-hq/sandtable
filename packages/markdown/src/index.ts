// @sandtable/markdown: the Markdown parser the docs site and the guide panel share, and what a code
// block shows. Pure TypeScript with no Node or browser imports. The UI kit's `Markdown` renders the
// tree it returns.

export { blockText, CALLOUT_KINDS, inlineText, isSafeHref, linksOf, parseInlines, parseMarkdown, slugify, splitSections } from "./markdown.ts";
export type { Align, Block, CalloutKind, Heading, HeadingBlock, Inline, MarkdownDocument, ParseOptions, Section } from "./markdown.ts";
export { copyText, languageLabel } from "./code.ts";
