import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";
import styles from "./EmptyState.module.css";

export interface EmptyStateProps {
  /** A kit icon for what would be here. */
  icon?: IconName | undefined;
  title: ReactNode;
  /** Why it is empty, and what makes something appear. */
  description?: ReactNode;
  /** One button that fills it, if there is one. */
  actions?: ReactNode;
  /** Less padding, for inside a card or a table. */
  compact?: boolean | undefined;
  className?: string | undefined;
}

/**
 * Nothing to show, said plainly: what would be here, why it is empty, and how to fill it. Only for
 * an answer that is really empty. A read that failed is unknown: use a Callout in the unknown tone.
 */
export function EmptyState({ icon, title, description, actions, compact = false, className }: EmptyStateProps) {
  return (
    <div className={cx(styles.empty, compact && styles.compact, className)}>
      {icon ? (
        <span className={styles.icon}>
          <Icon name={icon} size={20} />
        </span>
      ) : null}
      <p className={styles.title}>{title}</p>
      {description ? <div className={styles.description}>{description}</div> : null}
      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </div>
  );
}
