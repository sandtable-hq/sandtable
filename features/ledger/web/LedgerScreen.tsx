// The ledger screen: the update list per validator with its collector's state, the view for one
// party, transaction trees, active contracts by template, a contract's lifecycle, the workflow
// around a transaction, the live view across units, and the privacy view. Paths below /ledger are
// listed in shared/view.ts; <party> in any of them is an alias from the spec's seed or a party id.
//
// Overview, Updates, Active contracts, Live, and Privacy are the screen's tabs. Updates and active
// contracts belong to the unit picked in the unit bar under them.

import { useEffect, useMemo } from "react";
import { Badge, Button, Callout, Card, EmptyState, FieldRow, PageHeader, SelectField, Table, Tabs, type Column } from "@sandtable/ui";
import { CORE_TOPICS, coreRoutes, type QueryResult, type ScreenProps, type StreamState, type WebContext } from "@sandtable/model";
import {
  aliasesFromEnv,
  aliasOf,
  collectorFor,
  defaultUnit,
  isLivePath,
  isPrivacyPath,
  LATEST,
  LEDGER_TOPICS,
  ledgerHref,
  ledgerKeys,
  ledgerRoutes,
  LIVE_PATH,
  listSearch,
  OVERVIEW,
  parseAfter,
  parseBefore,
  parseLiveFilter,
  parseLocation,
  parsePrivacyIds,
  parseShowAutomation,
  parseTemplateParam,
  partySegment,
  presentCollector,
  PRIVACY_PATH,
  privacySearch,
  resolvePartyRef,
  shortParty,
  unitLocation,
  unitsWithNewUpdates,
  viewOf,
  type AliasEntry,
  type LedgerCollectorStatus,
  type LedgerLocation,
  type LedgerView,
} from "../shared/index.ts";
import { ContractPage } from "./ContractPage.tsx";
import { ContractsBrowser } from "./ContractsBrowser.tsx";
import { LatestUpdate } from "./LatestUpdate.tsx";
import { LiveView } from "./LiveView.tsx";
import { CollectorBadge, errorMessage, formatTime, LedgerNavProvider, Pending, RefreshNote, type LedgerNav } from "./parts.tsx";
import { PrivacyView } from "./PrivacyView.tsx";
import { UpdateList } from "./UpdateList.tsx";
import { UpdateView } from "./UpdateView.tsx";
import { WorkflowView } from "./WorkflowView.tsx";
import styles from "./LedgerScreen.module.css";

const DESCRIPTION = "Updates and contracts per participant, and who sees each transaction.";

