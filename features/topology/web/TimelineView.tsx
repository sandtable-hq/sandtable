// The topology transaction timeline: every transaction in every store the nodes hold, newest first,
// keyed by store, mapping kind, mapping key, and serial. Each row says which nodes hold it, which
// read the same store and do not hold it yet, and which could not be read.

import { TOPOLOGY_MAPPING_KINDS, type ScreenProps } from "@sandtable/model";
import { Badge, Callout, Card, EmptyState, Id, IconButton, KeyValue, SelectField, Table, TextField, type Column } from "@sandtable/ui";
import {
  describeMapping,
  filterTimelineEntries,
  MAPPING_LABELS,
  presentPropagation,
  readSentence,
  shortId,
  storeLabel,
  type TimelineEntry,
  type TopologyTimeline,
} from "../shared/index.ts";
import { QueryState, useReveal, useSearch, useViewQuery, type Search } from "./parts.tsx";
import { time } from "./views.ts";
import styles from "./Topology.module.css";

// Rows drawn at once. The rest are counted, and the filters narrow them.
const SHOWN = 300;

export function TimelineView({ ctx, route }: ScreenProps) {
  const query = useViewQuery(ctx, "transactions");
  const search = useSearch(ctx, route);
  return (
    <div className={styles.view}>
      <QueryState query={query} what="Transactions">
        {(timeline) => <Timeline timeline={timeline} search={search} />}
      </QueryState>
    </div>
  );
}

