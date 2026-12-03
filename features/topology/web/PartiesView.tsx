// Party hosting: every party the network's participants know, and the units that host it. A unit
// that was not read is shown as unknown next to each party, never as not hosting it.

import { Badge, Callout, Card, EmptyState, Id, IconButton, KeyValue, SelectField, Table, TextField, type Column } from "@sandtable/ui";
import type { AppFilter, ScreenProps } from "@sandtable/model";
import {
  filterParties,
  hostingBadges,
  hostingSentence,
  presentRead,
  readProblems,
  readSentence,
  type PartyHosting,
  type PartyRow,
  type UnitRead,
} from "../shared/index.ts";
import { QueryState, stopButtonClick, useReveal, useSearch, useViewQuery, type Search } from "./parts.tsx";
import styles from "./Topology.module.css";

export function PartiesView({ ctx, route }: ScreenProps) {
  const query = useViewQuery(ctx, "parties");
  const search = useSearch(ctx, route);
  const filter = ctx.useAppFilter();
  return (
    <div className={styles.view}>
      <QueryState query={query} what="Party hosting">
        {(hosting) => <Hosting hosting={hosting} search={search} filter={filter} />}
      </QueryState>
    </div>
  );
}

function Hosting({ hosting, search, filter }: { hosting: PartyHosting; search: Search; filter: AppFilter }) {
  const text = search.get("q");
  const unit = search.get("unit");
  const selectedId = search.get("party");
  // The app filter keeps the parties its apps declare and those hosted on their validators.
  const rows = filterParties(hosting.parties, { text, unit }).filter((row) => filter.showsParty(row.party, row.hostedOn));
  const selected = hosting.parties.find((row) => row.party === selectedId) ?? null;
  const problems = readProblems(hosting.units, "parties");
  const reveal = useReveal(selected?.party ?? null);

  const columns: Column<PartyRow>[] = [
    { id: "party", header: "Party", cell: (row) => <PartyName row={row} /> },
    { id: "hosts", header: "Hosted on", cell: (row) => <HostingBadges row={row} />, width: "42%" },
  ];

  return (
    <>
      {problems.length > 0 ? (
        <Callout
          tone="unknown"
          glyph="question"
          title={`Hosting on ${problems.length === 1 ? "one unit is" : `${problems.length} units is`} unknown`}
          role="status"
        >
          <ul>
            {problems.map((problem) => (
              <li key={problem.unit}>{problem.sentence}</li>
            ))}
          </ul>
          <p>Every participant knows every party, so their parties are still listed. Whether those units host them is unknown.</p>
        </Callout>
      ) : null}
      <div className={styles.layout}>
        <Card
          title={
            <>
              Parties <span className={styles.count}>{hosting.parties.length}</span>
            </>
          }
          flush
          footer={
            <p className={styles.footnote}>
              {rows.length === hosting.parties.length ? `${rows.length} parties.` : `${rows.length} of ${hosting.parties.length} parties match.`} Select one to
              see the participants that host it.
            </p>
          }
        >
          <div className={styles.toolbar}>
            <TextField
              className={styles.grow}
              label="Search"
              placeholder="Alias or party id"
              value={text}
              onChange={(event) => search.set("q", event.target.value)}
              type="search"
            />
            <SelectField
              className={styles.select}
              label="Hosted on"
              value={unit}
              onChange={(event) => search.set("unit", event.target.value)}
              options={[{ value: "", label: "Any unit" }, ...hosting.units.map((u) => ({ value: u.unit, label: u.unit }))]}
            />
          </div>
          <Table
            caption="Parties and the units that host them"
            hideCaption
            columns={columns}
            rows={rows}
            rowKey={(row) => row.party}
            selectedKey={selected?.party ?? null}
            onRowSelect={(row) => search.set("party", row.party === selectedId ? "" : row.party)}
            maxHeight="min(68vh, 720px)"
            empty={
              hosting.parties.length === 0 ? (
                <EmptyState compact icon="topology" title="No party is known yet" description="Parties appear here once a participant allocates them." />
              ) : (
                <EmptyState compact icon="search" title="No party matches" description="Change the search or the unit." />
              )
            }
          />
        </Card>
        <div className={styles.column}>
          {selected ? (
            <div ref={reveal} className={styles.reveal}>
              <PartyDetails row={selected} units={hosting.units} onClose={() => search.set("party", "")} />
            </div>
          ) : null}
          <UnitsPanel units={hosting.units.filter((read) => filter.showsUnit(read.unit))} />
        </div>
      </div>
    </>
  );
}

