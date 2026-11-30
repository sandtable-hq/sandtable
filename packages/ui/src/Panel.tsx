import type { ReactNode } from "react";
import { StatusGlyph } from "./Badge.tsx";
import { cx } from "./cx.ts";
import type { GlyphShape, Tone } from "./status.ts";
import styles from "./Panel.module.css";
import tones from "./tones.module.css";

export interface PanelProps {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** Removes the body padding, for a table or a canvas that fills the panel. */
  flush?: boolean | undefined;
  className?: string | undefined;
  /** Heading level of the title. */
  level?: 2 | 3 | undefined;
}

/** A titled surface. */
export function Panel({ title, actions, children, flush = false, className, level = 2 }: PanelProps) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section className={cx(styles.panel, className)}>
      <header className={styles.header}>
        <Heading className={styles.title}>{title}</Heading>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </header>
      <div className={cx(styles.body, flush && styles.flush)}>{children}</div>
    </section>
  );
}

export interface CalloutProps {
  tone: Tone;
  title: ReactNode;
  children?: ReactNode;
  glyph?: GlyphShape | undefined;
  role?: "status" | "alert" | undefined;
  className?: string | undefined;
}

/** A highlighted message in one tone, for warnings and states that need attention. */
export function Callout({ tone, title, children, glyph = "triangle", role, className }: CalloutProps) {
  return (
    <div className={cx(styles.callout, tones[tone], className)} role={role}>
      <StatusGlyph shape={glyph} className={styles.calloutGlyph} />
      <div className={styles.calloutText}>
        <p className={styles.calloutTitle}>{title}</p>
        {children ? <div className={styles.calloutBody}>{children}</div> : null}
      </div>
    </div>
  );
}

/** Text for assistive technology only. */
export function VisuallyHidden({ children }: { children: ReactNode }) {
  return <span className={styles.visuallyHidden}>{children}</span>;
}
