import { Fragment, type ReactNode } from "react";
import { copyText, languageLabel, type Block, type CalloutKind, type HeadingBlock, type Inline } from "@sandtable/markdown";
import { Callout } from "./Callout.tsx";
import { CopyButton } from "./Copy.tsx";
import type { Tone } from "./status.ts";
import styles from "./Markdown.module.css";

/** The parts of a rendered document that take a class. */
export const MARKDOWN_PARTS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "p",
  "list",
  "li",
  "code",
  "codeBar",
  "codeLang",
  "copy",
  "pre",
  "tableWrap",
  "table",
  "quote",
  "callout",
  "rule",
  "inlineCode",
  "strong",
  "link",
] as const;
export type MarkdownPart = (typeof MARKDOWN_PARTS)[number];

export interface MarkdownLink {
  /** The target as written, which the parser kept because its scheme is allowed. */
  href: string;
  children: ReactNode;
  className: string | undefined;
}

export interface MarkdownHeading {
  block: HeadingBlock;
  children: ReactNode;
  className: string | undefined;
}

export interface MarkdownProps {
  /** The tree from `parseMarkdown` in @sandtable/markdown. */
  blocks: readonly Block[];
  /**
   * Draws a link. The default opens http, https, and mailto links in a new tab and draws anything
   * else, such as a relative path, as its text: the kit cannot know where it leads.
   */
  renderLink?: ((link: MarkdownLink) => ReactNode) | undefined;
  /** Draws a heading. The default is `h1` to `h4` with the heading's anchor as its id, after `idPrefix`. */
  renderHeading?: ((heading: MarkdownHeading) => ReactNode) | undefined;
  /** Put before each heading's anchor in its id, so two documents on one page do not share ids. */
  idPrefix?: string | undefined;
  /**
   * Classes for the parts, each replacing the kit's own for that part. For a page with its own
   * typography, such as the docs site. Screens leave it out.
   */
  classNames?: Partial<Record<MarkdownPart, string | undefined>> | undefined;
}

const CALLOUT_TONE: Record<CalloutKind, Tone> = { note: "neutral", tip: "ok", warning: "warn", danger: "danger" };

interface Ctx {
  cls(part: MarkdownPart): string | undefined;
  renderLink: (link: MarkdownLink) => ReactNode;
  renderHeading: (heading: MarkdownHeading) => ReactNode;
}

/**
 * A Markdown document, rendered from its tree. Every string is text: HTML in the source never reaches
 * the page. Renders its blocks without a wrapper element.
 */
export function Markdown({ blocks, renderLink, renderHeading, idPrefix = "", classNames }: MarkdownProps) {
  const ctx: Ctx = {
    cls: (part) => (classNames === undefined ? styles[part] : (classNames[part] ?? styles[part])),
    renderLink: renderLink ?? defaultLink,
    renderHeading:
      renderHeading ??
      (({ block, children, className }) => {
        const Tag = `h${block.level}` as const;
        return (
          <Tag id={`${idPrefix}${block.id}`} className={className}>
            {children}
          </Tag>
        );
      }),
  };
  return <Blocks blocks={blocks} ctx={ctx} tight={false} />;
}

function defaultLink({ href, children, className }: MarkdownLink): ReactNode {
  if (/^(https?:|mailto:)/i.test(href))
    return (
      <a className={className} href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  return <Fragment>{children}</Fragment>;
}

function Blocks({ blocks, ctx, tight }: { blocks: readonly Block[]; ctx: Ctx; tight: boolean }) {
  return (
    <>
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} ctx={ctx} tight={tight} />
      ))}
    </>
  );
}

function BlockView({ block, ctx, tight }: { block: Block; ctx: Ctx; tight: boolean }): ReactNode {
  switch (block.type) {
    case "heading":
      return ctx.renderHeading({ block, children: <Inlines nodes={block.children} ctx={ctx} />, className: ctx.cls(`h${block.level}`) });
    case "paragraph":
      return tight ? (
        <Inlines nodes={block.children} ctx={ctx} />
      ) : (
        <p className={ctx.cls("p")}>
          <Inlines nodes={block.children} ctx={ctx} />
        </p>
      );
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={index} className={ctx.cls("li")}>
          <Blocks blocks={item} ctx={ctx} tight={block.tight} />
        </li>
      ));
      return block.ordered ? (
        <ol className={ctx.cls("list")} start={block.start === 1 ? undefined : block.start}>
          {items}
        </ol>
      ) : (
        <ul className={ctx.cls("list")}>{items}</ul>
      );
    }
    case "code":
      return <CodeBlock lang={block.lang} value={block.value} ctx={ctx} />;
    case "table":
      return (
        <div className={ctx.cls("tableWrap")} role="region" aria-label="Table" tabIndex={0}>
          <table className={ctx.cls("table")}>
            <thead>
              <tr>
                {block.head.map((cell, column) => (
                  <th key={column} scope="col" style={block.align[column] ? { textAlign: block.align[column] ?? undefined } : undefined}>
                    <Inlines nodes={cell} ctx={ctx} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, column) => (
                    <td key={column} style={block.align[column] ? { textAlign: block.align[column] ?? undefined } : undefined}>
                      <Inlines nodes={cell} ctx={ctx} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "quote":
      return block.kind === null ? (
        <blockquote className={ctx.cls("quote")}>
          <Blocks blocks={block.children} ctx={ctx} tight={false} />
        </blockquote>
      ) : (
        <Callout className={ctx.cls("callout")} tone={CALLOUT_TONE[block.kind]} title={block.title ?? ""}>
          <Blocks blocks={block.children} ctx={ctx} tight={false} />
        </Callout>
      );
    case "rule":
      return <hr className={ctx.cls("rule")} />;
  }
}

function Inlines({ nodes, ctx }: { nodes: readonly Inline[]; ctx: Ctx }) {
  return (
    <>
      {nodes.map((node, index) => (
        <InlineView key={index} node={node} ctx={ctx} />
      ))}
    </>
  );
}

function InlineView({ node, ctx }: { node: Inline; ctx: Ctx }): ReactNode {
  switch (node.type) {
    case "text":
      return node.value;
    case "code":
      return <code className={ctx.cls("inlineCode")}>{node.value}</code>;
    case "strong":
      return (
        <strong className={ctx.cls("strong")}>
          <Inlines nodes={node.children} ctx={ctx} />
        </strong>
      );
    case "em":
      return (
        <em>
          <Inlines nodes={node.children} ctx={ctx} />
        </em>
      );
    case "link":
      return ctx.renderLink({ href: node.href, children: <Inlines nodes={node.children} ctx={ctx} />, className: ctx.cls("link") });
  }
}

function CodeBlock({ lang, value, ctx }: { lang: string; value: string; ctx: Ctx }) {
  return (
    <div className={ctx.cls("code")}>
      <div className={ctx.cls("codeBar")}>
        <span className={ctx.cls("codeLang")}>{languageLabel(lang)}</span>
        <CopyButton className={ctx.cls("copy")} text={copyText(lang, value)} what="the code" label="Copy" size="sm" />
      </div>
      <pre className={ctx.cls("pre")} tabIndex={0}>
        <code>{value}</code>
      </pre>
    </div>
  );
}