function Timeline({ timeline, search }: { timeline: TopologyTimeline; search: Search }) {
  const filter = { store: search.get("store"), mapping: search.get("mapping"), unit: search.get("unit"), text: search.get("q") };
  const entries = filterTimelineEntries(timeline.entries, filter);
  const selected = timeline.entries.find((entry) => entry.id === search.get("entry")) ?? null;
  const stores = new Map(timeline.stores.map((store) => [store.key, store]));
  const label = (id: string): string => timeline.readers.find((reader) => reader.id === id)?.label ?? id;
  // A synchronizer store is named by its id, which is long: the short form, with the whole label as the tooltip.
  const shortStore = (key: string): string => {
    const store = stores.get(key);
    return store?.kind === "synchronizer" ? `Synchronizer ${shortId(store.synchronizerId ?? store.key)}` : storeLabel(store, key);
  };
  const units = [...new Set(timeline.readers.map((reader) => reader.unit))];
  const unread = timeline.readers.filter((reader) => reader.read.state !== "ok");
  const reveal = useReveal(selected?.id ?? null);
  const filtered = filter.store !== "" || filter.mapping !== "" || filter.unit !== "" || filter.text !== "";

  const columns: Column<TimelineEntry>[] = [
    {
      id: "when",
      header: "Valid from",
      width: "96px",
      numeric: true,
      align: "start",
      cell: (entry) => (
        <span
          title={`${entry.validFrom}${entry.validUntil === null ? "" : `, until ${entry.validUntil}`}`}
          className={entry.validUntil === null ? undefined : styles.ended}
        >
          {time(entry.validFrom)}
        </span>
      ),
    },
    {
      id: "mapping",
      header: "Mapping",
      width: "184px",
      cell: (entry) => (
        <div className={styles.stack}>
          <span className={styles.unitName}>{MAPPING_LABELS[entry.mapping]}</span>
          <span className={styles.change}>
            <span className={styles.muted}>serial {entry.serial}</span>
            {entry.operation === "remove" ? (
              <Badge tone="warn" size="sm" title="This transaction removes the mapping.">
                remove
              </Badge>
            ) : (
              <span className={styles.muted} title="This transaction adds the mapping or replaces its earlier serial.">
                · add or replace
              </span>
            )}
            {entry.validUntil !== null ? (
              <Badge tone="neutral" glyph="struck" size="sm" title={`Replaced or removed at ${entry.validUntil}, on ${label(entry.seenBy[0] ?? "")}.`}>
                ended
              </Badge>
            ) : null}
          </span>
        </div>
      ),
    },
    {
      id: "what",
      header: "What it says",
      cell: (entry) => (
        <div className={styles.stack}>
          <span className={styles.what}>{describeMapping(entry.content)}</span>
          {filter.store === "" ? (
            <span className={styles.muted} title={storeLabel(stores.get(entry.store), entry.store)}>
              {shortStore(entry.store)}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      id: "nodes",
      header: "Held by",
      width: "148px",
      cell: (entry) => {
        const p = presentPropagation(entry, label);
        return (
          <Badge tone={p.tone} glyph={p.glyph} size="sm" title={p.title}>
            {p.label}
          </Badge>
        );
      },
    },
  ];

  return (
    <>
      {unread.length > 0 || timeline.failures.length > 0 ? (
        <Callout tone="unknown" glyph="question" title="Some of the topology is unknown" role="status">
          <ul>
            {unread.map((reader) => (
              <li key={reader.id}>{readSentence(reader.label, reader.read)}</li>
            ))}
            {timeline.failures.slice(0, 8).map((failure) => (
              <li key={`${failure.reader} ${failure.store} ${failure.mapping}`}>
                {readSentence(`${label(failure.reader)}'s ${MAPPING_LABELS[failure.mapping].toLowerCase()} in ${shortStore(failure.store)}`, failure.read)}
              </li>
            ))}
          </ul>
          <p>Rows on those nodes are shown as unknown, never as missing.</p>
        </Callout>
      ) : null}
      <div className={styles.layout}>
        <Card
          title={
            <>
              Topology transactions <span className={styles.count}>{timeline.entries.length}</span>
            </>
          }
          description="Newest first, in every store the nodes hold."
          flush
          footer={
            <p className={styles.footnote}>
              {entries.length > SHOWN
                ? `The newest ${SHOWN} of ${entries.length} matching transactions.`
                : `${entries.length} of ${timeline.entries.length} transactions.`}{" "}
              Select one for its details.
            </p>
          }
        >
          <div className={styles.toolbar}>
            <SelectField
              className={styles.filter}
              label="Store"
              value={filter.store}
              onChange={(event) => search.set("store", event.target.value)}
              options={[{ value: "", label: "Every store" }, ...timeline.stores.map((store) => ({ value: store.key, label: shortStore(store.key) }))]}
            />
            <SelectField
              className={styles.filter}
              label="Mapping"
              value={filter.mapping}
              onChange={(event) => search.set("mapping", event.target.value)}
              options={[{ value: "", label: "Every mapping" }, ...TOPOLOGY_MAPPING_KINDS.map((kind) => ({ value: kind, label: MAPPING_LABELS[kind] }))]}
            />
            <SelectField
              className={styles.filter}
              label="Names unit"
              value={filter.unit}
              onChange={(event) => search.set("unit", event.target.value)}
              options={[{ value: "", label: "Any unit" }, ...units.map((unit) => ({ value: unit, label: unit }))]}
            />
            <TextField
              className={styles.filterSearch}
              label="Search"
              placeholder="Key, party, or participant"
              value={filter.text}
              onChange={(event) => search.set("q", event.target.value)}
              type="search"
            />
          </div>
          <Table
            caption="Topology transactions, newest first"
            hideCaption
            dense
            columns={columns}
            rows={entries.slice(0, SHOWN)}
            rowKey={(entry) => entry.id}
            selectedKey={selected?.id ?? null}
            onRowSelect={(entry) => search.set("entry", entry.id === selected?.id ? "" : entry.id)}
            maxHeight="min(64vh, 680px)"
            empty={
              timeline.entries.length === 0 || !filtered ? (
                <EmptyState
                  compact
                  icon="topology"
                  title="No topology transaction was read"
                  description="Transactions appear here once a node's stores are read."
                />
              ) : (
                <EmptyState compact icon="search" title="No transaction matches" description="Change the store, the mapping, the unit, or the search." />
              )
            }
          />
        </Card>
        <div className={styles.column}>
          {selected ? (
            <div ref={reveal} className={styles.reveal}>
              <EntryDetails
                entry={selected}
                label={label}
                storeName={storeLabel(stores.get(selected.store), selected.store)}
                onClose={() => search.set("entry", "")}
              />
            </div>
          ) : (
            <Card>
              <EmptyState
                compact
                icon="topology"
                title="No transaction selected"
                description="Select one for its store, key, serial, signatures, and hash, and the nodes that hold it."
              />
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function EntryDetails({
  entry,
  label,
  storeName,
  onClose,
}: {
  entry: TimelineEntry;
  label: (reader: string) => string;
  storeName: string;
  onClose: () => void;
}) {
  const list = (readers: readonly string[]) => (readers.length === 0 ? <span className={styles.muted}>none</span> : readers.map(label).join(", "));
  return (
    <Card
      title={MAPPING_LABELS[entry.mapping]}
      description={describeMapping(entry.content)}
      actions={<IconButton icon="x" size="sm" label="Close the transaction" onClick={onClose} />}
    >
      <div className={styles.details}>
        <KeyValue
          items={[
            { label: "Store", value: storeName },
            { label: "Key", value: <Id value={entry.key} what="the mapping key" head={18} tail={6} /> },
            { label: "Serial", value: entry.serial },
            { label: "Sequenced", value: entry.sequenced ?? <span className={styles.muted}>not reported</span>, mono: entry.sequenced !== null },
            { label: "Valid from", value: entry.validFrom, mono: true },
            { label: "Valid until", value: entry.validUntil ?? "in effect", mono: entry.validUntil !== null },
            {
              label: "Signed by",
              value:
                entry.signedBy.length === 0 ? (
                  <span className={styles.muted}>none listed</span>
                ) : (
                  <ul className={styles.plain}>
                    {entry.signedBy.map((key) => (
                      <li key={key}>
                        <Id value={key} what="the signing key" head={12} tail={4} />
                      </li>
                    ))}
                  </ul>
                ),
            },
            { label: "Hash", value: <Id value={entry.hash} what="the transaction hash" head={12} tail={6} /> },
            { label: "Names units", value: entry.units.length === 0 ? "none of this network's" : entry.units.join(", ") },
          ]}
        />
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Where it is</h3>
          <KeyValue
            items={[
              { label: "Held by", value: list(entry.seenBy) },
              { label: "Not yet on", value: list(entry.missingAt) },
              { label: "Unknown on", value: list(entry.unknownAt) },
              ...(entry.conflicting.length > 0 ? [{ label: "Other hash on", value: list(entry.conflicting) }] : []),
            ]}
          />
        </section>
      </div>
    </Card>
  );
}
