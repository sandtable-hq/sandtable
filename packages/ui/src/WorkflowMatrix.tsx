import { useMemo, type ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import { RoleBadge } from "./RoleBadge.tsx";
import { roleSlots, roleStyle } from "./roles.ts";
import { VisuallyHidden } from "./VisuallyHidden.tsx";
import styles from "./WorkflowMatrix.module.css";

/** What a role does at a step: acts in it, sees it, does not see it, or could not be read. */
export type WorkflowCell = "acts" | "sees" | "none" | "unknown";

export interface WorkflowMatrixColumn {
  /** What `cell` and `onSelectColumn` receive. */
  id: string;
  title: string;
  /** The title is a Daml name, such as a choice: shown as code, and broken between its words, never inside one. */
  code?: boolean | undefined;
  /** What the column stands for, as the header's tooltip. */
  hint?: string | undefined;
  /** The step a sub-action belongs to, such as a settlement for each of its legs. Columns of one step sit together under its title. */
  group?: string | null | undefined;
}

// A Daml name with a break allowed after each underscore and before each word's capital, so
// VenueDelegation_SettleSwaps wraps as VenueDelegation_ / SettleSwaps rather than spilling into the
// next column.
function breakable(name: string): ReactNode[] {
  return name.split(/(?<=_)|(?<=[a-z0-9])(?=[A-Z])/).flatMap((part, index) => (index === 0 ? [part] : [<wbr key={index} />, part]));
}

export interface WorkflowMatrixRole {
  id: string;
  label: string;
  party?: string | null | undefined;
}

export interface WorkflowMatrixProps {
  /** Names the table for assistive technology. */
  label: string;
  /** In the workflow's order, so each keeps its color from the board. */
  roles: readonly WorkflowMatrixRole[];
  columns: readonly WorkflowMatrixColumn[];
  cell: (role: string, column: string) => WorkflowCell;
  /** Where a run differs from the spec: what happened, said in a few words. Null where it agrees. */
  difference?: ((role: string, column: string) => string | null) | undefined;
  selectedColumn?: string | null | undefined;
  onSelectColumn?: ((column: string) => void) | undefined;
}

const WORDS: Record<WorkflowCell, string> = { acts: "acts", sees: "sees it", none: "does not see it", unknown: "unknown" };

/**
 * Who sees what: a row per role and a column per step or sub-action. A filled dot in the role's
 * color where it acts, a ring where it sees, a dash where it does not, and a red cell where a run
 * differs from the spec. Every mark has its words for assistive technology, and the legend says
 * what the shapes mean.
 */
export function WorkflowMatrix({ label, roles, columns, cell, difference, selectedColumn, onSelectColumn }: WorkflowMatrixProps) {
  const slots = useMemo(() => roleSlots(roles.map((role) => role.id)), [roles]);
  const groups = headerGroups(columns);
  const grouped = groups.some((group) => group.title !== null);
  const anyDifference = difference ? roles.some((role) => columns.some((column) => difference(role.id, column.id) !== null)) : false;

  const title = (column: WorkflowMatrixColumn) => (column.code ? <code className={styles.code}>{breakable(column.title)}</code> : column.title);
  const heading = (column: WorkflowMatrixColumn) =>
    onSelectColumn ? (
      <button type="button" className={styles.columnButton} aria-pressed={column.id === selectedColumn} onClick={() => onSelectColumn(column.id)}>
        {title(column)}
      </button>
    ) : (
      title(column)
    );

  return (
    <div className={styles.frame}>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <caption>
            <VisuallyHidden>{label}</VisuallyHidden>
          </caption>
          <thead>
            {grouped ? (
              <tr>
                <td className={styles.corner} rowSpan={2} />
                {groups.map((group, i) =>
                  group.title === null ? (
                    <th
                      key={`single-${i}`}
                      scope="col"
                      rowSpan={2}
                      title={group.columns[0]?.hint}
                      className={cx(styles.column, group.columns[0]?.id === selectedColumn && styles.selected)}
                    >
                      {group.columns[0] ? heading(group.columns[0]) : null}
                    </th>
                  ) : (
                    <th key={`group-${i}`} scope="colgroup" colSpan={group.columns.length} className={styles.group}>
                      {group.title}
                    </th>
                  ),
                )}
              </tr>
            ) : null}
            <tr>
              {grouped ? null : <td className={styles.corner} />}
              {(grouped ? groups.filter((group) => group.title !== null).flatMap((group) => group.columns) : columns).map((column) => (
                <th key={column.id} scope="col" title={column.hint} className={cx(styles.column, column.id === selectedColumn && styles.selected)}>
                  {heading(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {roles.map((role) => (
              <tr key={role.id}>
                <th scope="row" className={styles.role}>
                  <RoleBadge label={role.label} slot={slots.get(role.id)} party={role.party} />
                </th>
                {columns.map((column) => {
                  const value = cell(role.id, column.id);
                  const differs = difference?.(role.id, column.id) ?? null;
                  return (
                    <td
                      key={column.id}
                      className={cx(styles.cell, column.id === selectedColumn && styles.selected, differs !== null && styles.differs)}
                      style={roleStyle(slots.get(role.id))}
                      title={differs ?? undefined}
                    >
                      <Mark value={value} />
                      {differs !== null ? <Icon name="alert" size={14} className={styles.alert} /> : null}
                      <VisuallyHidden>
                        {`${role.label} ${WORDS[value]}`}
                        {differs !== null ? `. ${differs}` : ""}
                      </VisuallyHidden>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={styles.legend} aria-hidden="true">
        <span>
          <Mark value="acts" /> acts
        </span>
        <span>
          <Mark value="sees" /> sees it
        </span>
        <span>
          <Mark value="none" /> does not see it
        </span>
        {anyDifference ? (
          <span>
            <Icon name="alert" size={14} className={styles.alert} /> differs from the spec on this run
          </span>
        ) : null}
      </p>
    </div>
  );
}

function Mark({ value }: { value: WorkflowCell }) {
  return <span className={cx(styles.mark, styles[value])} aria-hidden="true" />;
}

interface HeaderGroup {
  title: string | null;
  columns: WorkflowMatrixColumn[];
}

/** Runs of columns that share a group, in order; a column with no group stands alone. */
function headerGroups(columns: readonly WorkflowMatrixColumn[]): HeaderGroup[] {
  const groups: HeaderGroup[] = [];
  for (const column of columns) {
    const title = column.group ?? null;
    const last = groups[groups.length - 1];
    if (title !== null && last && last.title === title) last.columns.push(column);
    else groups.push({ title, columns: [column] });
  }
  return groups;
}
