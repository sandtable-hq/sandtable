// A unit's updates, newest first, for the whole validator or one party, optionally only those after
// an offset (`?after=`, where a guide step started). Headers come from Sandtable's index, and older
// history from the node. The collector's state is shown with them. Updates can be picked, across
// pages, and opened together in the privacy view. The whole validator's list hides network
// automation (shared/automation.ts) unless the address says `automation=show`.

import { useState } from "react";
import { Button, Card, EmptyState, IconButton, Id, Table, type Column } from "@sandtable/ui";
import type { WebContext } from "@sandtable/model";
import {
  count,
  describeCoverage,
  describeHidden,
  hidesAutomation,
  ledgerKeys,
  ledgerRoutes,
  MAX_PRIVACY_ROWS,
  shortId,
  templateList,
  togglePick,
  type LedgerCollectorStatus,
  type LedgerHeader,
} from "../shared/index.ts";
import {
  AutomationSwitch,
  CollectorNote,
  collectorIsCurrent,
  formatTime,
  Parties,
  Pending,
  RefreshNote,
  RootChoices,
  RootParties,
  UpdateKindBadge,
  useLedgerNav,
  partyLabel,
} from "./parts.tsx";
import styles from "./LedgerScreen.module.css";

const PAGE = 50;

interface UpdateListProps {
  ctx: WebContext;
  unit: string;
  party: string | null;
  before: number | null;
  // Only updates with an offset above this one. Null for no lower bound.
  after: number | null;
  // The collector status from the live list, which is newer than the one in the page.
  collector: LedgerCollectorStatus | null;
  // `automation=show` in the address: the whole validator's list shows network automation too.
  showAutomation: boolean;
  onAutomation: (show: boolean) => void;
  onOpen: (updateId: string) => void;
  onPage: (before: number | null, after: number | null) => void;
  // Opens the privacy view of the picked updates.
  onPrivacy: (updateIds: string[]) => void;
}

export function UpdateList({ ctx, unit, party, before, after, collector, showAutomation, onAutomation, onOpen, onPage, onPrivacy }: UpdateListProps) {
  const [picked, setPicked] = useState<string[]>([]);
  const hide = hidesAutomation(party, showAutomation);
  const query = ctx.useQuery(ledgerKeys.updates(unit, party, before, after, hide), (signal) =>
    ctx.api.call(ledgerRoutes.updates, {
      params: { unit },
      body: { before: before ?? undefined, after: after ?? undefined, party: party ?? undefined, limit: PAGE, hideAutomation: hide || undefined },
      signal,
    }),
  );
  const page = query.data;
  const nav = useLedgerNav();
  if (!page && query.status === "error") return <Pending query={query} what="updates" />;
  const status = collector ?? page?.collector ?? null;

  const full = picked.length >= MAX_PRIVACY_ROWS;
  const columns: Column<LedgerHeader>[] = [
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
    { id: "choice", header: "Choice", cell: (h) => <RootChoices roots={h.roots} /> },
    { id: "acting", header: "Acting parties", cell: (h) => <RootParties roots={h.roots} /> },
    {
      id: "templates",
      header: "Templates",
      cell: (h) =>
        h.templates.length === 0 ? <span className={styles.muted}>none</span> : <span title={h.templates.join("\n")}>{templateList(h.templates)}</span>,
    },
    { id: "witnesses", header: "Witnesses", cell: (h) => <Parties ids={h.witnesses.slice(0, 3)} /> },
    {
      id: "command",
      header: "Command id",
      cell: (h) => (h.commandId ? <Id value={h.commandId} head={10} tail={6} what="the command id" /> : <span className={styles.muted}>none</span>),
    },
  ];

  const indexOnly = page?.source !== "node";
  const known = status !== null && (status.state === "live" || status.state === "lagging");
  const hidden = page?.hiddenAutomation ?? null;
  const empty =
    page === undefined || page.headers.length > 0
      ? null
      : hidden !== null && hidden > 0
        ? `${describeHidden(hidden)}, and nothing else here. Turn off "Hide network automation" to list them.`
        : !indexOnly
          ? "The node has no updates in this range."
          : known
            ? after !== null
              ? `No updates${party ? " this party witnessed" : ""} after offset ${after} yet. New ones appear here as they arrive.`
              : party
                ? "No updates this party witnessed in the index."
                : "No updates yet."
            : "None in the index. The collector is not up to date, so there may be updates it has not read.";
  // The source and coverage of the list, said next to it.
  const description =
    page?.source === "node"
      ? page.collector.lastOffset === null
        ? "Read from the node, because Sandtable has not indexed this unit yet."
        : "Read from the node, because these updates are older than anything in the index."
      : status !== null && collectorIsCurrent(status)
        ? describeCoverage(status).join(" ")
        : "From Sandtable's index of this unit.";
  const whose = party === null ? "" : partyLabel(nav, page?.party ?? party);
  const first = page?.headers[0]?.offset;
  const last = page?.headers[page.headers.length - 1]?.offset;

  return (
    <div className={styles.stack}>
      <CollectorNote status={status} />
      <RefreshNote query={query} />
      {after !== null ? (
        <div className={styles.sinceLine} role="status">
          <span>
            Only {unit}'s updates after offset <span className={styles.mono}>{after}</span>
            {party ? ` that ${whose} witnessed` : ""}.
            {page && page.after === after
              ? ` ${page.headers.length === 0 ? "None so far" : `${count(page.headers.length, "update")}${page.nextBefore === null ? "" : " or more"}`}.`
              : ""}
          </span>
          <Button size="sm" variant="ghost" onClick={() => onPage(null, null)}>
            Show every update
          </Button>
        </div>
      ) : null}
      {party === null ? <AutomationSwitch hide={hide} hidden={hidden} where="on this page" onChange={(next) => onAutomation(!next)} /> : null}
      <Card
        title={party ? `Updates ${whose} witnessed` : "Updates"}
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
              {picked.length === 0 ? "Pick updates for the privacy view" : `Privacy view of ${picked.length} ${picked.length === 1 ? "update" : "updates"}`}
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
              <Button size="sm" icon="chevron-left" disabled={before === null} onClick={() => onPage(null, after)}>
                Newest
              </Button>
              <Button
                size="sm"
                iconEnd="chevron-right"
                disabled={page?.nextBefore === null || page === undefined}
                onClick={() => page && onPage(page.nextBefore, after)}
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
          caption={party ? `Updates of ${unit} that ${whose} witnessed` : `Updates of ${unit}`}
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
