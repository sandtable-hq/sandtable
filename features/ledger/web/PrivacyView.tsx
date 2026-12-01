// The privacy view (PLAN.md section 8.3): for each selected transaction, what every participant
// unit's node holds of it, asked when the screen loads or is refreshed. One row per transaction, one
// column per participant unit, exactly one cell each: sees, no events, not linked then, or unknown
// with the reason. The cells come from the nodes, never from Sandtable's index.

import { useState, type FormEvent } from "react";
import type { VisibilityCell } from "@sandtable/model";
import { Badge, Button, Callout, Card, EmptyState, FieldRow, IconButton, Id, Table, TextField, type Column } from "@sandtable/ui";
import type { WebContext } from "@sandtable/model";
import {
  CELL_LEGEND,
  cellOf,
  count,
  countCells,
  describePrivacyEvent,
  describeTransaction,
  ledgerKeys,
  ledgerRoutes,
  MAX_PRIVACY_ROWS,
  NO_EVENTS_EXPLANATION,
  presentCell,
  privacyUnits,
  rowResults,
  withoutUpdate,
  withUpdates,
  type PrivacyCellReport,
  type PrivacyRowResult,
} from "../shared/index.ts";
import { errorMessage, formatTime, Parties, Pending, RefreshNote } from "./parts.tsx";
import styles from "./LedgerScreen.module.css";

interface PrivacyViewProps {
  ctx: WebContext;
  updateIds: string[];
  onChange: (updateIds: string[]) => void;
  // Opens the update as one unit's node returns it.
  onOpen: (unit: string, updateId: string) => void;
}

export function PrivacyView({ ctx, updateIds, onChange, onOpen }: PrivacyViewProps) {
  const [draft, setDraft] = useState("");
  const query = ctx.useQuery(ledgerKeys.privacy(updateIds), (signal) => loadRows(ctx, updateIds, signal), { enabled: updateIds.length > 0 });
  const full = updateIds.length >= MAX_PRIVACY_ROWS;
  const add = (event: FormEvent) => {
    event.preventDefault();
    const next = withUpdates(updateIds, draft.split(/[\s,]+/));
    setDraft("");
    if (next.length !== updateIds.length) onChange(next);
  };
  const results = updateIds.length > 0 ? query.data : undefined;

  return (
    <div className={styles.stack}>
      <RefreshNote query={query} />
      <Card
        title="Who holds what"
        description="For each transaction, what every participant's node holds of it, asked as Sandtable's reader user when this page loaded. The update id and the record time are the same on every participant. Offsets are not."
        flush
        actions={
          <Button size="sm" icon="refresh" busy={query.fetching} disabled={updateIds.length === 0} onClick={query.refetch}>
            Ask the nodes again
          </Button>
        }
        footer={results !== undefined ? <Summary results={results} /> : undefined}
      >
        <form className={styles.cardBar} onSubmit={add}>
          <FieldRow className={styles.cardBarWide}>
            <TextField
              label="Add an update id"
              hint={full ? `At most ${MAX_PRIVACY_ROWS} transactions at once.` : "Seen on any participant. Several can be pasted, separated by spaces."}
              value={draft}
              disabled={full}
              mono
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button type="submit" icon="plus" disabled={full || draft.trim() === ""}>
              Add
            </Button>
          </FieldRow>
          <span className={styles.muted}>
            {updateIds.length} of {MAX_PRIVACY_ROWS} transactions
          </span>
        </form>
        {updateIds.length === 0 ? (
          <EmptyState
            compact
            icon="search"
            title="No transaction is selected"
            description="Pick updates in a unit's update list, open one and choose the privacy view, or add an id above."
          />
        ) : results !== undefined ? (
          <Matrix results={results} onRemove={(id) => onChange(withoutUpdate(updateIds, id))} onOpen={onOpen} />
        ) : (
          <div className={styles.cardPad}>
            <Pending query={query} what="the nodes' answers" />
          </div>
        )}
      </Card>
      <Legend />
    </div>
  );
}

async function loadRows(ctx: WebContext, updateIds: readonly string[], signal: AbortSignal): Promise<PrivacyRowResult[]> {
  const settled = await Promise.allSettled(updateIds.map((updateId) => ctx.api.call(ledgerRoutes.privacy, { params: { updateId }, signal })));
  return rowResults(updateIds, settled, errorMessage);
}