export function LedgerScreen({ ctx, route }: ScreenProps) {
  const appFilter = ctx.useAppFilter();
  const read = useCollectors(ctx);
  // The app filter keeps its apps' validators in the overview, the unit bar, and the live view's
  // choice of units.
  const collectors = useMemo<QueryResult<LedgerCollectorStatus[]>>(
    () =>
      read.data === undefined || appFilter.selected.length === 0 ? read : { ...read, data: read.data.filter((status) => appFilter.showsUnit(status.unit)) },
    [read, appFilter],
  );
  const aliases = useAliases(ctx);
  const stream = ctx.useStreamState();
  const special = isPrivacyPath(route.rest) ? "privacy" : isLivePath(route.rest) ? "live" : null;
  const location = special !== null ? OVERVIEW : parseLocation(route.rest);
  const entries = aliases.data;
  const nav = useMemo<LedgerNav>(() => {
    const known = new Set((entries ?? []).map((entry) => entry.id));
    return { base: route.base, navigate: (to) => ctx.navigate(to), aliasOf: (id) => aliasOf(id, entries ?? []), isParty: (text) => known.has(text) };
  }, [ctx, route.base, entries]);
  const go = (to: LedgerLocation, search = "") => ctx.navigate(ledgerHref(route.base, to, search));
  const openPrivacy = (updateIds: readonly string[]) => ctx.navigate(`${route.base}${PRIVACY_PATH}${privacySearch(updateIds)}`);

  if (!location) {
    return (
      <div className={styles.screen}>
        <PageHeader title="Ledger" description={DESCRIPTION} />
        <Card>
          <EmptyState
            icon="ledger"
            title="Nothing here"
            description={
              <p>
                The ledger screen has no page at <code>{route.rest}</code>.
              </p>
            }
            actions={<Button onClick={() => go(OVERVIEW)}>Go to the ledger overview</Button>}
          />
        </Card>
      </div>
    );
  }

  const view = viewOf(location, special);
  // Updates and active contracts open on the unit in view, or the first one.
  const unit = location.unit ?? defaultUnit(collectors.data);
  const hrefOf = (to: LedgerView): string => {
    if (to === "privacy") return `${route.base}${PRIVACY_PATH}`;
    if (to === "live") return `${route.base}${LIVE_PATH}`;
    if (to === "overview" || unit === null) return route.base;
    return ledgerHref(route.base, unitLocation(unit, { party: location.party, tab: to }));
  };

  return (
    <LedgerNavProvider value={nav}>
      <div className={styles.screen}>
        <PageHeader
          title="Ledger"
          badge={<StreamBadge state={stream} />}
          description={DESCRIPTION}
          actions={
            view === "overview" ? (
              <Button icon="refresh" busy={collectors.fetching} onClick={collectors.refetch}>
                Refresh
              </Button>
            ) : undefined
          }
          tabs={
            <Tabs<LedgerView>
              label="Ledger views"
              current={view}
              onSelect={(to) => ctx.navigate(hrefOf(to))}
              items={[
                { id: "overview", label: "Overview", href: hrefOf("overview") },
                { id: "updates", label: "Updates", href: hrefOf("updates"), disabled: unit === null },
                { id: "contracts", label: "Active contracts", href: hrefOf("contracts"), disabled: unit === null },
                { id: "live", label: "Live", href: hrefOf("live") },
                { id: "privacy", label: "Privacy", href: hrefOf("privacy") },
              ]}
            />
          }
        />
        {special === "privacy" ? (
          <PrivacyView
            ctx={ctx}
            updateIds={parsePrivacyIds(route.search)}
            onChange={openPrivacy}
            onOpen={(unit, updateId) => go(unitLocation(unit, { updateId }))}
          />
        ) : special === "live" ? (
          <LiveView
            ctx={ctx}
            filter={parseLiveFilter(route.search)}
            collectors={collectors.data}
            onFilter={(search) => ctx.navigate(`${route.base}${LIVE_PATH}${search}`)}
          />
        ) : location.unit === null ? (
          <Overview collectors={collectors} onSelect={(unit) => go(unitLocation(unit))} />
        ) : (
          <UnitView
            ctx={ctx}
            location={{ ...location, unit: location.unit }}
            search={route.search}
            collectors={collectors}
            aliases={aliases}
            go={go}
            openPrivacy={openPrivacy}
          />
        )}
      </div>
    </LedgerNavProvider>
  );
}

// Collector statuses, kept current from the event stream. New updates on a unit mark the newest page
// of its lists stale, so an open list reloads.
function useCollectors(ctx: WebContext): QueryResult<LedgerCollectorStatus[]> {
  const result = ctx.useQuery(ledgerKeys.collectors, (signal) => ctx.api.call(ledgerRoutes.collectors, { signal }));
  useEffect(
    () =>
      ctx.events.subscribe(LEDGER_TOPICS.collectors, (data) => {
        if (!Array.isArray(data)) return;
        const next = data as LedgerCollectorStatus[];
        const previous = ctx.cache.get<LedgerCollectorStatus[]>(ledgerKeys.collectors).data;
        ctx.cache.set(ledgerKeys.collectors, next);
        for (const unit of unitsWithNewUpdates(previous, next)) ctx.cache.invalidate(ledgerKeys.latestPrefix(unit));
      }),
    [ctx],
  );
  return result;
}

// The spec's party aliases, from the connection contract without its secrets, kept current from
// the env events.
function useAliases(ctx: WebContext): QueryResult<AliasEntry[]> {
  const result = ctx.useQuery(ledgerKeys.env, async (signal) => aliasesFromEnv(await ctx.api.call(coreRoutes.publicEnv, { signal })));
  useEffect(
    () =>
      ctx.events.subscribe(CORE_TOPICS.env, (data) => {
        const units = (data as { units?: unknown } | null)?.units;
        if (!Array.isArray(units)) return;
        ctx.cache.set(ledgerKeys.env, aliasesFromEnv({ units: units as { id: string; parties: Record<string, string> }[] }));
      }),
    [ctx],
  );
  return result;
}

function StreamBadge({ state }: { state: StreamState }) {
  if (state === "open") return null;
  return (
    <Badge
      tone="unknown"
      glyph="question"
      size="sm"
      title="Collector states and new updates arrive over the event stream. Until it is open, refresh to see changes."
    >
      live updates {state}
    </Badge>
  );
}

