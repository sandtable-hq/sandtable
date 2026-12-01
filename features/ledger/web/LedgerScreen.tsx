// The ledger screen: the update list per validator with its collector's state, the view for one
// party, transaction trees, and the active contracts browser. Paths below /ledger:
//
//   /                                      every unit's collector
//   /units/:unit                           the unit's updates, for the whole validator
//   /units/:unit/contracts                 its active contracts
//   /units/:unit/updates/:updateId         one update as the node returns it
//   /units/:unit/parties/:party/...        the same, for one party
//   /privacy?update=<id>&update=<id>       the privacy view of those updates on every participant
//
// Overview, Updates, Active contracts, and Privacy are the screen's tabs. Updates and active
// contracts belong to the unit picked in the unit bar under them.

import { useEffect } from "react";
import { Badge, Button, Card, EmptyState, FieldRow, PageHeader, SelectField, Table, Tabs, type Column } from "@sandtable/ui";
import type { QueryResult, ScreenProps, StreamState, WebContext } from "@sandtable/model";
import {
  beforeSearch,
  collectorFor,
  defaultUnit,
  isPrivacyPath,
  LEDGER_TOPICS,
  ledgerKeys,
  ledgerRoutes,
  locationPath,
  OVERVIEW,
  parseBefore,
  parseLocation,
  parsePrivacyIds,
  presentCollector,
  PRIVACY_PATH,
  privacySearch,
  shortParty,
  unitsWithNewUpdates,
  viewOf,
  type LedgerCollectorStatus,
  type LedgerLocation,
  type LedgerView,
} from "../shared/index.ts";
import { ContractsBrowser } from "./ContractsBrowser.tsx";
import { CollectorBadge, errorMessage, formatTime, Pending, RefreshNote } from "./parts.tsx";
import { PrivacyView } from "./PrivacyView.tsx";
import { UpdateList } from "./UpdateList.tsx";
import { UpdateView } from "./UpdateView.tsx";
import styles from "./LedgerScreen.module.css";

const DESCRIPTION = "Updates and contracts per participant, and who sees each transaction.";

export function LedgerScreen({ ctx, route }: ScreenProps) {
  const collectors = useCollectors(ctx);
  const stream = ctx.useStreamState();
  const privacy = isPrivacyPath(route.rest);
  const location = privacy ? OVERVIEW : parseLocation(route.rest);
  const go = (to: LedgerLocation, search = "") => {
    const path = locationPath(to);
    ctx.navigate(`${route.base}${path === "/" ? "" : path}${search}`);
  };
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

  const view = viewOf(location, privacy);
  // Updates and active contracts open on the unit in view, or the first one.
  const unit = location.unit ?? defaultUnit(collectors.data);
  const hrefOf = (to: LedgerView): string => {
    if (to === "privacy") return `${route.base}${PRIVACY_PATH}`;
    if (to === "overview" || unit === null) return route.base;
    const path = locationPath({ unit, party: location.party, tab: to, updateId: null });
    return `${route.base}${path}`;
  };

  return (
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
              { id: "privacy", label: "Privacy", href: hrefOf("privacy") },
            ]}
          />
        }
      />
      {privacy ? (
        <PrivacyView
          ctx={ctx}
          updateIds={parsePrivacyIds(route.search)}
          onChange={openPrivacy}
          onOpen={(unit, updateId) => go({ unit, party: null, tab: "updates", updateId })}
        />
      ) : location.unit === null ? (
        <Overview collectors={collectors} onSelect={(unit) => go({ ...OVERVIEW, unit })} />
      ) : (
        <UnitView ctx={ctx} location={{ ...location, unit: location.unit }} search={route.search} collectors={collectors} go={go} openPrivacy={openPrivacy} />
      )}
    </div>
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
        description="One per participant unit, reading its updates as Sandtable's reader user. Pick a unit to see its updates and active contracts."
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
  go: (to: LedgerLocation, search?: string) => void;
  openPrivacy: (updateIds: readonly string[]) => void;
}

function UnitView({ ctx, location, search, collectors, go, openPrivacy }: UnitViewProps) {
  const { unit, party, tab, updateId } = location;
  const collector = collectorFor(collectors.data, unit);
  const parties = ctx.useQuery(ledgerKeys.parties(unit), (signal) => ctx.api.call(ledgerRoutes.parties, { params: { unit }, signal }), {
    enabled: collector === null || !collector.departed,
  });
  const partyOptions = [
    { value: "", label: "The whole validator" },
    ...(parties.data ?? []).map((p) => ({ value: p.id, label: `${p.alias ?? shortParty(p.id)}${p.local ? "" : " (hosted elsewhere)"}` })),
  ];
  if (party !== null && !partyOptions.some((o) => o.value === party)) partyOptions.push({ value: party, label: shortParty(party) });

  const viewAs = (next: string | null) => go({ unit, party: next, tab, updateId });
  return (
    <div className={styles.stack}>
      <FieldRow className={styles.unitRow}>
        <UnitBar statuses={collectors.data} selected={unit} onSelect={(next) => go({ unit: next, party: null, tab, updateId: null })} />
        <SelectField
          className={styles.viewAs}
          label="View"
          hint={
            parties.status === "error"
              ? `The party list could not be read: ${errorMessage(parties.error)}`
              : party
                ? "Updates this party witnessed. Trees are read with its filter."
                : undefined
          }
          value={party ?? ""}
          options={partyOptions}
          onChange={(event) => viewAs(event.target.value === "" ? null : event.target.value)}
        />
      </FieldRow>
      {updateId !== null ? (
        <UpdateView
          ctx={ctx}
          unit={unit}
          party={party}
          updateId={updateId}
          onBack={() => go({ unit, party, tab: "updates", updateId: null })}
          onViewAs={viewAs}
          onOpenOn={(other) => go({ unit: other, party, tab: "updates", updateId })}
          onPrivacy={() => openPrivacy([updateId])}
        />
      ) : tab === "contracts" ? (
        <ContractsBrowser key={`${unit}/${party ?? ""}`} ctx={ctx} unit={unit} party={party} onViewAs={(p) => go({ unit, party: p, tab, updateId: null })} />
      ) : (
        <UpdateList
          // Picks belong to one unit's list.
          key={unit}
          ctx={ctx}
          unit={unit}
          party={party}
          before={parseBefore(search)}
          collector={collector}
          onOpen={(id) => go({ unit, party, tab, updateId: id })}
          onPage={(before) => go({ unit, party, tab, updateId: null }, beforeSearch(before))}
          onPrivacy={openPrivacy}
        />
      )}
    </div>
  );
}
