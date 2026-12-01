import type { ReactNode } from "react";
import { StatusGlyph } from "./Badge.tsx";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";
import type { GlyphShape, Tone } from "./status.ts";
import styles from "./Callout.module.css";
import tones from "./tones.module.css";

export interface CalloutProps {
  tone: Tone;
  title: ReactNode;
  children?: ReactNode;
  /** A status shape instead of the tone's icon, such as `question` for unknown or `spinner` while busy. */
  glyph?: GlyphShape | undefined;
  /** A line icon instead of the tone's icon. */
  icon?: IconName | undefined;
  /** Buttons under the text. */
  actions?: ReactNode;
  role?: "status" | "alert" | undefined;
  className?: string | undefined;
}

// The mark each tone gets when the caller names none. Unknown and busy keep their status shapes:
// the dashed ring and the spinner say "not known" and "in progress" without color.
const TONE_MARK: Record<Tone, { icon: IconName } | { glyph: GlyphShape }> = {
  ok: { icon: "check-circle" },
  busy: { glyph: "spinner" },
  warn: { icon: "alert" },
  danger: { icon: "alert" },
  neutral: { icon: "info" },
  attention: { icon: "info" },
  unknown: { glyph: "question" },
};

/** A message in one tone, for warnings and states that need attention. */
export function Callout({ tone, title, children, glyph, icon, actions, role, className }: CalloutProps) {
  const mark = icon ? { icon } : glyph ? { glyph } : TONE_MARK[tone];
  return (
    <div className={cx(styles.callout, tones[tone], tone === "unknown" && styles.unknown, className)} role={role}>
      <span className={styles.mark}>{"icon" in mark ? <Icon name={mark.icon} size={16} /> : <StatusGlyph shape={mark.glyph} className={styles.glyph} />}</span>
      <div className={styles.text}>
        <p className={styles.title}>{title}</p>
        {children ? <div className={styles.body}>{children}</div> : null}
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
    </div>
  );
}
