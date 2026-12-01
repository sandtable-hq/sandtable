import type { RefObject } from "react";
import styles from "./Article.module.css";

/** A page the site does not have. */
export function NotFound({ requested, home, headingRef }: { requested: string; home: string; headingRef: RefObject<HTMLHeadingElement | null> }) {
  return (
    <article className={styles.article}>
      <h1 ref={headingRef} className={styles.h1} tabIndex={-1}>
        Page not found
      </h1>
      <p className={styles.lead}>
        There is no page <code className={styles.inlineCode}>{requested}</code>. It may have moved. Search with Cmd-K or Ctrl-K, or start from{" "}
        <a href={home}>the overview</a>.
      </p>
    </article>
  );
}
