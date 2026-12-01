// A unit's updates, newest first, for the whole validator or one party. Headers come from
// Sandtable's index, and older history from the node. The collector's state is shown with them.
// Updates can be picked, across pages, and opened together in the privacy view.

import { useState } from "react";
import { Button, Card, EmptyState, IconButton, Id, Table, type Column } from "@sandtable/ui";
import type { UpdateHeader, WebContext } from "@sandtable/model";
import {
  describeCoverage,
  ledgerKeys,
  ledgerRoutes,
  MAX_PRIVACY_ROWS,
  shortId,
  shortParty,
  templateList,
  togglePick,
  type LedgerCollectorStatus,
} from "../shared/index.ts";
import { CollectorNote, collectorIsCurrent, formatTime, Parties, Pending, RefreshNote, UpdateKindBadge } from "./parts.tsx";
import styles from "./LedgerScreen.module.css";

const PAGE = 50;

interface UpdateListProps {
  ctx: WebContext;
  unit: string;
  party: string | null;
  before: number | null;
  // The collector status from the live list, which is newer than the one in the page.
  collector: LedgerCollectorStatus | null;
  onOpen: (updateId: string) => void;
  onPage: (before: number | null) => void;
  // Opens the privacy view of the picked updates.
  onPrivacy: (updateIds: string[]) => void;
}

export function UpdateList({ ctx, unit, party, before, collector, onOpen, onPage, onPrivacy }: UpdateListProps) {
  const [picked, setPicked] = useState<string[]>([]);
  const query = ctx.useQuery(ledgerKeys.updates(unit, party, before), (signal) =>
    ctx.api.call(ledgerRoutes.updates, { params: { unit }, body: { before: before ?? undefined, party: party ?? undefined, limit: PAGE }, signal }),
  );
  const page = query.data;
  if (!page && query.status === "error") return <Pending query={query} what="updates" />;
  const status = collector ?? page?.collector ?? null;

  const full = picked.length >= MAX_PRIVACY_ROWS;
  const columns: Column<UpdateHeader>[] = [
    {
      id: "pick",
      header: <span title="Pick updates to compare in the privacy view">Pick</span>,
      width: "3.5rem",
      cell: (h) => {
        const checked = picked.includes(h.updateId);
        return (
          <input
            type="checkbox"
            className={styles.pick}
            checked={checked}
            disabled={!checked && full}
            aria-label={`Pick ${shortId(h.updateId, 16)} for the privacy view`}
            // The row opens the update on a click or a key press. Picking does not.
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onChange={() => setPicked((current) => togglePick(current, h.updateId))}
          />
        );
      },
    },
    { id: "offset", header: "Offset", numeric: true, width: "5.5rem", cell: (h) => <span className={styles.mono}>{h.offset}</span> },
    {
      id: "time",
      header: "Record time",
      cell: (h) => (
        <span className={styles.nowrap} title={h.recordTime}>
          {formatTime(h.recordTime)}
        </span>
      ),
    },
    { id: "kind", header: "Kind", cell: (h) => <UpdateKindBadge kind={h.kind} /> },
    { id: "id", header: "Update id", cell: (h) => <Id value={h.updateId} head={10} tail={6} what="the update id" /> },
    { id: "templates", header: "Templates", cell: (h) => <span title={h.templates.join("\n")}>{templateList(h.templates)}</span> },
    { id: "witnesses", header: "Witnesses", cell: (h) => <Parties ids={h.witnesses.slice(0, 3)} /> },
    {
      id: "command",
      header: "Command id",
      cell: (h) => (h.commandId ? <Id value={h.commandId} head={10} tail={6} what="the command id" /> : <span className={styles.muted}>none</span>),
    },
  ];

  const indexOnly = page?.source !== "node";
  const known = status !== null && (status.state === "live" || status.state === "lagging");
  const empty =
    page === undefined || page.headers.length > 0
      ? null
      : !indexOnly
        ? "The node has no updates in this range."
        : known
          ? party
            ? "No updates this party witnessed in the index."
            : "No updates yet."
          : "None in the index. The collector is not up to date, so this does not mean there are none.";
  // The source and coverage of the list, said next to it.
  const description =
    page?.source === "node"
      ? page.collector.lastOffset === null
        ? "Read from the node, because Sandtable has not indexed this unit yet."
        : "Read from the node: these updates are older than the index holds."
      : status !== null && collectorIsCurrent(status)
        ? describeCoverage(status).join(" ")
        : "From Sandtable's index of this unit.";
  const first = page?.headers[0]?.offset;
  const last = page?.headers[page.headers.length - 1]?.offset;

  return (
    <div className={styles.stack}>
      <CollectorNote status={status} />
      <RefreshNote query={query} />
      <Card
        title={party ? `Updates ${shortParty(party)} witnessed` : "Updates"}
        description={description}
        flush
        actions={
          <>
            {picked.length > 0 ? (
              <Button size="sm" variant="ghost" onClick={() => setPicked([])}>
                Clear picks
              </Button>
            ) : null}
            <Button size="sm" icon="search" disabled={picked.length === 0} onClick={() => onPrivacy(picked)}>
              {picked.length === 0 ? "Privacy view: pick updates" : `Privacy view of ${picked.length} picked`}
            </Button>
            <IconButton icon="refresh" size="sm" variant="secondary" label="Refresh the updates" busy={query.fetching} onClick={query.refetch} />
          </>
        }
        footer={
          <div className={styles.footer}>
            <p className={styles.footerText}>
              {page === undefined || first === undefined || last === undefined
                ? "Newest first."
                : `Newest first. Offsets ${last} to ${first}${page.prunedUpTo !== null && page.nextBefore === null ? `. The node pruned every offset up to ${page.prunedUpTo}, so nothing older can be read` : ""}.`}
            </p>
            <div className={styles.toolbarGroup}>
              <Button size="sm" icon="chevron-left" disabled={before === null} onClick={() => onPage(null)}>
                Newest
              </Button>
              <Button
                size="sm"
                iconEnd="chevron-right"
                disabled={page?.nextBefore === null || page === undefined}
                onClick={() => page && onPage(page.nextBefore)}
              >
                Older
              </Button>
            </div>
          </div>
        }
      >
        <Table
          columns={columns}
          rows={page?.headers ?? []}
          rowKey={(h) => String(h.offset)}
          caption={party ? `Updates of ${unit} that ${party} witnessed` : `Updates of ${unit}`}
          hideCaption
          dense
          loading={page === undefined}
          maxHeight="min(640px, 70vh)"
          empty={<EmptyState compact icon="ledger" title={empty ?? "No updates"} />}
          onRowSelect={(h) => onOpen(h.updateId)}
        />
      </Card>
    </div>
  );
}
