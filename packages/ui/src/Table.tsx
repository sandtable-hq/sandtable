import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Table.module.css";

export interface Column<Row> {
  id: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  align?: "start" | "end" | "center" | undefined;
  width?: string | undefined;
}

export interface TableProps<Row> {
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** Every table has a caption for assistive technology. Hide it when a heading already names the table. */
  caption: ReactNode;
  hideCaption?: boolean | undefined;
  empty?: ReactNode;
  selectedKey?: string | null | undefined;
  /** Makes rows selectable with a click, Enter, or Space. */
  onRowSelect?: ((row: Row) => void) | undefined;
  dense?: boolean | undefined;
}

/** A native table with typed columns. */
export function Table<Row>({
  columns,
  rows,
  rowKey,
  caption,
  hideCaption = false,
  empty = "Nothing to show.",
  selectedKey,
  onRowSelect,
  dense = false,
}: TableProps<Row>) {
  return (
    <div className={styles.wrap}>
      <table className={cx(styles.table, dense && styles.dense)}>
        <caption className={hideCaption ? styles.hiddenCaption : styles.caption}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.id}
                scope="col"
                className={cx(column.align === "end" && styles.end, column.align === "center" && styles.center)}
                style={column.width ? { width: column.width } : undefined}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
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
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onRowSelect(row);
                          }
                        }
                      : undefined
                  }
                >
                  {columns.map((column) => (
                    <td key={column.id} className={cx(column.align === "end" && styles.end, column.align === "center" && styles.center)}>
                      {column.cell(row)}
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
