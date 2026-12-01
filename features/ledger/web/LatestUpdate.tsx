// `updates/latest[?after=<offset>]`: the newest update on a unit, for the whole validator or one
// party, after an offset, such as the one a guide step started at. It is found once and kept while
// the page is open, so what is shown does not change under the reader; a newer one is offered. When
// there is none yet, the page says so and waits: the collectors' events mark the query stale when
// the unit stores new updates, and it is read again.

import { useState } from "react";
import { Button, Callout, Card, EmptyState } from "@sandtable/ui";
import type { WebContext } from "@sandtable/model";
import { ledgerKeys, ledgerRoutes, shortId } from "../shared/index.ts";
import { CollectorNote, partyLabel, Pending, useLedgerNav } from "./parts.tsx";
import { UpdateView } from "./UpdateView.tsx";
import styles from "./LedgerScreen.module.css";

interface LatestUpdateProps {
  ctx: WebContext;
  unit: string;
  party: string | null;
  after: number | null;
  onBack: () => void;
  onViewAs: (party: string | null) => void;
  onOpenOn: (unit: string, updateId: string) => void;
}

export function LatestUpdate({ ctx, unit, party, after, onBack, onViewAs, onOpenOn }: LatestUpdateProps) {
  const query = ctx.useQuery(ledgerKeys.latest(unit, party, after), (signal) =>
    ctx.api.call(ledgerRoutes.updates, { params: { unit }, body: { after: after ?? undefined, party: party ?? undefined, limit: 1 }, signal }),
  );
  // The update this page resolved to, kept while it is open.
  const [pinned, setPinned] = useState<{ key: string; updateId: string; offset: number } | null>(null);
  const key = `${unit}|${party ?? ""}|${after ?? ""}`;
  const newest = query.data?.headers[0] ?? null;
  const current = pinned !== null && pinned.key === key ? pinned : null;
  if (current === null && newest !== null) {
    // Resolving is a state change during render, which React allows for derived state.
    setPinned({ key, updateId: newest.updateId, offset: newest.offset });
  }
  const nav = useLedgerNav();
  const since = after === null ? "" : ` after offset ${after}`;
  const whose = party === null ? "" : ` that ${partyLabel(nav, party)} witnessed`;

  if (current === null) {
    if (query.data === undefined) return <Pending query={query} what="the newest update" lines={6} />;
    const collector = query.data.collector;
    const following = collector.state === "live" || collector.state === "lagging";
    return (
      <div className={styles.stack}>
        <CollectorNote status={collector} />
        <Card title="Waiting for an update" description={`The newest update on ${unit}${whose}${since}.`}>
          <EmptyState
            compact
            icon="ledger"
            title={`No update${whose}${since} yet`}
            description={
              following
                ? "This page opens it as soon as Sandtable's collector reads one: run the step that makes it, and keep this page open."
                : "Sandtable's collector of this unit is not up to date, so one may exist that it has not read yet. This page opens it once the collector reads it."
            }
            actions={
              <Button variant="ghost" icon="chevron-left" onClick={onBack}>
                Back to the list
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  const newer = newest !== null && newest.updateId !== current.updateId && newest.offset > current.offset ? newest : null;
  const note = (
    <div className={styles.stackTight}>
      <p className={styles.sinceLine} role="status">
        <span>
          The newest update on {unit}
          {whose}
          {since}, as this page found it: offset <span className={styles.mono}>{current.offset}</span>.
        </span>
      </p>
      {newer ? (
        <Callout
          tone="neutral"
          title="A newer update arrived"
          actions={
            <Button size="sm" onClick={() => setPinned({ key, updateId: newer.updateId, offset: newer.offset })}>
              Show the newest
            </Button>
          }
        >
          <p className={styles.reason}>
            {shortId(newer.updateId, 14)} at offset {newer.offset}.
          </p>
        </Callout>
      ) : null}
    </div>
  );
  return (
    <UpdateView
      ctx={ctx}
      unit={unit}
      party={party}
      updateId={current.updateId}
      note={note}
      onBack={onBack}
      onViewAs={onViewAs}
      onOpenOn={(other) => onOpenOn(other, current.updateId)}
    />
  );
}
