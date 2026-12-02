// The live view (`/live?unit=&party=&template=`): updates as they happen, across units, one row per
// update id with every unit that holds it. It opens with the newest ones from Sandtable's index and
// then follows the event stream: each update a live collector stores arrives on ledger/updates and
// is added if it matches the filter, which the daemon resolved (an alias to its party id, a package
// name to its package ids). Nothing is polled. Without a party filter, network automation
// (shared/automation.ts) is hidden unless the address says `automation=show`; what arrives is judged
// by the network parties the daemon judged the first list by.

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Badge, Button, Callout, Card, EmptyState, FieldRow, SelectField, Table, TextField, type Column } from "@sandtable/ui";
import type { AppFilter, UpdateHeader, WebContext } from "@sandtable/model";
import {
  appsOfUpdate,
  collectorFor,
  hidesAutomation,
  LEDGER_TOPICS,
  ledgerKeys,
  ledgerRoutes,
  liveMatches,
  liveSearch,
  mergeLive,
  templateList,
  withoutAutomation,
  type LedgerCollectorStatus,
  type LiveBatch,
  type LiveFilter,
  type LiveRow,
  type LiveSnapshot,
} from "../shared/index.ts";
import { AppTags, AutomationSwitch, CollectorBadge, formatTime, Parties, Pending, RefreshNote, UpdateKindBadge, UpdateLink } from "./parts.tsx";
import styles from "./LedgerScreen.module.css";

const LIMIT = 100;

interface LiveViewProps {
  ctx: WebContext;
  filter: LiveFilter;
  collectors: LedgerCollectorStatus[] | undefined;
  onFilter: (search: string) => void;
}

interface Arrived {
  key: string;
  headers: UpdateHeader[];
  // Update ids that arrived since the view opened, to mark them.
  fresh: Set<string>;
  // Updates the daemon stored but did not send, per unit.
  dropped: Record<string, number>;
}

