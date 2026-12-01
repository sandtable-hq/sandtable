import type { CSSProperties } from "react";
import { cx } from "./cx.ts";
import styles from "./Skeleton.module.css";

export interface SkeletonProps {
  /** CSS width, such as "60%" or 120. Defaults to the full width. */
  width?: CSSProperties["width"];
  /** CSS height. Defaults to one line of text. */
  height?: CSSProperties["height"];
  /** Several lines of text, the last one shorter. */
  lines?: number | undefined;
  /** A circle, for an avatar or a node. */
  circle?: boolean | undefined;
  className?: string | undefined;
}

/**
 * A placeholder in the shape of content that is loading. It is decoration: the region that loads
 * says so with `aria-busy` or a status message.
 */
export function Skeleton({ width, height, lines = 1, circle = false, className }: SkeletonProps) {
  if (lines > 1) {
    return (
      <span className={cx(styles.lines, className)} aria-hidden="true">
        {Array.from({ length: lines }, (_, i) => (
          <span key={i} className={styles.bone} style={{ width: i === lines - 1 ? "60%" : (width ?? "100%"), height }} />
        ))}
      </span>
    );
  }
  return (
    <span
      className={cx(styles.bone, circle && styles.circle, className)}
      style={{ width, height: height ?? (circle ? width : undefined) }}
      aria-hidden="true"
    />
  );
}
