import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import styles from "./Statement.module.css";

export interface StatementProps {
  /** A sentence, a few paragraphs, or a list. */
  children: ReactNode;
  /** A short heading, such as "What the plan does", when the block needs one. */
  title?: ReactNode;
  className?: string | undefined;
}

/**
 * What an action does, said before it runs: what it changes, what it leaves alone, and what comes
 * next. A quiet well with an info mark, in a form or a dialog, above the button that runs the
 * action. What an action interrupts or loses goes in a warn or danger `Callout` instead.
 */
export function Statement({ children, title, className }: StatementProps) {
  return (
    <div className={cx(styles.statement, className)}>
      <Icon name="info" size={14} className={styles.icon} />
      <div className={styles.body}>
        {title ? <p className={styles.title}>{title}</p> : null}
        {children}
      </div>
    </div>
  );
}
