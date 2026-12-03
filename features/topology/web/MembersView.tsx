// Synchronizer members: each synchronizer's sequencers, mediators, and participants, from the
// topology state in effect on every node that holds the synchronizer's store. Each member says
// which nodes list it, which read the same state and do not list it yet, and which could not be
// read: unknown is never drawn as missing.

import type { ReactNode } from "react";
import { Badge, Callout, Card, EmptyState, Id, SelectField, Table, type Column } from "@sandtable/ui";
import type { ScreenProps } from "@sandtable/model";
import {
  memberLabel,
  presentPropagation,
  presentRead,
  readSentence,
  shortId,
  type AdminReader,
  type MemberRow,
  type SynchronizerMembers,
  type TopologyMembers,
} from "../shared/index.ts";
import { QueryState, useSearch, useViewQuery } from "./parts.tsx";
import { time } from "./views.ts";
import styles from "./Topology.module.css";

export function MembersView({ ctx, route }: ScreenProps) {
  const query = useViewQuery(ctx, "members");
  const search = useSearch(ctx, route);
  return (
    <div className={styles.view}>
      <QueryState query={query} what="Members">
        {(members) => <Members members={members} synchronizer={search.get("synchronizer")} onSynchronizer={(value) => search.set("synchronizer", value)} />}
      </QueryState>
    </div>
  );
}

function Members({ members, synchronizer, onSynchronizer }: { members: TopologyMembers; synchronizer: string; onSynchronizer: (value: string) => void }) {
  const unread = members.readers.filter((reader) => reader.read.state !== "ok");
  const shown = members.synchronizers.find((entry) => entry.synchronizerId === synchronizer) ?? members.synchronizers[0] ?? null;
  const label = (id: string): string => members.readers.find((reader) => reader.id === id)?.label ?? id;
  const anyRead = members.readers.some((reader) => reader.read.state === "ok");
  return (
    <>
      {unread.length > 0 ? (
        <Callout tone="unknown" glyph="question" title={`${unread.length === 1 ? "One node was" : `${unread.length} nodes were`} not read`} role="status">
          <ul>
            {unread.map((reader) => (
              <li key={reader.id}>{readSentence(reader.label, reader.read)}</li>
            ))}
          </ul>
          <p>On these nodes, each member shows as unknown rather than missing.</p>
        </Callout>
      ) : null}
      {members.failures.length > 0 ? (
        <Callout
          tone="unknown"
          glyph="question"
          title={`${members.failures.length === 1 ? "One list" : `${members.failures.length} lists`} could not be read`}
          role="status"
        >
          <ul>
            {members.failures.slice(0, 8).map((failure) => (
              <li key={`${failure.reader} ${failure.store} ${failure.mapping}`}>
                {readSentence(`${label(failure.reader)}'s ${failure.mapping} list`, failure.read)}
              </li>
            ))}
          </ul>
        </Callout>
      ) : null}
      <div className={styles.layout}>
        {shown === null ? (
          anyRead ? (
            <Card title="Synchronizers">
              <EmptyState compact icon="topology" title="No synchronizer yet" description="No node holds a synchronizer's store yet." />
            </Card>
          ) : (
            // Nothing was read: the synchronizers are unknown, not absent.
            <Callout tone="unknown" glyph="question" title="Synchronizers unknown" role="status">
              No node could be read, so the synchronizers are unknown.
            </Callout>
          )
        ) : (
          <Synchronizer
            entry={shown}
            label={label}
            actions={
              members.synchronizers.length > 1 ? (
                <SelectField
                  className={styles.select}
                  label="Synchronizer"
                  value={shown.synchronizerId}
                  onChange={(event) => onSynchronizer(event.target.value)}
                  options={members.synchronizers.map((entry) => ({ value: entry.synchronizerId, label: shortId(entry.synchronizerId) }))}
                />
              ) : null
            }
          />
        )}
        <ReadersPanel readers={members.readers} />
      </div>
    </>
  );
}

// Column widths shared by the three tables, so their columns line up under each other.
const WIDTH = { detail: "16%", since: "112px", listed: "180px" } as const;

