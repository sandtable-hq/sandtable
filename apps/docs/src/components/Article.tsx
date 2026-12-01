import { Fragment, type ReactNode, type RefObject } from "react";
import { Icon, Markdown, type MarkdownHeading, type MarkdownLink, type MarkdownPart } from "@sandtable/ui";
import { pageHref, resolveLink } from "../links.ts";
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
  const render = {
    classNames: CLASS_NAMES,
    renderHeading: (heading: MarkdownHeading) => headingView(heading, ctx),
    renderLink: (link: MarkdownLink) => linkView(link, ctx),
  };
  const [first, ...rest] = page.doc.blocks;
  const startsWithTitle = first?.type === "heading" && first.level === 1;
  return (
    <article className={styles.article}>
      <p className={styles.eyebrow}>{page.section}</p>
      {startsWithTitle ? <Markdown blocks={[first]} {...render} /> : null}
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
      <Markdown blocks={startsWithTitle ? rest : page.doc.blocks} {...render} />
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

// The site's own typography for every part of a page, in place of the UI kit's.
const CLASS_NAMES: Record<MarkdownPart, string | undefined> = {
  h1: styles.h1,
  h2: styles.h2,
  h3: styles.h3,
  h4: styles.h4,
  p: styles.p,
  list: styles.list,
  li: styles.li,
  code: styles.code,
  codeBar: styles.codeBar,
  codeLang: styles.codeLang,
  copy: styles.copy,
  pre: styles.pre,
  tableWrap: styles.tableWrap,
  table: styles.table,
  quote: styles.quote,
  callout: styles.callout,
  rule: styles.rule,
  inlineCode: styles.inlineCode,
  strong: styles.strong,
  link: styles.link,
};

function headingView({ block, children, className }: MarkdownHeading, ctx: RenderContext): ReactNode {
  if (block.level === 1) {
    const isTitle = !ctx.titleDone;
    ctx.titleDone = true;
    return (
      <h1 id={block.id} ref={isTitle ? ctx.headingRef : undefined} className={className} tabIndex={-1}>
        {children}
      </h1>
    );
  }
  const Tag = block.level === 2 ? "h2" : block.level === 3 ? "h3" : "h4";
  return (
    <Tag id={block.id} className={className}>
      {children}
      {/* A pointer's shortcut to the heading's address. Keyboards and screen readers have the same links in "On this page". */}
      <a className={styles.anchor} href={pageHref(ctx.page, block.id)} aria-hidden="true" tabIndex={-1}>
        #
      </a>
    </Tag>
  );
}

function linkView({ href, children, className }: MarkdownLink, ctx: RenderContext): ReactNode {
  const target = resolveLink(ctx.page, href);
  if (target.kind === "external")
    return (
      <a className={className} href={target.href} rel="noreferrer">
        {children}
      </a>
    );
  if (target.kind === "page")
    return (
      <a className={className} href={pageHref(target.page, target.anchor)}>
        {children}
      </a>
    );
  return <Fragment>{children}</Fragment>;
}
