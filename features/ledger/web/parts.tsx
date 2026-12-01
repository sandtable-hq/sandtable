// Small pieces the ledger screens share. Logic lives in shared/view.ts.

import type { ReactNode } from "react";
import { Badge, Button, Callout, Id, KeyValue, Skeleton, VisuallyHidden, type IconName, type KeyValueItem } from "@sandtable/ui";
import type { QueryResult, UpdateKind } from "@sandtable/model";
import { describeCoverage, formatJson, partyIdHead, presentCollector, shortParty, type LedgerCollectorStatus } from "../shared/index.ts";
import styles from "./LedgerScreen.module.css";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatTime(iso: string | null): string {
  if (iso === null) return "an unknown time";
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms).toLocaleString();
}

export function CollectorBadge({ status, size = "sm" }: { status: LedgerCollectorStatus | null; size?: "sm" | "md" }) {
  if (!status) {
    return (
      <Badge tone="unknown" glyph="question" size={size} title="The collector's state is not known.">
        unknown
      </Badge>
    );
  }
  const p = presentCollector(status.state);
  const title = [p.meaning, status.detail, status.error].filter((part): part is string => part !== null && part !== "").join(" ");
  return (
    <Badge tone={p.tone} glyph={p.glyph} size={size} title={title}>
      {p.label}
    </Badge>
  );
}

const UPDATE_KINDS: Record<UpdateKind, { icon: IconName | undefined; meaning: string }> = {
  transaction: { icon: undefined, meaning: "Contracts created, exercised, or archived" },
  reassignment: { icon: "transfer", meaning: "A contract moved from one synchronizer to another" },
  topology: { icon: "topology", meaning: "A change to the synchronizer's topology, such as a party hosted on a participant" },
};

// An update's kind as a neutral pill. Reassignments and topology changes also have an icon, so the
// rarer kinds stand out in a list of transactions by more than their word.
export function UpdateKindBadge({ kind }: { kind: UpdateKind }) {
  const p = UPDATE_KINDS[kind];
  return (
    <Badge tone="neutral" size="sm" icon={p.icon} title={p.meaning}>
      {kind}
    </Badge>
  );
}

// Whether a collector's data is current. When it is, its coverage is a quiet line next to the list;
// otherwise CollectorNote says what is missing.
export function collectorIsCurrent(status: LedgerCollectorStatus | null): boolean {
  return status !== null && presentCollector(status.state).data === "current" && !status.prunedGap && !status.departed;
}

// What the collector's state means for the list next to it. Silent when the data is current: the
// list's card says its coverage then.
export function CollectorNote({ status }: { status: LedgerCollectorStatus | null }) {
  if (!status) {
    return (
      <Callout tone="unknown" title="The collector's state is not known">
        <p className={styles.reason}>Whether this list is complete is unknown until the collector statuses load.</p>
      </Callout>
    );
  }
  if (collectorIsCurrent(status)) return null;
  const p = presentCollector(status.state);
  const coverage = describeCoverage(status);
  return (
    <Callout tone={p.tone} glyph={p.glyph} title={`Collector ${p.label}`} role="status">
      <div className={styles.stackTight}>
        <p className={styles.reason}>{p.meaning}</p>
        {status.detail && status.detail !== status.error ? <p className={styles.reason}>{status.detail}</p> : null}
        {status.error ? <p className={styles.mono}>{status.error}</p> : null}
        {coverage.map((line) => (
          <p key={line} className={styles.reason}>
            {line}
          </p>
        ))}
        {status.updatedAt ? <p className={styles.muted}>Last change {formatTime(status.updatedAt)}.</p> : null}
      </div>
    </Callout>
  );
}

// Shown when a refresh failed but earlier data is still on screen.
export function RefreshNote<T>({ query }: { query: QueryResult<T> }) {
  if (query.error === undefined || query.error === null || query.data === undefined) return null;
  return (
    <Callout
      tone="warn"
      title="Could not refresh"
      role="status"
      actions={
        <Button size="sm" icon="refresh" onClick={query.refetch}>
          Try again
        </Button>
      }
    >
      <p className={styles.reason}>
        {errorMessage(query.error)} What is shown arrived at {query.updatedAt === null ? "an unknown time" : new Date(query.updatedAt).toLocaleTimeString()},
        and anything newer is unknown.
      </p>
    </Callout>
  );
}

// A query with no data yet: loading, in the shape of what loads, or failed. A failure is unknown,
// never empty.
export function Pending<T>({ query, what, lines = 4 }: { query: QueryResult<T>; what: string; lines?: number }) {
  if (query.status === "error") {
    return (
      <Callout
        tone="unknown"
        title={`${capitalize(what)} unknown`}
        role="alert"
        actions={
          <Button size="sm" icon="refresh" onClick={query.refetch}>
            Try again
          </Button>
        }
      >
        <p className={styles.reason}>{errorMessage(query.error)}</p>
      </Callout>
    );
  }
  return (
    <div className={styles.stack} aria-busy="true">
      <VisuallyHidden>
        <span role="status">Loading {what}…</span>
      </VisuallyHidden>
      <Skeleton width="40%" />
      <Skeleton lines={lines} />
    </div>
  );
}

export function Json({ value }: { value: unknown }) {
  return <pre className={styles.json}>{formatJson(value)}</pre>;
}

export function PartyName({ id, onSelect }: { id: string; onSelect?: ((party: string) => void) | undefined }) {
  if (!onSelect) return <Id value={id} head={partyIdHead(id)} tail={0} copy={false} />;
  return (
    <button type="button" className={styles.partyLink} title={`View as ${id}`} onClick={() => onSelect(id)}>
      {shortParty(id)}
    </button>
  );
}

export function Parties({ ids, onSelect }: { ids: readonly string[]; onSelect?: ((party: string) => void) | undefined }) {
  if (ids.length === 0) return <span className={styles.muted}>none</span>;
  return (
    <span className={styles.parties}>
      {ids.map((id) => (
        <PartyName key={id} id={id} onSelect={onSelect} />
      ))}
    </span>
  );
}

// Labeled facts, as the kit's key-value list.
export function Facts({ items, layout = "columns" }: { items: [string, ReactNode][]; layout?: "columns" | "stacked" }) {
  const list: KeyValueItem[] = items.map(([label, value]) => ({ label, value, key: label }));
  return <KeyValue items={list} layout={layout} />;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
