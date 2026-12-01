import type { ReactNode } from "react";
import type { ObservedStatus, UnitActivity } from "@sandtable/model";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";
import { glyphParts, presentActivity, presentStatus, type GlyphShape, type Tone } from "./status.ts";
import styles from "./Badge.module.css";
import tones from "./tones.module.css";

export interface BadgeProps {
  tone: Tone;
  children: ReactNode;
  /** A status shape before the word, for a badge whose tone carries meaning. */
  glyph?: GlyphShape | undefined;
  /** A small line icon before the word, for a kind rather than a status, such as a topology update. */
  icon?: IconName | undefined;
  size?: "sm" | "md" | undefined;
  title?: string | undefined;
  className?: string | undefined;
}

/** A small label in one tone. */
export function Badge({ tone, children, glyph, icon, size = "md", title, className }: BadgeProps) {
  return (
    <span className={cx(styles.badge, tones[tone], size === "sm" && styles.sm, tone === "unknown" && styles.unknownStyle, className)} title={title}>
      {glyph ? <StatusGlyph shape={glyph} /> : icon ? <Icon name={icon} size={12} className={styles.icon} /> : null}
      {children}
    </span>
  );
}

export interface StatusBadgeProps {
  status: ObservedStatus;
  /** Extra words after the status, such as "parked". */
  detail?: string | null | undefined;
  /** What is happening to the unit right now. Shown as a second badge, next to the status it keeps. */
  activity?: UnitActivity | null | undefined;
  size?: "sm" | "md" | undefined;
  className?: string | undefined;
}

/** An observed status (PLAN.md section 7.3) with its glyph, label, and meaning as the tooltip. */
export function StatusBadge({ status, detail, activity, size, className }: StatusBadgeProps) {
  const p = presentStatus(status);
  const badge = (
    <Badge tone={p.tone} glyph={p.glyph} size={size} title={p.meaning} className={activity ? undefined : className}>
      <span>{p.label}</span>
      {detail ? <span className={styles.detail}>· {detail}</span> : null}
    </Badge>
  );
  if (!activity) return badge;
  return (
    <span className={cx(styles.group, className)}>
      {badge}
      <ActivityBadge activity={activity} size={size} />
    </span>
  );
}

export interface ActivityBadgeProps {
  activity: UnitActivity;
  size?: "sm" | "md" | undefined;
  className?: string | undefined;
}

/** What is happening to a unit right now, such as "restarting", with its meaning as the tooltip. */
export function ActivityBadge({ activity, size, className }: ActivityBadgeProps) {
  const p = presentActivity(activity);
  return (
    <Badge tone={p.tone} glyph={p.glyph} size={size} title={p.meaning} className={className}>
      {p.label}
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