// One button per participant unit, each with its collector's state, so the state is next to the
// list that depends on it.
function UnitBar({
  statuses,
  selected,
  onSelect,
}: {
  statuses: LedgerCollectorStatus[] | undefined;
  selected: string | null;
  onSelect: (unit: string) => void;
}) {
  const units = [...new Set((statuses ?? []).map((s) => s.unit))];
  if (selected !== null && !units.includes(selected)) units.push(selected);
  if (units.length === 0) return null;
  return (
    <nav className={styles.units} aria-label="Units">
      {units.map((unit) => (
        <button key={unit} type="button" className={styles.unit} aria-current={unit === selected ? "page" : undefined} onClick={() => onSelect(unit)}>
          <span>{unit}</span>
          <CollectorBadge status={collectorFor(statuses, unit)} />
        </button>
      ))}
    </nav>
  );
}

function Overview({ collectors, onSelect }: { collectors: QueryResult<LedgerCollectorStatus[]>; onSelect: (unit: string) => void }) {
  if (collectors.data === undefined && collectors.status === "error") return <Pending query={collectors} what="collector states" />;
  const columns: Column<LedgerCollectorStatus>[] = [
    {
      id: "unit",
      header: "Unit",
      cell: (s) => (
        <span className={styles.inline}>
          <span className={styles.nowrap}>{s.unit}</span>
          {s.departed ? (
            <Badge tone="neutral" glyph="cross" size="sm" title="This unit instance was removed. Its updates are kept as they were last read.">
              removed
            </Badge>
          ) : null}
        </span>
      ),
    },
    { id: "state", header: "Collector", cell: (s) => <CollectorBadge status={s} /> },
    // Offsets and counts in one face and weight, right-aligned with tabular figures, so they line up
    // down a column and across the three.
    {
      id: "offset",
      header: "Read up to",
      numeric: true,
      cell: (s) => (s.lastOffset === null ? <span className={styles.muted}>nothing yet</span> : s.lastOffset),
    },
    {
      id: "held",
      header: "Updates indexed",
      numeric: true,
      cell: (s) => (s.headerCount === 0 ? <span className={styles.muted}>none</span> : s.headerCount),
    },
    {
      id: "from",
      header: "From offset",
      numeric: true,
      cell: (s) =>
        s.headerCount === 0 ? (
          <span className={styles.muted}>none</span>
        ) : s.coverageStartOffset === null ? (
          <span className={styles.muted}>not known</span>
        ) : (
          s.coverageStartOffset
        ),
    },
    {
      id: "time",
      header: "Record time reached",
      cell: (s) => {
        const times = Object.entries(s.recordTimes);
        if (times.length === 0) return <span className={styles.muted}>not known</span>;
        return (
          <span className={styles.cellStack}>
            {times.map(([sync, time]) => (
              <span key={sync} className={styles.nowrap} title={`${sync}: ${time}`}>
                {formatTime(time)}
              </span>
            ))}
          </span>
        );
      },
    },
    { id: "detail", header: "Detail", cell: (s) => <span className={styles.muted}>{s.error ?? s.detail ?? presentCollector(s.state).meaning}</span> },
  ];
  return (
    <div className={styles.stack}>
      <RefreshNote query={collectors} />
      <Card
        title="Collectors"
        description="Each participant unit has one, which reads its updates as Sandtable's reader user. Pick a unit to see its updates and active contracts."
        flush
      >
        <Table
          columns={columns}
          rows={collectors.data ?? []}
          rowKey={(s) => `${s.unit}/${s.instanceId ?? "none"}`}
          caption="Update collectors, one per participant unit"
          hideCaption
          loading={collectors.data === undefined}
          empty={<EmptyState compact icon="ledger" title="No participant units" description="The network has no participant unit to read yet." />}
          onRowSelect={(s) => onSelect(s.unit)}
        />
      </Card>
    </div>
  );
}

interface UnitViewProps {
  ctx: WebContext;
  location: LedgerLocation & { unit: string };
  search: string;
  collectors: QueryResult<LedgerCollectorStatus[]>;
  aliases: QueryResult<AliasEntry[]>;
  go: (to: LedgerLocation, search?: string) => void;
  openPrivacy: (updateIds: readonly string[]) => void;
}

