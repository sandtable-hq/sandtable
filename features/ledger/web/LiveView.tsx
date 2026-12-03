// The live view (`/live?unit=&party=&template=&workflow=&step=`): updates as they happen, across
// units, one row per update id with every unit that holds it. It opens with the newest ones from
// Sandtable's index and then follows the event stream: each update a live collector stores arrives on
// ledger/updates and is added if it matches the filter, which the daemon resolved (an alias to its
// party id, a package name to its package ids). Nothing is polled. Without a party filter, network
// automation (shared/automation.ts) is hidden unless the address says `automation=show`; what arrives
// is judged by the network parties the daemon judged the first list by.
//
// When the network has workflow specs (milestone W, phase W2), only the daemon knows an update's
// steps, so what arrives is marked new and the list is read again, at most once a second.

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Badge, Button, Callout, Card, cx, EmptyState, FieldRow, SelectField, Table, TextField, type Column } from "@sandtable/ui";
import type { AppFilter, WebContext } from "@sandtable/model";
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
  type LedgerHeader,
  type LiveBatch,
  type LiveFilter,
  type LiveRow,
  type LiveSnapshot,
  type WorkflowOption,
} from "../shared/index.ts";
import {
  AppTags,
  AutomationSwitch,
  CollectorBadge,
  formatTime,
  Parties,
  Pending,
  RefreshNote,
  RootChoices,
  RootParties,
  UpdateKindBadge,
  UpdateLink,
  WorkflowTags,
} from "./parts.tsx";
import styles from "./LedgerScreen.module.css";

const LIMIT = 100;
// The units a row lists before it says how many more hold the update, such as a topology update,
// which every participant holds. The update's page lists them all.
const UNITS_SHOWN = 3;
// How long the list waits after an update arrives before it is read again, with workflow specs.
const REREAD_MS = 1000;

interface LiveViewProps {
  ctx: WebContext;
  filter: LiveFilter;
  collectors: LedgerCollectorStatus[] | undefined;
  onFilter: (search: string) => void;
}