function Synchronizer({ entry, label, actions }: { entry: SynchronizerMembers; label: (reader: string) => string; actions: ReactNode }) {
  const propagation: Column<MemberRow> = {
    id: "nodes",
    header: "Listed by",
    width: WIDTH.listed,
    cell: (row) => {
      const p = presentPropagation(row, label);
      return (
        <Badge tone={p.tone} glyph={p.glyph} size="sm" title={p.title}>
          {p.label}
        </Badge>
      );
    },
  };
  const since: Column<MemberRow> = {
    id: "since",
    header: "Since",
    width: WIDTH.since,
    numeric: true,
    cell: (row) =>
      row.since === null ? <span className={styles.muted}>unknown</span> : <span title={`${row.since}, serial ${row.serial ?? "?"}`}>{time(row.since)}</span>,
  };
  const member: Column<MemberRow> = {
    id: "member",
    header: "Member",
    cell: (row) => (
      <div className={styles.stack}>
        <span className={styles.name}>
          <span className={styles.nameText}>{memberLabel(row)}</span>
          {row.origin === "foreign" ? (
            <Badge tone="neutral" size="sm" title="A participant this network does not know.">
              foreign
            </Badge>
          ) : null}
        </span>
        <Id value={row.member} what={`the member id of ${memberLabel(row)}`} head={18} tail={6} className={styles.subId} />
      </div>
    ),
  };
  const standing: Column<MemberRow> = { id: "standing", header: "Standing", width: WIDTH.detail, cell: (row) => row.standing ?? "" };
  const group: Column<MemberRow> = { id: "group", header: "Group", width: "72px", numeric: true, cell: (row) => row.group ?? "" };
  const flags: Column<MemberRow> = {
    id: "flags",
    header: "Feature flags",
    width: WIDTH.detail,
    cell: (row) => (row.featureFlags.length === 0 ? <span className={styles.muted}>none</span> : row.featureFlags.join(", ")),
  };
  const table = (title: string, rows: readonly MemberRow[], columns: Column<MemberRow>[], empty: string) => (
    <section className={styles.subtable} aria-label={title}>
      <h3 className={styles.tableTitle}>
        {title} <span className={styles.count}>{rows.length}</span>
      </h3>
      <Table caption={title} hideCaption dense columns={columns} rows={rows} rowKey={(row) => row.id} empty={empty} />
    </section>
  );
  return (
    <Card
      title={
        <span className={styles.titleId}>
          Synchronizer <Id value={entry.synchronizerId} what="the synchronizer id" head={16} tail={6} />
        </span>
      }
      description={`Read from the topology state in effect on ${entry.readers.map(label).join(", ")}. A member that some of them do not list yet is still propagating.`}
      flush
      actions={actions}
    >
      {table("Sequencers", entry.sequencers, [member, standing, since, propagation], "No sequencer state was read.")}
      {table("Mediators", entry.mediators, [member, group, standing, since, propagation], "No mediator state was read.")}
      {table("Participants", entry.participants, [member, flags, since, propagation], "No trust certificate was read.")}
    </Card>
  );
}

function ReadersPanel({ readers }: { readers: readonly AdminReader[] }) {
  const columns: Column<AdminReader>[] = [
    { id: "node", header: "Node", cell: (reader) => <span className={styles.unitName}>{reader.label}</span> },
    {
      id: "read",
      header: "Read",
      cell: (reader) => {
        const p = presentRead(reader.label, reader.read);
        return (
          <Badge tone={p.tone} glyph={p.glyph} size="sm" title={p.title}>
            {p.label}
          </Badge>
        );
      },
    },
    {
      id: "stores",
      header: "Stores",
      numeric: true,
      cell: (reader) => (reader.read.state === "ok" ? reader.stores.length : <span className={styles.muted}>unknown</span>),
    },
  ];
  return (
    <div className={styles.column}>
      <Card title="Nodes read" description="Each node whose Admin API was asked, and how it went." flush>
        <Table
          caption="Nodes whose Admin API was read"
          hideCaption
          dense
          columns={columns}
          rows={readers}
          rowKey={(reader) => reader.id}
          empty="No node to read."
        />
      </Card>
    </div>
  );
}
