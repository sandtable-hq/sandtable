import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./KeyValue.module.css";

export interface KeyValueItem {
  label: ReactNode;
  value: ReactNode;
  /** A stable React key. Defaults to the label when it is a string. */
  key?: string | undefined;
  /** Sets the value in the monospace face, for ids, ports, and revisions. */
  mono?: boolean | undefined;
  /** Tooltip on the value, such as the full revision behind a short one. */
  title?: string | undefined;
}

export interface KeyValueProps {
  items: readonly KeyValueItem[];
  /**
   * `columns`: labels in a column at the left, for a detail panel.
   * `stacked`: label over value, several to a row, for a summary.
   * `inline`: one line of label and value pairs, for facts under a title.
   */
  layout?: "columns" | "stacked" | "inline" | undefined;
  className?: string | undefined;
}

/** Labeled values, on a native description list. */
export function KeyValue({ items, layout = "columns", className }: KeyValueProps) {
  return (
    <dl className={cx(styles.list, styles[layout], className)}>
      {items.map((item, i) => (
        <div key={item.key ?? (typeof item.label === "string" ? item.label : i)} className={styles.item}>
          <dt className={styles.label}>{item.label}</dt>
          <dd className={cx(styles.value, item.mono && styles.mono)} title={item.title}>
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