interface Arrived {
  key: string;
  headers: LedgerHeader[];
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
        workflow: filter.workflow ?? undefined,
        step: filter.workflow === null ? undefined : (filter.step ?? undefined),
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
  // With workflow specs, what arrives is read again from the daemon, which matches it to steps.
  const reread = useRef<(() => void) | null>(null);
  reread.current = query.data && query.data.workflows !== null ? query.refetch : null;
  // The workflows the filter offers, kept while a new filter loads.
  const options = useRef<WorkflowOption[] | null>(null);
  if (query.data) options.current = query.data.workflows?.options ?? null;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = ctx.events.subscribe(LEDGER_TOPICS.updates, (data) => {
      const batch = data as LiveBatch | null;
      const filterNow = resolved.current;
      if (!batch || !Array.isArray(batch.headers) || filterNow === null) return;
      const matching = batch.headers.filter((header) => liveMatches(header, filterNow));
      const again = reread.current;
      if (again !== null && (matching.length > 0 || batch.dropped > 0) && timer === null)
        timer = setTimeout(() => {
          timer = null;
          again();
        }, REREAD_MS);
      setArrived((previous) => {
        const base = previous.key === key ? previous : { key, headers: [], fresh: new Set<string>(), dropped: {} };
        const fresh = new Set(base.fresh);
        for (const header of matching) fresh.add(header.updateId);
        if (again !== null) return { key, headers: base.headers, fresh, dropped: base.dropped };
        const dropped = batch.dropped > 0 ? { ...base.dropped, [batch.unit]: (base.dropped[batch.unit] ?? 0) + batch.dropped } : base.dropped;
        return { key, headers: [...base.headers, ...matching].slice(-LIMIT * 4), fresh, dropped };
      });
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [ctx, key]);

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
  const appsOfRow = (row: LiveRow): string[] => appsOfUpdate(appFilter, { units: row.seenOn.map((seen) => seen.unit), parties: row.witnesses, kind: row.kind });
  const rows = merged.filter((row) => appFilter.showsApps(appsOfRow(row)));
  const dropped = Object.entries(current.dropped);
  const reload = () => {
    setArrived({ key, headers: [], fresh: new Set(), dropped: {} });
    query.refetch();
  };

  return (
    <div className={styles.stack}>
      <Filters key={liveSearch(filter)} filter={filter} collectors={collectors ?? query.data?.collectors} workflows={options.current} onFilter={onFilter} />
      {stream !== "open" ? (
        <Callout tone="unknown" title={`The event stream is ${stream}`}>
          <p className={styles.reason}>
            New updates arrive here once it is open again. Until then, the list shows what had arrived, and anything newer is unknown.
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
            {dropped.map(([unit, n]) => `${n} on ${unit}`).join(", ")} arrived too fast to send one by one. Read again to see the newest {LIMIT}.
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
      {query.data?.workflows ? <WorkflowNotes workflows={query.data.workflows} onReadAgain={query.refetch} /> : null}
      <RefreshNote query={query} />
      {!query.data ? (
        <Pending query={query} what="the newest updates" />
      ) : (
        <Card
          title="Live"
          description={describe(query.data.filter, filter, query.data.automation !== null, query.data.workflows?.options ?? [])}
          flush
          actions={<FollowBadge collectors={query.data.collectors} unit={filter.unit} />}
          footer={
            <p className={styles.footerText}>
              Newest first by record time, at most {LIMIT}
              {appFilter.selected.length > 0 ? `, showing those of ${appFilter.selected.map(appFilter.titleOf).join(" and ")}` : ""}. Each row is one update id,
              and offsets are per unit.
            </p>
          }
        >
          <Table
            columns={columns(current.fresh, appFilter.apps.length === 0 ? null : { appsOfRow, filter: appFilter }, query.data.workflows)}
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
                description="No update in Sandtable's index matches. New ones appear here as the collectors read them."
              />
            }
          />
        </Card>
      )}
    </div>
  );
}

function describe(resolved: LiveSnapshot["filter"], asked: LiveFilter, withoutAutomation: boolean, workflows: readonly WorkflowOption[]): string {
  const parts = [resolved.unit === null ? "on every unit" : `on ${resolved.unit}`];
  if (asked.party !== null) parts.push(`that ${asked.party} witnessed`);
  if (resolved.template !== null) parts.push(`that touch ${resolved.template.text}`);
  if (resolved.workflow !== null) {
    const wanted = resolved.workflow;
    const option = workflows.find((item) => item.app === wanted.app && item.workflow === wanted.workflow);
    const step = wanted.step === null ? null : (option?.steps.find((item) => item.id === wanted.step)?.title ?? wanted.step);
    const title = option?.title ?? `${wanted.app}/${wanted.workflow}`;
    parts.push(step === null ? `matched to a step of ${title}` : `matched to ${step}, a step of ${title}`);
  }
  if (withoutAutomation) parts.push("other than network automation");
  return `Updates ${parts.join(", ")}, as Sandtable's collectors read them.`;
}

// Whether some unit that holds the row has been matched past it: otherwise its steps are not known.
function stepsKnown(row: LiveRow, workflows: NonNullable<LiveSnapshot["workflows"]>): boolean {
  return row.seenOn.some((seen) => {
    const through = workflows.coverage.find((item) => item.unit === seen.unit)?.through ?? null;
    return through !== null && through >= seen.offset;
  });
}

// The Apps column is there when the network has apps, and the Workflow column when it has workflow specs.
function columns(
  fresh: ReadonlySet<string>,
  apps: { appsOfRow: (row: LiveRow) => string[]; filter: AppFilter } | null,
  workflows: LiveSnapshot["workflows"],
): Column<LiveRow>[] {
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
    {
      id: "choice",
      header: "Choice",
      cell: (row) => <RootChoices roots={row.roots?.actions} seenOn={row.seenOn.length > 1 ? row.roots?.unit : undefined} />,
    },
    { id: "acting", header: "Acting parties", cell: (row) => <RootParties roots={row.roots?.actions} /> },
    {
      id: "templates",
      header: "Templates",
      cell: (row) =>
        row.templates.length === 0 ? <span className={styles.muted}>none</span> : <span title={row.templates.join("\n")}>{templateList(row.templates)}</span>,
    },
    ...(apps === null ? [] : [{ id: "apps", header: "Apps", cell: (row: LiveRow) => <AppTags apps={apps.appsOfRow(row)} filter={apps.filter} /> }]),
    ...(workflows === null
      ? []
      : [
          {
            id: "workflow",
            header: "Workflow",
            // Room for a tag only when some row has one; "none" needs none.
            minWidth: Object.keys(workflows.labels).length > 0 ? "12rem" : undefined,
            cell: (row: LiveRow) => {
              const labels = workflows.labels[row.updateId];
              if (labels !== undefined) return <WorkflowTags labels={labels} />;
              return stepsKnown(row, workflows) ? (
                <span className={styles.muted}>none</span>
              ) : (
                <span className={styles.muted} title="Sandtable has not matched this update to workflow steps yet.">
                  unknown
                </span>
              );
            },
          },
        ]),
    { id: "witnesses", header: "Witnesses", cell: (row) => <Parties ids={row.witnesses.slice(0, 4)} />, dropWhenNarrow: true },
    {
      id: "units",
      header: "On units",
      cell: (row) => (
        <span className={styles.inline}>
          {row.seenOn.slice(0, UNITS_SHOWN).map((seen) => (
            // Each unit and offset on one line: the list wraps between them, never inside one.
            <span key={seen.unit} className={styles.nowrap}>
              <UpdateLink unit={seen.unit} updateId={row.updateId} label={`${seen.unit} · ${seen.offset}`} />
            </span>
          ))}
          {row.seenOn.length > UNITS_SHOWN ? (
            <span
              className={cx(styles.muted, styles.nowrap)}
              title={row.seenOn
                .slice(UNITS_SHOWN)
                .map((seen) => `${seen.unit} · ${seen.offset}`)
                .join("\n")}
            >
              +{row.seenOn.length - UNITS_SHOWN} more
            </span>
          ) : null}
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
  workflows,
  onFilter,
}: {
  filter: LiveFilter;
  collectors: LedgerCollectorStatus[] | undefined;
  workflows: readonly WorkflowOption[] | null;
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
        {workflows !== null && (workflows.length > 0 || filter.workflow !== null) ? (
          <WorkflowFields filter={filter} workflows={workflows} onChange={(workflow, step) => apply({ workflow, step })} />
        ) : null}
        <Button type="submit">Filter</Button>
        {filter.party !== null || filter.template !== null || filter.unit !== null || filter.workflow !== null ? (
          <Button variant="ghost" onClick={() => onFilter("")}>
            Clear
          </Button>
        ) : null}
      </FieldRow>
    </form>
  );
}

// The workflow, and a step of it, to list only the updates matched to them. A workflow the filter asks
// for that the specs no longer list stays selectable, so the address and the fields agree.
function WorkflowFields({
  filter,
  workflows,
  onChange,
}: {
  filter: LiveFilter;
  workflows: readonly WorkflowOption[];
  onChange: (workflow: string | null, step: string | null) => void;
}) {
  const value = filter.workflow ?? "";
  const listed = workflows.map((option) => ({ value: `${option.app}/${option.workflow}`, label: `${option.title} (${option.app})` }));
  const asked = value !== "" && !listed.some((option) => option.value === value) ? [{ value, label: value }] : [];
  const current = workflows.find((option) => `${option.app}/${option.workflow}` === value);
  const step = filter.step ?? "";
  const steps = (current?.steps ?? []).map((item) => ({ value: item.id, label: item.title }));
  const askedStep = step !== "" && !steps.some((item) => item.value === step) ? [{ value: step, label: step }] : [];
  return (
    <>
      <SelectField
        className={styles.barField}
        label="Workflow"
        value={value}
        options={[{ value: "", label: "Every update" }, ...listed, ...asked]}
        onChange={(event) => onChange(event.target.value === "" ? null : event.target.value, null)}
      />
      {value !== "" ? (
        <SelectField
          className={styles.barField}
          label="Step"
          value={step}
          options={[{ value: "", label: "Every step" }, ...steps, ...askedStep]}
          onChange={(event) => onChange(value, event.target.value === "" ? null : event.target.value)}
        />
      ) : null}
    </>
  );
}

// Why some updates' steps are not known: a unit whose matching stopped at a read that failed, and
// workflow specs left out for their problems.
function WorkflowNotes({ workflows, onReadAgain }: { workflows: NonNullable<LiveSnapshot["workflows"]>; onReadAgain: () => void }) {
  const stopped = workflows.coverage.flatMap((item) => (item.stopped === null ? [] : [{ unit: item.unit, ...item.stopped }]));
  return (
    <>
      {stopped.length > 0 ? (
        <Callout
          tone="unknown"
          title="Some updates are not matched to workflow steps yet"
          actions={
            <Button size="sm" icon="refresh" onClick={onReadAgain}>
              Try again
            </Button>
          }
        >
          <ul className={styles.reasons}>
            {stopped.map((item) => (
              <li key={item.unit}>
                {item.unit}, from offset {item.offset}: {item.reason}
              </li>
            ))}
          </ul>
          <p className={styles.reason}>Their steps are unknown, so the workflow filter leaves them out. The next read tries again from there.</p>
        </Callout>
      ) : null}
      {workflows.problems > 0 ? (
        <Callout tone="warn" title={`The workflow specs have ${workflows.problems === 1 ? "a problem" : `${workflows.problems} problems`}`}>
          <p className={styles.reason}>
            A spec with a problem is left out of matching. The Workflows screen and <code>sandtable workflows check</code> list them.
          </p>
        </Callout>
      ) : null}
    </>
  );
}