function UnitView({ ctx, location, search, collectors, aliases, go, openPrivacy }: UnitViewProps) {
  const { unit, party, tab, updateId, contractId, workflow } = location;
  const collector = collectorFor(collectors.data, unit);
  const parties = ctx.useQuery(ledgerKeys.parties(unit), (signal) => ctx.api.call(ledgerRoutes.parties, { params: { unit }, signal }), {
    enabled: collector === null || !collector.departed,
  });
  const known = aliases.data ?? [];
  // The party in the path, as an id: an alias resolves on this unit first. Requests send the path's
  // segment as it is, and the daemon resolves it the same way.
  const resolved = party === null ? null : resolvePartyRef(party, unit, known);
  const partyId = resolved === null ? null : resolved.kind === "unknown-alias" ? null : resolved.id;
  const partyOptions = [
    { value: "", label: "The whole validator" },
    ...(parties.data ?? []).map((p) => ({ value: p.id, label: `${p.alias ?? shortParty(p.id)}${p.local ? "" : " (hosted elsewhere)"}` })),
  ];
  const selected = partyId ?? party ?? "";
  if (selected !== "" && !partyOptions.some((o) => o.value === selected))
    partyOptions.push({ value: selected, label: aliasOf(selected, known) ?? shortParty(selected) });

  // A party picked by id goes into the path by its alias when it has one.
  const segmentOf = (id: string | null): string | null => (id === null ? null : partySegment(id, known));
  const at = (rest: Partial<LedgerLocation>) => unitLocation(unit, { party, tab, ...rest });
  const viewAs = (next: string | null) =>
    go({ ...location, party: segmentOf(next) }, contractId === null && updateId === null ? listSearch({ after: parseAfter(search) }) : "");
  const templateParam = parseTemplateParam(search);

  return (
    <div className={styles.stack}>
      <FieldRow className={styles.unitRow}>
        <UnitBar
          statuses={collectors.data}
          selected={unit}
          onSelect={(next) => go(unitLocation(next, { party, tab: contractId !== null ? "contracts" : tab }), tab === "contracts" ? search : "")}
        />
        <SelectField
          className={styles.viewAs}
          label="View"
          hint={
            parties.status === "error"
              ? `The party list could not be read: ${errorMessage(parties.error)}`
              : party
                ? "Updates this party witnessed, with each tree as this party sees it."
                : undefined
          }
          value={selected}
          options={partyOptions}
          onChange={(event) => viewAs(event.target.value === "" ? null : event.target.value)}
        />
      </FieldRow>
      {resolved?.kind === "unknown-alias" && aliases.data !== undefined ? (
        <Callout tone="warn" title={`No party has the alias "${resolved.alias}"`}>
          <p className={styles.reason}>
            The spec's seed names {known.length === 0 ? "no party yet" : [...new Set(known.map((entry) => entry.alias))].join(", ")}. A party id holds "::".
          </p>
        </Callout>
      ) : null}
      {contractId !== null ? (
        <ContractPage
          key={`${unit}/${party ?? ""}/${contractId}`}
          ctx={ctx}
          unit={unit}
          party={party}
          contractId={contractId}
          template={templateParam}
          units={[...new Set((collectors.data ?? []).filter((s) => !s.departed).map((s) => s.unit))]}
        />
      ) : updateId === LATEST ? (
        <LatestUpdate
          ctx={ctx}
          unit={unit}
          party={party}
          after={parseAfter(search)}
          onBack={() => go(at({ updateId: null }), listSearch({ after: parseAfter(search) }))}
          onViewAs={viewAs}
          onOpenOn={(other, id) => go(unitLocation(other, { party, updateId: id }))}
        />
      ) : updateId !== null && workflow ? (
        <WorkflowView ctx={ctx} unit={unit} party={party} updateId={updateId} />
      ) : updateId !== null ? (
        <UpdateView
          ctx={ctx}
          unit={unit}
          party={party}
          updateId={updateId}
          onBack={() => go(at({ updateId: null }))}
          onViewAs={viewAs}
          onOpenOn={(other) => go(unitLocation(other, { party, updateId }))}
        />
      ) : tab === "contracts" ? (
        <ContractsBrowser
          key={`${unit}/${party ?? ""}/${templateParam ?? ""}`}
          ctx={ctx}
          unit={unit}
          party={party}
          template={templateParam}
          onTemplate={(template) => go(at({ tab: "contracts" }), template === null ? "" : `?${new URLSearchParams({ template }).toString()}`)}
          onViewAs={(p) => go(at({ party: segmentOf(p), tab }), search)}
        />
      ) : (
        <UpdateList
          // Picks belong to one unit's list.
          key={unit}
          ctx={ctx}
          unit={unit}
          party={party}
          before={parseBefore(search)}
          after={parseAfter(search)}
          collector={collector}
          showAutomation={parseShowAutomation(search)}
          // A new choice starts again at the newest page.
          onAutomation={(show) => go(at({ updateId: null }), listSearch({ after: parseAfter(search), showAutomation: show }))}
          onOpen={(id) => go(at({ updateId: id }))}
          onPage={(before, after) => go(at({ updateId: null }), listSearch({ before, after, showAutomation: parseShowAutomation(search) }))}
          onPrivacy={openPrivacy}
        />
      )}
    </div>
  );
}
