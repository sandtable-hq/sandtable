import type { CSSProperties, ReactNode } from "react";
import { cx } from "./cx.ts";
import { Skeleton } from "./Skeleton.tsx";
import styles from "./Table.module.css";

export interface Column<Row> {
  id: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  align?: "start" | "end" | "center" | undefined;
  /** Numbers: aligned to the end, with tabular figures so digits line up. */
  numeric?: boolean | undefined;
  width?: string | undefined;
  /**
   * Leaves the column out while the table is narrower than 720px, so the others fit without
   * wrapping. Only for a column whose facts are also shown elsewhere, such as in a detail panel.
   */
  dropWhenNarrow?: boolean | undefined;
  /** The least width of the column, such as "12rem", so a narrow table scrolls instead of squeezing ids. */
  minWidth?: string | undefined;
  /** `top` starts the column's cells at the top, for cells of several lines that should line up as rows. */
  verticalAlign?: "top" | "middle" | undefined;
}

export interface TableProps<Row> {
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** Every table has a caption for assistive technology. Hide it when a heading already names the table. */
  caption: ReactNode;
  hideCaption?: boolean | undefined;
  /** Shown when there are no rows and nothing is loading. Only for a real empty answer: a failed read is unknown. */
  empty?: ReactNode;
  /** Shows placeholder rows while the first rows load, and marks the table busy. */
  loading?: boolean | undefined;
  selectedKey?: string | null | undefined;
  /** Makes rows selectable with a click, Enter, or Space. */
  onRowSelect?: ((row: Row) => void) | undefined;
  dense?: boolean | undefined;
  /** Scrolls the rows inside the table under a sticky header, such as "420px". */
  maxHeight?: CSSProperties["maxHeight"];
}

const LOADING_ROWS = 3;

/** A native table with typed columns. */
export function Table<Row>({
  columns,
  rows,
  rowKey,
  caption,
  hideCaption = false,
  empty = "Nothing to show.",
  loading = false,
  selectedKey,
  onRowSelect,
  dense = false,
  maxHeight,
}: TableProps<Row>) {
  const alignClass = (column: Column<Row>) =>
    cx(
      (column.align === "end" || (column.numeric && column.align === undefined)) && styles.end,
      column.align === "center" && styles.center,
      column.numeric && styles.numeric,
      column.dropWhenNarrow && styles.dropWhenNarrow,
    );
  const cellStyle = (column: Column<Row>): CSSProperties | undefined => (column.verticalAlign === "top" ? { verticalAlign: "top" } : undefined);
  // Browsers ignore min-width on a table cell, so the least width is held by a box inside it.
  const cellContent = (column: Column<Row>, row: Row): ReactNode =>
    column.minWidth ? <div style={{ minWidth: column.minWidth }}>{column.cell(row)}</div> : column.cell(row);
  return (
    <div className={cx(styles.wrap, maxHeight !== undefined && styles.scroll)} style={maxHeight !== undefined ? { maxHeight } : undefined} data-wb-table="">
      <table className={cx(styles.table, dense && styles.dense)} aria-busy={loading || undefined}>
        <caption className={hideCaption ? styles.hiddenCaption : styles.caption}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.id} scope="col" className={alignClass(column)} style={column.width ? { width: column.width } : undefined}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && loading ? (
            Array.from({ length: LOADING_ROWS }, (_, i) => (
              <tr key={`loading-${i}`} className={styles.loadingRow}>
                {columns.map((column, c) => (
                  <td key={column.id} className={alignClass(column)}>
                    <Skeleton width={c === 0 ? "70%" : "50%"} />
                  </td>
                ))}
              </tr>
            ))
          ) : rows.length === 0 ? (
            <tr>
              <td className={styles.empty} colSpan={columns.length}>
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row) => {
              const key = rowKey(row);
              const selected = selectedKey === key;
              return (
                <tr
                  key={key}
                  className={cx(onRowSelect && styles.selectable, selected && styles.selected)}
                  aria-selected={onRowSelect ? selected : undefined}
                  tabIndex={onRowSelect ? 0 : undefined}
                  onClick={onRowSelect ? () => onRowSelect(row) : undefined}
                  onKeyDown={
                    onRowSelect
                      ? (event) => {
                          if (event.target !== event.currentTarget) return;
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onRowSelect(row);
                          }
                        }
                      : undefined
                  }
                >
                  {columns.map((column) => (
                    <td key={column.id} className={alignClass(column)} style={cellStyle(column)}>
                      {cellContent(column, row)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
