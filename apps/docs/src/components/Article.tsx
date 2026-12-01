import { Fragment, type ReactNode, type RefObject } from "react";
import { Callout, CopyButton, Icon, type Tone } from "@sandtable/ui";
import { copyText, languageLabel } from "../code.ts";
import { pageHref, resolveLink } from "../links.ts";
import type { Block, CalloutKind, Inline } from "../markdown.ts";
import { neighbors, type Page, type Site } from "../site.ts";
import styles from "./Article.module.css";

interface ArticleProps {
  site: Site;
  page: Page;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

/** A page: its section, its content, its headings on narrow screens, and the pages before and after it. */
export function Article({ site, page, headingRef }: ArticleProps) {
  const { previous, next } = neighbors(site, page.id);
  const sections = page.doc.headings.filter((heading) => heading.level === 2);
  const ctx: RenderContext = { page: page.id, headingRef, titleDone: false };
  const [first, ...rest] = page.doc.blocks;
  const startsWithTitle = first?.type === "heading" && first.level === 1;
  return (
    <article className={styles.article}>
      <p className={styles.eyebrow}>{page.section}</p>
      {startsWithTitle ? <BlockView block={first} ctx={ctx} tight={false} /> : null}
      {sections.length > 2 ? (
        // On screens too narrow for the list at the right, the page's sections fold under its title.
        <details className={styles.inlineToc}>
          <summary>On this page</summary>
          <ul>
            {sections.map((heading) => (
              <li key={heading.id}>
                <a href={pageHref(page.id, heading.id)}>{heading.text}</a>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <Blocks blocks={startsWithTitle ? rest : page.doc.blocks} ctx={ctx} tight={false} />
      <nav className={styles.pager} aria-label="Previous and next pages">
        {previous !== null ? (
          <a className={styles.pagerLink} href={pageHref(previous.id)} rel="prev">
            <span className={styles.pagerLabel}>
              <Icon name="chevron-left" size={14} /> Previous
            </span>
            <span className={styles.pagerTitle}>{previous.title}</span>
          </a>
        ) : (
          <span />
        )}
        {next !== null ? (
          <a className={`${styles.pagerLink} ${styles.pagerNext}`} href={pageHref(next.id)} rel="next">
            <span className={styles.pagerLabel}>
              Next <Icon name="chevron-right" size={14} />
            </span>
            <span className={styles.pagerTitle}>{next.title}</span>
          </a>
        ) : null}
      </nav>
      <footer className={styles.source}>
        {page.generated ? (
          <>
            Generated from the code by <code className={styles.inlineCode}>npm run docs:generate</code>, so it matches the code.
          </>
        ) : (
          <>
            This page is <code className={styles.inlineCode}>{page.file}</code> in the repository.
          </>
        )}
      </footer>
    </article>
  );
}

interface RenderContext {
  page: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  // The page's title takes the heading ref once.
  titleDone: boolean;
}

const CALLOUT_TONE: Record<CalloutKind, Tone> = { note: "neutral", tip: "ok", warning: "warn", danger: "danger" };

function Blocks({ blocks, ctx, tight }: { blocks: readonly Block[]; ctx: RenderContext; tight: boolean }) {
  return (
    <>
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} ctx={ctx} tight={tight} />
      ))}
    </>
  );
}

function BlockView({ block, ctx, tight }: { block: Block; ctx: RenderContext; tight: boolean }): ReactNode {
  switch (block.type) {
    case "heading":
      return <HeadingView block={block} ctx={ctx} />;
    case "paragraph":
      return tight ? (
        <Inlines nodes={block.children} ctx={ctx} />
      ) : (
        <p className={styles.p}>
          <Inlines nodes={block.children} ctx={ctx} />
        </p>
      );
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={index} className={styles.li}>
          <Blocks blocks={item} ctx={ctx} tight={block.tight} />
        </li>
      ));
      return block.ordered ? (
        <ol className={styles.list} start={block.start === 1 ? undefined : block.start}>
          {items}
        </ol>
      ) : (
        <ul className={styles.list}>{items}</ul>
      );
    }
    case "code":
      return <CodeBlock lang={block.lang} value={block.value} />;
    case "table":
      return (
        <div className={styles.tableWrap} role="region" aria-label="Table" tabIndex={0}>
          <table className={styles.table}>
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
        <blockquote className={styles.quote}>
          <Blocks blocks={block.children} ctx={ctx} tight={false} />
        </blockquote>
      ) : (
        <Callout className={styles.callout} tone={CALLOUT_TONE[block.kind]} title={block.title ?? ""}>
          <Blocks blocks={block.children} ctx={ctx} tight={false} />
        </Callout>
      );
    case "rule":
      return <hr className={styles.rule} />;
  }
}

function HeadingView({ block, ctx }: { block: Extract<Block, { type: "heading" }>; ctx: RenderContext }) {
  const content = <Inlines nodes={block.children} ctx={ctx} />;
  if (block.level === 1) {
    const isTitle = !ctx.titleDone;
    ctx.titleDone = true;
    return (
      <h1 id={block.id} ref={isTitle ? ctx.headingRef : undefined} className={styles.h1} tabIndex={-1}>
        {content}
      </h1>
    );
  }
  const Tag = block.level === 2 ? "h2" : block.level === 3 ? "h3" : "h4";
  return (
    <Tag id={block.id} className={styles[Tag]}>
      {content}
      {/* A pointer's shortcut to the heading's address. Keyboards and screen readers have the same links in "On this page". */}
      <a className={styles.anchor} href={pageHref(ctx.page, block.id)} aria-hidden="true" tabIndex={-1}>
        #
      </a>
    </Tag>
  );
}

function Inlines({ nodes, ctx }: { nodes: readonly Inline[]; ctx: RenderContext }) {
  return (
    <>
      {nodes.map((node, index) => (
        <InlineView key={index} node={node} ctx={ctx} />
      ))}
    </>
  );
}

function InlineView({ node, ctx }: { node: Inline; ctx: RenderContext }): ReactNode {
  switch (node.type) {
    case "text":
      return node.value;
    case "code":
      return <code className={styles.inlineCode}>{node.value}</code>;
    case "strong":
      return (
        <strong className={styles.strong}>
          <Inlines nodes={node.children} ctx={ctx} />
        </strong>
      );
    case "em":
      return (
        <em>
          <Inlines nodes={node.children} ctx={ctx} />
        </em>
      );
    case "link": {
      const target = resolveLink(ctx.page, node.href);
      const children = <Inlines nodes={node.children} ctx={ctx} />;
      if (target.kind === "external")
        return (
          <a className={styles.link} href={target.href} rel="noreferrer">
            {children}
          </a>
        );
      if (target.kind === "page")
        return (
          <a className={styles.link} href={pageHref(target.page, target.anchor)}>
            {children}
          </a>
        );
      return <Fragment>{children}</Fragment>;
    }
  }
}

function CodeBlock({ lang, value }: { lang: string; value: string }) {
  const label = languageLabel(lang);
  return (
    <div className={styles.code}>
      <div className={styles.codeBar}>
        <span className={styles.codeLang}>{label}</span>
        <CopyButton className={styles.copy} text={copyText(lang, value)} what="the code" label="Copy" size="sm" />
      </div>
      <pre className={styles.pre} tabIndex={0}>
        <code>{value}</code>
      </pre>
    </div>
  );
}