export function LiveView({ ctx, filter, collectors, onFilter }: LiveViewProps) {
  const key = ledgerKeys.live(filter);
  const hide = hidesAutomation(filter.party, filter.showAutomation);
  const query = ctx.useQuery(key, (signal) =>
    ctx.api.call(ledgerRoutes.live, {
      body: {
        unit: filter.unit ?? undefined,
        party: filter.party ?? undefined,
        template: filter.template ?? undefined,
        limit: LIMIT,
        hideAutomation: hide || undefined,
      },
      signal,
    }),
  );
  const stream = ctx.useStreamState();
  const [arrived, setArrived] = useState<Arrived>({ key, headers: [], fresh: new Set(), dropped: {} });
  const current = arrived.key === key ? arrived : { key, headers: [], fresh: new Set<string>(), dropped: {} };
  // The filter as the daemon resolved it, for what arrives later.
  const resolved = useRef<LiveSnapshot["filter"] | null>(null);
  resolved.current = query.data?.filter ?? null;

  useEffect(
    () =>
      ctx.events.subscribe(LEDGER_TOPICS.updates, (data) => {
        const batch = data as LiveBatch | null;
        const filterNow = resolved.current;
        if (!batch || !Array.isArray(batch.headers) || filterNow === null) return;
        const matching = batch.headers.filter((header) => liveMatches(header, filterNow));
        setArrived((previous) => {
          const base = previous.key === key ? previous : { key, headers: [], fresh: new Set<string>(), dropped: {} };
          const fresh = new Set(base.fresh);
          for (const header of matching) fresh.add(header.updateId);
          const dropped = batch.dropped > 0 ? { ...base.dropped, [batch.unit]: (base.dropped[batch.unit] ?? 0) + batch.dropped } : base.dropped;
          return { key, headers: [...base.headers, ...matching].slice(-LIMIT * 4), fresh, dropped };
        });
      }),
    [ctx, key],
  );

  const appFilter = ctx.useAppFilter();
  const automation = query.data?.automation ?? null;
  const networkParties = useMemo(() => new Set(automation?.networkParties ?? []), [automation]);
  // What arrived is judged with what was listed: an update is hidden only when it is automation on
  // every unit whose header is here.
  const listed = [...(query.data?.headers ?? []), ...current.headers];
  const judged = automation === null ? { headers: listed, hidden: [] } : withoutAutomation(listed, networkParties);
  const hidden = automation === null ? null : automation.hidden + judged.hidden.length;
  const merged = query.data ? mergeLive([], judged.headers, LIMIT) : [];
  // Each row with the apps it belongs to; under the app filter, only the rows of a selected app.
  const appsOfRow = (row: LiveRow): string[] => appsOfUpdate(appFilter, { units: row.seenOn.map((seen) => seen.unit), parties: row.witnesses });
  const rows = merged.filter((row) => appFilter.showsApps(appsOfRow(row)));
  const dropped = Object.entries(current.dropped);
  const reload = () => {
    setArrived({ key, headers: [], fresh: new Set(), dropped: {} });
    query.refetch();
  };

  return (
    <div className={styles.stack}>
      <Filters key={liveSearch(filter)} filter={filter} collectors={collectors ?? query.data?.collectors} onFilter={onFilter} />
      {stream !== "open" ? (
        <Callout tone="unknown" title={`The event stream is ${stream}`}>
          <p className={styles.reason}>
            New updates do not arrive here until it is open again. What is shown is what had arrived, and anything newer is unknown.
          </p>
        </Callout>
      ) : null}
      {dropped.length > 0 ? (
        <Callout
          tone="warn"
          title="Some updates are not shown"
          actions={
            <Button size="sm" icon="refresh" onClick={reload}>
              Read again
            </Button>
          }
        >
          <p className={styles.reason}>
            {dropped.map(([unit, n]) => `${n} on ${unit}`).join(", ")} arrived faster than they are sent one by one. Read again to see the newest {LIMIT}.
          </p>
        </Callout>
      ) : null}
      {filter.party === null ? (
        <AutomationSwitch
          hide={hide}
          hidden={hidden}
          where="among the newest"
          onChange={(next) => onFilter(liveSearch({ ...filter, showAutomation: !next }))}
        />
      ) : null}
      <RefreshNote query={query} />
      {!query.data ? (
        <Pending query={query} what="the newest updates" />
      ) : (
        <Card
          title="Live"
          description={describe(query.data.filter, filter, query.data.automation !== null)}
          flush
          actions={<FollowBadge collectors={query.data.collectors} unit={filter.unit} />}
          footer={
            <p className={styles.footerText}>
              Newest first by record time, at most {LIMIT}
              {appFilter.selected.length > 0 ? `, of which those of ${appFilter.selected.map(appFilter.titleOf).join(" and ")}` : ""}. One row per update id;
              offsets are per unit.
            </p>
          }
        >
          <Table
            columns={columns(current.fresh, appFilter.apps.length === 0 ? null : { appsOfRow, filter: appFilter })}
            rows={rows}
            rowKey={(row) => row.updateId}
            caption="Updates as they happen, across units"
            hideCaption
            dense
            maxHeight="min(720px, 75vh)"
            empty={
              <EmptyState
                compact
                icon="ledger"
                title="Nothing yet"
                description="No update Sandtable has indexed matches. New ones appear here as the collectors read them."
              />
            }
          />
        </Card>
      )}
    </div>
  );
}

function describe(resolved: LiveSnapshot["filter"], asked: LiveFilter, withoutAutomation: boolean): string {
  const parts = [resolved.unit === null ? "on every unit" : `on ${resolved.unit}`];
  if (asked.party !== null) parts.push(`that ${asked.party} witnessed`);
  if (resolved.template !== null) parts.push(`that touch ${resolved.template.text}`);
  if (withoutAutomation) parts.push("other than network automation");
  return `Updates ${parts.join(", ")}, as Sandtable's collectors read them.`;
}

