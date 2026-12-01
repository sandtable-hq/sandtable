import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Card.module.css";

export interface CardProps {
  title?: ReactNode;
  /** One line under the title that says what the card holds. */
  description?: ReactNode;
  /** Buttons or small controls at the right of the header. */
  actions?: ReactNode;
  children?: ReactNode;
  /** Actions or small print under the body, on a quieter background. */
  footer?: ReactNode;
  /** Removes the body padding, for a table, a list, or a canvas that fills the card. */
  flush?: boolean | undefined;
  /** Heading level of the title. */
  level?: 2 | 3 | undefined;
  className?: string | undefined;
  /** Names the card for assistive technology when it has no title. */
  "aria-label"?: string | undefined;
}

/** A white surface on the canvas, with an optional header, a body, and a footer. */
export function Card({ title, description, actions, children, footer, flush = false, level = 2, className, "aria-label": ariaLabel }: CardProps) {
  const Heading = level === 2 ? "h2" : "h3";
  const hasHeader = title !== undefined || actions !== undefined;
  return (
    <section className={cx(styles.card, flush && styles.flushCard, className)} aria-label={ariaLabel}>
      {hasHeader ? (
        <header className={styles.header}>
          <div className={styles.heading}>
            {title !== undefined ? <Heading className={styles.title}>{title}</Heading> : null}
            {description ? <p className={styles.description}>{description}</p> : null}
          </div>
          {actions ? <div className={styles.actions}>{actions}</div> : null}
        </header>
      ) : null}
      {children !== undefined && children !== null ? <div className={cx(styles.body, flush && styles.flush)}>{children}</div> : null}
      {footer ? <footer className={styles.footer}>{footer}</footer> : null}
    </section>
  );
}

export interface PanelProps extends Omit<CardProps, "title"> {
  title: ReactNode;
  children: ReactNode;
}

/** A card with a title. Kept for screens written before `Card`; new code uses `Card`. */
export function Panel(props: PanelProps) {
  return <Card {...props} />;
}