function PartyName({ row }: { row: PartyRow }) {
  return (
    <div className={styles.stack}>
      <span className={styles.name}>
        <span className={styles.nameText}>{row.alias ?? row.hint}</span>
        {row.alias !== null && row.inSpec === false ? (
          <Badge tone="neutral" size="sm" title="Made in the UI or CLI rather than declared in the spec.">
            not in spec
          </Badge>
        ) : null}
        {row.operatorOf !== null ? <span className={styles.muted}>operator of {row.operatorOf}</span> : null}
      </span>
      <span onClick={stopButtonClick}>
        <Id value={row.party} what={`the party id of ${row.alias ?? row.hint}`} head={16} tail={6} className={styles.subId} />
      </span>
    </div>
  );
}

function HostingBadges({ row }: { row: PartyRow }) {
  const badges = hostingBadges(row);
  if (badges.length === 0) return <span className={styles.muted}>no unit of this network</span>;
  return (
    <span className={styles.badges}>
      {badges.map((badge) => (
        <Badge
          key={badge.label}
          tone={badge.state === "hosts" ? "ok" : "unknown"}
          glyph={badge.state === "hosts" ? "dot" : "question"}
          size="sm"
          title={badge.title}
        >
          {badge.label}
        </Badge>
      ))}
    </span>
  );
}

function PartyDetails({ row, units, onClose }: { row: PartyRow; units: readonly UnitRead[]; onClose: () => void }) {
  const byUnit = new Map(units.map((unit) => [unit.unit, unit]));
  return (
    <Card
      title={row.alias ?? row.hint}
      description={hostingSentence(row)}
      actions={<IconButton icon="x" size="sm" label="Close the party" onClick={onClose} />}
    >
      <div className={styles.details}>
        <KeyValue
          items={[
            { label: "Party id", value: <Id value={row.party} what="the party id" head={18} tail={6} /> },
            { label: "Alias", value: row.alias === null ? "none" : `${row.alias}, on ${row.aliasOn ?? "an unknown unit"}` },
            { label: "In the spec", value: row.inSpec === null ? "unknown, because the spec could not be read" : row.inSpec ? "yes" : "no" },
            ...(row.operatorOf !== null ? [{ label: "Operator of", value: `${row.operatorOf}'s validator app` }] : []),
          ]}
        />
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Hosting participants</h3>
          {row.hostedOn.length === 0 ? (
            <p className={styles.muted}>None of the units that were read.</p>
          ) : (
            <ul className={styles.plain}>
              {row.hostedOn.map((unit) => {
                const participant = byUnit.get(unit)?.participantId ?? null;
                return (
                  <li key={unit} className={styles.hostRow}>
                    <span className={styles.unitName}>{unit}</span>
                    {participant === null ? (
                      <span className={styles.muted}>participant id unknown</span>
                    ) : (
                      <Id value={participant} what={`the participant id of ${unit}`} head={14} tail={6} />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {row.unknownOn.length > 0 ? (
          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>Unknown on</h3>
            <ul className={styles.plain}>
              {row.unknownOn.map((unit) => {
                const read = byUnit.get(unit);
                return <li key={unit}>{read ? readSentence(unit, read.parties) : `${unit} was not read.`}</li>;
              })}
            </ul>
          </section>
        ) : null}
      </div>
    </Card>
  );
}

function UnitsPanel({ units }: { units: readonly UnitRead[] }) {
  const columns: Column<UnitRead>[] = [
    {
      id: "unit",
      header: "Unit and participant",
      cell: (u) => (
        <div className={styles.stack}>
          <span className={styles.unitName}>{u.unit}</span>
          {u.participantId === null ? (
            <span className={styles.subText}>participant unknown</span>
          ) : (
            <Id value={u.participantId} what={`the participant id of ${u.unit}`} head={12} tail={4} className={styles.subId} />
          )}
        </div>
      ),
    },
    {
      id: "read",
      header: "Read",
      cell: (u) => {
        const p = presentRead(u.unit, u.parties);
        return (
          <Badge tone={p.tone} glyph={p.glyph} size="sm" title={p.title}>
            {p.label}
          </Badge>
        );
      },
    },
    { id: "hosted", header: "Hosts", numeric: true, cell: (u) => (u.hosted === null ? <span className={styles.muted}>unknown</span> : u.hosted) },
  ];
  return (
    <Card title="Participants" description="Each unit with a participant, and how reading its parties went." flush>
      <Table
        caption="Units with a participant, and how reading them went"
        hideCaption
        dense
        columns={columns}
        rows={units}
        rowKey={(u) => u.unit}
        empty="No unit has a participant yet."
      />
    </Card>
  );
}