function Matrix({
  results,
  onRemove,
  onOpen,
}: {
  results: PrivacyRowResult[];
  onRemove: (updateId: string) => void;
  onOpen: (unit: string, updateId: string) => void;
}) {
  const units = privacyUnits(results);
  const columns: Column<PrivacyRowResult>[] = [
    {
      id: "transaction",
      header: "Transaction",
      minWidth: "11rem",
      verticalAlign: "top",
      cell: (result) => (
        <div className={styles.transactionCell}>
          <div className={styles.transactionHead}>
            <Id value={result.updateId} head={10} tail={6} what="the update id" />
            <IconButton icon="x" size="sm" label={`Remove ${result.updateId} from the view`} onClick={() => onRemove(result.updateId)} />
          </div>
          {result.row ? (
            <span className={styles.cellNote} title={describeTransaction(result.row.transaction)}>
              {result.row.transaction ? `${result.row.transaction.kind}, ${formatTime(result.row.transaction.recordTime)}` : "record time not known"}
            </span>
          ) : null}
        </div>
      ),
    },
    ...units.map((unit): Column<PrivacyRowResult> => ({
      id: `unit:${unit}`,
      header: unit,
      minWidth: "9.5rem",
      verticalAlign: "top",
      cell: (result) => {
        if (!result.row) return <FailedCell error={result.error ?? "The request failed."} />;
        const report = cellOf(result.row, unit);
        if (!report) return <span className={styles.muted}>not a participant unit when asked</span>;
        return <PrivacyCell report={report} onOpen={() => onOpen(unit, result.updateId)} />;
      },
    })),
  ];
  return (
    <Table
      columns={columns}
      rows={results}
      rowKey={(result) => result.updateId}
      caption="One row per transaction, one column per participant unit"
      hideCaption
      maxHeight="min(760px, 80vh)"
      empty="No transaction selected."
    />
  );
}

// The cell's kind as a badge: its shape and its word, never its color alone.
function CellBadge({ cell, title }: { cell: VisibilityCell; title?: string }) {
  const p = presentCell(cell);
  return (
    <Badge tone={p.tone} glyph={p.glyph} size="sm" title={title ?? p.text}>
      {p.label}
    </Badge>
  );
}

function PrivacyCell({ report, onOpen }: { report: PrivacyCellReport; onOpen: () => void }) {
  const cell = report.cell;
  return (
    <div className={styles.matrixCell}>
      <CellBadge cell={cell} />
      {cell.kind === "sees" ? (
        <>
          <p className={styles.cellText}>
            {count(cell.events, "event")} for <Parties ids={cell.parties} />
          </p>
          {report.events.length > 0 ? (
            <ul className={styles.cellList}>
              {report.events.map((event) => (
                <li key={event.eventId} title={`${event.templateId}\n${event.contractId}`}>
                  {describePrivacyEvent(event)}
                </li>
              ))}
            </ul>
          ) : null}
          <Button size="sm" variant="ghost" iconEnd="chevron-right" onClick={onOpen}>
            Open on {report.unit}
            {report.offset === null ? "" : `, offset ${report.offset}`}
          </Button>
        </>
      ) : cell.kind === "no-events" ? (
        <p className={styles.cellReason}>No ledger events for the parties hosted here.</p>
      ) : cell.kind === "not-linked-then" ? (
        <p className={styles.cellReason}>Connected to the synchronizer later.</p>
      ) : (
        <p className={styles.cellReason}>{cell.reason}</p>
      )}
      {report.evidence.length > 0 ? (
        <details className={styles.cellDisclosure}>
          <summary>How this was decided</summary>
          <ul className={styles.cellList}>
            {report.evidence.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

// The daemon did not answer for the row, so every cell of it is unknown.
function FailedCell({ error }: { error: string }) {
  return (
    <div className={styles.matrixCell}>
      <Badge tone="unknown" glyph="question" size="sm" title={error}>
        unknown
      </Badge>
      <p className={styles.cellReason}>{error}</p>
    </div>
  );
}

function Summary({ results }: { results: PrivacyRowResult[] }) {
  const counts = countCells(results);
  const asked = results.map((result) => result.row?.askedAt).filter((at): at is string => at !== undefined);
  return (
    <div className={styles.footer}>
      <span className={styles.counts} aria-label="Cells">
        {CELL_LEGEND.map((entry) => (
          <span key={entry.kind} className={styles.inline}>
            <CellBadge cell={sample(entry.kind)} title={entry.meaning} />
            <span className={styles.footerText}>{counts[entry.kind]}</span>
          </span>
        ))}
      </span>
      <p className={styles.footerText}>{asked.length > 0 ? `Asked at ${formatTime(asked.sort()[0] ?? null)}.` : "Not asked yet."}</p>
    </div>
  );
}

// A cell of a kind, for showing the kind's badge in the legend and the summary.
function sample(kind: VisibilityCell["kind"]): VisibilityCell {
  switch (kind) {
    case "sees":
      return { kind, parties: [], events: 0 };
    case "unknown":
      return { kind, reason: "" };
    default:
      return { kind };
  }
}

// Always on the screen: what each cell means, and what "no events" does not mean.
function Legend() {
  return (
    <Card title="What the cells mean" level={3}>
      <div className={styles.stack}>
        <dl className={styles.legend}>
          {CELL_LEGEND.map((entry) => (
            <div key={entry.kind} className={styles.legendItem}>
              <dt>
                <CellBadge cell={sample(entry.kind)} title={entry.meaning} />
              </dt>
              <dd>{entry.meaning}</dd>
            </div>
          ))}
        </dl>
        <Callout tone="neutral" title={'"No events" is not "nothing reached it"'}>
          <p className={styles.reason}>{NO_EVENTS_EXPLANATION}</p>
        </Callout>
      </div>
    </Card>
  );
}