// The Apps column is there when the network has apps.
function columns(fresh: ReadonlySet<string>, apps: { appsOfRow: (row: LiveRow) => string[]; filter: AppFilter } | null): Column<LiveRow>[] {
  return [
    {
      id: "time",
      header: "Record time",
      cell: (row) => (
        <span className={styles.inline}>
          <span className={styles.nowrap} title={row.recordTime}>
            {formatTime(row.recordTime)}
          </span>
          {fresh.has(row.updateId) ? (
            <Badge tone="ok" size="sm" title="Arrived since this view opened">
              new
            </Badge>
          ) : null}
        </span>
      ),
    },
    { id: "kind", header: "Kind", cell: (row) => <UpdateKindBadge kind={row.kind} />, dropWhenNarrow: true },
    {
      id: "update",
      header: "Update",
      minWidth: "9rem",
      cell: (row) => (row.seenOn[0] ? <UpdateLink unit={row.seenOn[0].unit} updateId={row.updateId} /> : null),
    },
    { id: "templates", header: "Templates", cell: (row) => <span title={row.templates.join("\n")}>{templateList(row.templates)}</span> },
    ...(apps === null ? [] : [{ id: "apps", header: "Apps", cell: (row: LiveRow) => <AppTags apps={apps.appsOfRow(row)} filter={apps.filter} /> }]),
    { id: "witnesses", header: "Witnesses", cell: (row) => <Parties ids={row.witnesses.slice(0, 4)} />, dropWhenNarrow: true },
    {
      id: "units",
      header: "On units",
      cell: (row) => (
        <span className={styles.inline}>
          {row.seenOn.map((seen) => (
            <UpdateLink key={seen.unit} unit={seen.unit} updateId={row.updateId} label={`${seen.unit} · ${seen.offset}`} />
          ))}
        </span>
      ),
    },
  ];
}

function FollowBadge({ collectors, unit }: { collectors: LedgerCollectorStatus[]; unit: string | null }) {
  const followed = collectors.filter((s) => !s.departed && (unit === null || s.unit === unit));
  const behind = followed.filter((s) => s.state !== "live" && s.state !== "lagging");
  if (unit !== null) return <CollectorBadge status={collectorFor(collectors, unit)} />;
  if (behind.length === 0)
    return (
      <Badge tone="ok" glyph="dot" size="sm" title="Every collector is up to date with its node.">
        following {followed.length} units
      </Badge>
    );
  return (
    <Badge tone="warn" glyph="half" size="sm" title={behind.map((s) => `${s.unit}: ${s.state}`).join("\n")}>
      {behind.length} of {followed.length} not live
    </Badge>
  );
}

function Filters({
  filter,
  collectors,
  onFilter,
}: {
  filter: LiveFilter;
  collectors: LedgerCollectorStatus[] | undefined;
  onFilter: (search: string) => void;
}) {
  const [party, setParty] = useState(filter.party ?? "");
  const [template, setTemplate] = useState(filter.template ?? "");
  const units = [...new Set((collectors ?? []).filter((s) => !s.departed).map((s) => s.unit))];
  const apply = (next: Partial<LiveFilter>) => onFilter(liveSearch({ ...filter, ...next }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    apply({ party: party.trim() === "" ? null : party.trim(), template: template.trim() === "" ? null : template.trim() });
  };
  return (
    <form onSubmit={submit}>
      <FieldRow className={styles.liveFilters}>
        <SelectField
          className={styles.barField}
          label="Unit"
          value={filter.unit ?? ""}
          options={[{ value: "", label: "Every unit" }, ...units.map((unit) => ({ value: unit, label: unit }))]}
          onChange={(event) => apply({ unit: event.target.value === "" ? null : event.target.value })}
        />
        <TextField
          className={styles.barField}
          label="Party"
          hint="An alias, such as alice, or an id"
          value={party}
          spellCheck={false}
          onChange={(event) => setParty(event.target.value)}
        />
        <TextField
          className={styles.templateField}
          label="Template"
          hint="Module:Template, or #package:Module:Template"
          value={template}
          spellCheck={false}
          onChange={(event) => setTemplate(event.target.value)}
        />
        <Button type="submit">Filter</Button>
        {filter.party !== null || filter.template !== null || filter.unit !== null ? (
          <Button variant="ghost" onClick={() => onFilter("")}>
            Clear
          </Button>
        ) : null}
      </FieldRow>
    </form>
  );
}
