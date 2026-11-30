import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import { glyphParts, presentStatus, type GlyphShape, type ObservedStatus, type Tone } from "./status.ts";
import styles from "./Badge.module.css";
import tones from "./tones.module.css";

export interface BadgeProps {
  tone: Tone;
  children: ReactNode;
  glyph?: GlyphShape | undefined;
  size?: "sm" | "md" | undefined;
  title?: string | undefined;
  className?: string | undefined;
}

/** A small label in one tone. */
export function Badge({ tone, children, glyph, size = "md", title, className }: BadgeProps) {
  return (
    <span className={cx(styles.badge, tones[tone], size === "sm" && styles.sm, tone === "unknown" && styles.unknownStyle, className)} title={title}>
      {glyph ? <StatusGlyph shape={glyph} /> : null}
      {children}
    </span>
  );
}

export interface StatusBadgeProps {
  status: ObservedStatus;
  /** Extra words after the status, such as "parked". */
  detail?: string | null | undefined;
  size?: "sm" | "md" | undefined;
  className?: string | undefined;
}

/** An observed status (PLAN.md section 7.3) with its glyph, label, and meaning as the tooltip. */
export function StatusBadge({ status, detail, size, className }: StatusBadgeProps) {
  const p = presentStatus(status);
  return (
    <Badge tone={p.tone} glyph={p.glyph} size={size} title={p.meaning} className={className}>
      <span>{p.label}</span>
      {detail ? <span className={styles.detail}>· {detail}</span> : null}
    </Badge>
  );
}

export interface StatusGlyphProps {
  shape: GlyphShape;
  className?: string | undefined;
}

/** The status shape on its own, 10 pixels, in the current color. */
export function StatusGlyph({ shape, className }: StatusGlyphProps) {
  return (
    <svg className={cx(styles.glyph, className)} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <GlyphPaths shape={shape} />
    </svg>
  );
}

/** The paths of a glyph in a 12 by 12 box, for use inside another SVG. */
export function GlyphPaths({ shape }: { shape: GlyphShape }) {
  return (
    <g className={shape === "spinner" ? styles.spin : undefined}>
      {glyphParts(shape).map((part, i) => (
        <path
          key={i}
          d={part.d}
          fill={part.mode === "fill" ? "currentColor" : "none"}
          stroke={part.mode === "fill" ? "none" : "currentColor"}
          strokeWidth={part.mode === "fill" ? undefined : 1.6}
          strokeDasharray={part.mode === "dashed" ? "2 1.6" : undefined}
          strokeLinecap="round"
        />
      ))}
    </g>
  );
}
