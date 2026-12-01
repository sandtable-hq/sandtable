import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./PageHeader.module.css";

export interface PageHeaderProps {
  title: ReactNode;
  /** One line under the title: what the page is for. */
  description?: ReactNode;
  /** Small facts under the description, such as a revision or a time. */
  meta?: ReactNode;
  /** Buttons at the right. At most one primary. */
  actions?: ReactNode;
  /** Usually `Tabs`, drawn under the header on a full-width rule. */
  tabs?: ReactNode;
  /** Something next to the title, such as a status badge. */
  badge?: ReactNode;
  className?: string | undefined;
}

/** The top of a screen: its title, what it is for, its actions, and its tabs. Holds the page's only h1. */
export function PageHeader({ title, description, meta, actions, tabs, badge, className }: PageHeaderProps) {
  return (
    <header className={cx(styles.header, tabs ? styles.withTabs : null, className)}>
      <div className={styles.row}>
        <div className={styles.text}>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>{title}</h1>
            {badge}
          </div>
          {description ? <p className={styles.description}>{description}</p> : null}
          {meta ? <div className={styles.meta}>{meta}</div> : null}
        </div>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
      {tabs ? <div className={styles.tabs}>{tabs}</div> : null}
    </header>
  );
}
