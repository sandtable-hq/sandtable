// The vetting matrix: packages as rows, participants as columns. A cell is vetted, not vetted, or
// unknown with its reason as the tooltip. "Not vetted" means the participant's vetting was read and
// does not list the package.

import { Badge, Callout, Card, EmptyState, Id, SelectField, Table, TextField, type Column } from "@sandtable/ui";
import type { AppFilter, ScreenProps } from "@sandtable/model";
import {
  columnTitle,
  presentCell,
  readProblems,
  shortId,
  sourceSentence,
  vettingView,
  type VettingColumn,
  type VettingMatrix,
  type VettingViewRow,
} from "../shared/index.ts";
import { QueryState, useSearch, useViewQuery, type Search } from "./parts.tsx";
import styles from "./Topology.module.css";

export function VettingView({ ctx, route }: ScreenProps) {
  const query = useViewQuery(ctx, "vetting");
  const search = useSearch(ctx, route);
  const filter = ctx.useAppFilter();
  return (
    <div className={styles.view}>
      <QueryState query={query} what="Vetting" side={false}>
        {(matrix) => <Matrix matrix={matrix} search={search} filter={filter} />}
      </QueryState>
    </div>
  );
}

function Matrix({ matrix, search, filter }: { matrix: VettingMatrix; search: Search; filter: AppFilter }) {
  const text = search.get("package");
  // Under the app filter: the selected apps' participants, and the packages uploaded to them.
  const shows = filter.selected.length === 0 ? undefined : filter.showsUnit;
  const view = vettingView(matrix, { text, synchronizer: search.get("synchronizer") || null, shows });
  const stores = readProblems(matrix.units, "packages");
  const disagreeing = view.synchronizer === null ? [] : matrix.disagreements.filter((d) => d.synchronizerId === view.synchronizer);

  const columns: Column<VettingViewRow>[] = [
    {
      id: "package",
      header: "Package",
      // The cell keeps a readable width on a narrow screen: the matrix scrolls sideways instead.
      minWidth: "16rem",
      cell: ({ row }) => <PackageName name={row.name} version={row.version} id={row.packageId} />,
    },
    {
      id: "uploaded",
      header: "Uploaded to",
      cell: ({ row }) => (row.uploadedTo.length === 0 ? <span className={styles.muted}>none read</span> : row.uploadedTo.join(", ")),
    },
    ...view.columns.map((column, index): Column<VettingViewRow> => ({
      id: column.key,
      header: <ColumnHeader column={column} />,
      align: "center",
      cell: ({ cells }) => {
        const cell = cells[index];
        if (cell === undefined) return null;
        const p = presentCell(cell, column);
        return (
          <Badge tone={p.tone} glyph={p.glyph} size="sm" title={p.title}>
            {p.label}
          </Badge>
        );
      },
    })),
  ];

  return (
    <>
      {matrix.source === null ? (
        <Callout tone="unknown" glyph="question" title="Vetting unknown" role="status">
          {sourceSentence(matrix)}
        </Callout>
      ) : null}
      {disagreeing.length > 0 ? (
        <Callout
          tone="warn"
          title={`${matrix.source ?? "The source"} and ${matrix.check ?? "the check"} disagree about ${disagreeing.length === 1 ? "one participant" : `${disagreeing.length} participants`}`}
          role="status"
        >
          The cells they disagree on are unknown. A topology change is usually still reaching one of them; read again in a moment.
        </Callout>
      ) : null}
      {stores.length > 0 ? (
        <Callout tone="unknown" glyph="question" title="Where packages were uploaded is not known for every unit" role="status">
          <ul>
            {stores.map((problem) => (
              <li key={problem.unit}>{problem.sentence}</li>
            ))}
          </ul>
        </Callout>
      ) : null}
      <Card
        title={
          <>
            Packages <span className={styles.count}>{view.total}</span>
          </>
        }
        description={matrix.source === null ? "No vetting was read." : sourceSentence(matrix)}
        flush
        footer={
          <div className={styles.footerRow}>
            <p className={styles.footnote}>
              {view.rows.length === view.total ? `${view.total} packages.` : `${view.rows.length} of ${view.total} packages match.`}
              {view.synchronizer === null ? "" : ` Vetting on ${shortId(view.synchronizer)}.`}
            </p>
            <ul className={styles.legend} aria-label="Legend">
              <li>
                <Badge tone="ok" glyph="dot" size="sm">
                  vetted
                </Badge>
                the participant's vetting lists the package
              </li>
              <li>
                <Badge tone="neutral" glyph="ring" size="sm">
                  not vetted
                </Badge>
                its vetting was read and does not list it
              </li>
              <li>
                <Badge tone="unknown" glyph="question" size="sm">
                  unknown
                </Badge>
                not settled by what was read: hover for why
              </li>
            </ul>
          </div>
        }
      >
        <div className={styles.toolbar}>
          <TextField
            className={styles.search}
            label="Package"
            placeholder="Name or package id"
            value={text}
            onChange={(event) => search.set("package", event.target.value)}
            type="search"
          />
          {view.synchronizers.length > 1 ? (
            <SelectField
              className={styles.select}
              label="Synchronizer"
              value={view.synchronizer ?? ""}
              onChange={(event) => search.set("synchronizer", event.target.value)}
              options={view.synchronizers.map((id) => ({ value: id, label: shortId(id) }))}
            />
          ) : null}
        </div>
        <Table
          caption="Packages and the participants that have vetted them"
          hideCaption
          dense
          columns={columns}
          rows={view.rows}
          rowKey={({ row }) => row.packageId}
          maxHeight="min(64vh, 680px)"
          empty={
            view.total === 0 ? (
              <EmptyState compact icon="deploy" title="No package is known yet" description="Packages appear here once a DAR is uploaded to a participant." />
            ) : (
              <EmptyState compact icon="search" title="No package matches" description="Change the name or package id you search for." />
            )
          }
        />
      </Card>
    </>
  );
}

function PackageName({ name, version, id }: { name: string | null; version: string | null; id: string }) {
  return (
    <div className={styles.stack}>
      {name === null ? <span className={styles.muted}>name unknown</span> : <span className={styles.nameText}>{name}</span>}
      <span className={styles.subLine}>
        {version !== null ? <span className={styles.subText}>{version}</span> : null}
        <Id value={id} what={`the package id of ${name ?? "the package"}`} head={12} tail={4} className={styles.subId} />
      </span>
    </div>
  );
}

function ColumnHeader({ column }: { column: VettingColumn }) {
  return (
    <span title={columnTitle(column)} className={column.origin === "unit" ? undefined : styles.muted}>
      {column.label}
    </span>
  );
}
