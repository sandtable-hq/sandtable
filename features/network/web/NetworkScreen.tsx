// The network screen (PLAN.md section 6.8): the SV, the validators, and their links with observed
// status and the shared processes they run in. From it: add validators, park, bring back, remove,
// a unit's logs, endpoints, and token. Every change shows its plan first, and runs only once approved.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  CORE_QUERY_KEYS,
  searchWithApps,
  type HostSnapshot,
  type MemoryUse,
  type NetworkSnapshot,
  type Plan,
  type ScreenProps,
  type UnitSnapshot,
  type DepartedSnapshot,
} from "@sandtable/model";
import {
  Badge,
  Button,
  Callout,
  Card,
  describeHostMemory,
  EmptyState,
  describeMemoryUse,
  formatMiB,
  Id,
  joinNames,
  KeyValue,
  Meter,
  NetworkView,
  PageHeader,
  Skeleton,
  StatusBadge,
  Table,
  useToast,
  VisuallyHidden,
  type Column,
} from "@sandtable/ui";
import { estimateReport, runningValidators } from "../shared/estimate.ts";
import { loadNetwork, loadPlans, NETWORK_QUERY_KEYS } from "./api.ts";
import { AddValidatorsPanel, MemoryEstimate, UnitActionDialog } from "./Changes.tsx";
import { clockTime, dateTime, errorMessage, useNetworkCalls } from "./common.tsx";
import { LogPanel } from "./LogPanel.tsx";
import { PlanPanel, RecentPlans } from "./PlanPanel.tsx";
import { activePlan, planInView, planTransitions, recentPlans } from "./plans.ts";
import { AppPanel } from "./AppPanel.tsx";
import { DepartedPanel, UnitPanel } from "./UnitPanel.tsx";
import {
  buildGraph,
  departedNodeId,
  departedOnly,
  describeOpenEndpoints,
  intentWord,
  isReplaced,
  kindLabel,
  locationPath,
  openEndpoints,
  parseLocation,
  portRange,
  restartingHosts,
  restartingUnits,
  specAhead,
  statusCounts,
  graphUnderFilter,
  unitDetail,
  type ScreenLocation,
  type UnitActionName,
} from "./view-model.ts";
import styles from "./NetworkScreen.module.css";

const DESCRIPTION = "The SV, its validators, and their links. Changes wait for your approval.";

export function NetworkScreen({ ctx, route }: ScreenProps) {
  const network = ctx.useQuery(CORE_QUERY_KEYS.network, (signal) => loadNetwork(ctx.api, signal));
  const plans = ctx.useQuery(CORE_QUERY_KEYS.plans, (signal) => loadPlans(ctx.api, signal));
  const location = parseLocation(route.rest, route.search);
  const filter = ctx.useAppFilter();
  const [unitAction, setUnitAction] = useState<UnitActionName | null>(null);

  const go = useCallback(
    (next: Partial<ScreenLocation>) => ctx.navigate(`${route.base}${locationPath({ ...parseLocation(route.rest, route.search), ...next })}`),
    [ctx, route.base, route.rest, route.search],
  );
  const keepInView = useCallback((planId: string) => go({ planId }), [go]);
  const calls = useNetworkCalls(ctx, keepInView);
  usePlanNotifications(ctx, plans.data);
  // What a person asks to see is brought into view: a plan they pin, a unit they select.
  const planRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const { selection: asked } = location;
  useReveal(planRef, location.planId);
  useReveal(
    selectedRef,
    asked.kind === "unit" ? `unit/${asked.id}` : asked.kind === "departed" ? `departed/${asked.instanceId}` : asked.kind === "app" ? `app/${asked.id}` : null,
  );

  if (!network.data) {
    if (network.status === "error") {
      // A failed read is unknown, never absent: no empty network is drawn.
      return (
        <div className={styles.screen}>
          <PageHeader title="Network" description={DESCRIPTION} />
          <Callout
            tone="unknown"
            glyph="question"
            title="Network status unknown"
            role="alert"
            actions={
              <Button size="sm" icon="refresh" onClick={network.refetch}>
                Try again
              </Button>
            }
          >
            <p>{errorMessage(network.error)}</p>
          </Callout>
        </div>
      );
    }
    return <NetworkLoading />;
  }

  const snapshot = network.data;
  const allPlans = plans.data ?? [];
  const graph = graphUnderFilter(buildGraph(snapshot, allPlans), filter);
  const shownUnits = snapshot.units.filter((unit) => filter.showsUnit(unit.id));
  const filteredTo = filter.selected.length === 0 ? null : filter.selected.map(filter.titleOf).join(" and ");
  const running = activePlan(allPlans);
  const shownPlan = planInView(allPlans, location.planId);
  const restartHosts = restartingHosts(running);
  const awayUnits = restartingUnits(snapshot);
  const { selection } = location;
  const selectedUnit = selection.kind === "unit" ? (snapshot.units.find((u) => u.id === selection.id) ?? null) : null;
  // A unit that was removed while selected is shown as the departed instance it became.
  const selectedDeparted =
    selection.kind === "departed"
      ? (snapshot.departed.find((d) => d.instanceId === selection.instanceId) ?? null)
      : selection.kind === "unit" && !selectedUnit
        ? latestDeparted(snapshot, selection.id)
        : null;
  const selectedNode = selectedUnit ? selectedUnit.id : selectedDeparted ? departedNodeId(selectedDeparted) : null;
  const selectedApp = selection.kind === "app" ? (snapshot.apps.find((app) => app.id === selection.id) ?? null) : null;
  const overview = () => go({ selection: { kind: "overview" } });
  const selectApp = (id: string) => go({ selection: selectedApp?.id === id ? { kind: "overview" } : { kind: "app", id } });
  const selectNode = (id: string) => {
    if (id === selectedNode) return overview();
    const departed = snapshot.departed.find((d) => departedNodeId(d) === id);
    go({ selection: departed ? { kind: "departed", instanceId: departed.instanceId } : { kind: "unit", id } });
  };
  const showPlan = (plan: Plan) => go({ planId: plan.id });

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Network"
        badge={
          <Badge
            tone="neutral"
            size="sm"
            title="How the units run. In the shared layout, all Canton nodes share one process and all Splice apps share another."
          >
            {snapshot.layout} layout
          </Badge>
        }
        description={DESCRIPTION}
        meta={<NetworkFacts network={snapshot} />}
        actions={
          <Button variant="primary" icon="plus" onClick={() => go({ selection: { kind: "add" } })} disabled={selection.kind === "add"}>
            Add validators
          </Button>
        }
      />

      {network.status === "error" ? (
        <Callout tone="warn" title={`Showing the last known state, from ${clockTime(network.updatedAt)}`} role="status">
          The daemon could not be reached: {errorMessage(network.error)}
        </Callout>
      ) : null}
      {plans.status === "error" && !plans.data ? (
        <Callout tone="unknown" glyph="question" title="Plans unknown" role="status">
          {errorMessage(plans.error)}
        </Callout>
      ) : null}
      {awayUnits.length > 0 || restartHosts.length > 0 ? (
        <Callout
          tone="busy"
          glyph="spinner"
          title={restartHosts.length > 0 ? `Restarting the shared processes ${joinNames(restartHosts)}` : "Restarting the shared processes"}
          role="status"
        >
          {awayUnits.length > 0 ? `${joinNames(awayUnits)} ${awayUnits.length === 1 ? "is away until it is" : "are away until they are"} ready again. ` : null}
          {running ? `“${running.title}” continues after that.` : null}
        </Callout>
      ) : null}
      {plans.data && specAhead(snapshot, allPlans) ? <SpecAhead onPlan={() => void calls.planFromSpec()} /> : null}

      <div className={styles.layout}>
        <div className={styles.picture}>
          <Card title="Topology" flush actions={<HostList hosts={snapshot.hosts} />} footer={<Legend />}>
            <div className={styles.canvas}>
              <NetworkView
                label={`Network ${snapshot.name}: the SV, its validators, the apps they run, and departed validators`}
                nodes={graph.nodes}
                edges={graph.edges}
                selectedId={selectedNode}
                onSelect={selectNode}
                groups={graph.groups}
                selectedGroupId={selectedApp?.id ?? null}
                onSelectGroup={selectApp}
              />
            </div>
          </Card>
        </div>

        <div className={styles.side}>
          {selection.kind === "add" ? (
            <AddValidatorsPanel
              network={snapshot}
              plans={allPlans}
              calls={calls}
              onClose={overview}
              onPlanned={(plan) => go({ selection: { kind: "overview" }, planId: plan.id })}
            />
          ) : null}
          {selectedUnit ? (
            <div ref={selectedRef} className={styles.reveal}>
              <UnitPanel
                ctx={ctx}
                unit={selectedUnit}
                network={snapshot}
                plans={allPlans}
                onClose={overview}
                onAction={setUnitAction}
                onPlanFromSpec={() => void calls.planFromSpec()}
                onShowPlan={showPlan}
              />
            </div>
          ) : selectedDeparted ? (
            <div ref={selectedRef} className={styles.reveal}>
              <DepartedPanel departed={selectedDeparted} network={snapshot} onClose={overview} />
            </div>
          ) : selectedApp ? (
            <div ref={selectedRef} className={styles.reveal}>
              <AppPanel
                app={selectedApp}
                network={snapshot}
                onSelectUnit={(id) => go({ selection: { kind: "unit", id } })}
                onClose={overview}
                onShowOnly={
                  filter.selected.length === 1 && filter.selected[0] === selectedApp.id
                    ? undefined
                    : () => ctx.navigate(`${route.base}/apps/${encodeURIComponent(selectedApp.id)}${searchWithApps("", [selectedApp.id])}`)
                }
                onConnect={() => ctx.navigate(`/connect${searchWithApps("", [selectedApp.id])}`)}
              />
            </div>
          ) : selection.kind === "unit" || selection.kind === "departed" || selection.kind === "app" ? (
            // A failed read is shown above; this is a daemon that answered without the unit.
            <Callout
              tone="neutral"
              title="Not in the network"
              role="status"
              actions={
                <Button size="sm" onClick={overview}>
                  Show the overview
                </Button>
              }
            >
              <p>
                The daemon does not list{" "}
                {selection.kind === "unit"
                  ? `a unit named ${selection.id}`
                  : selection.kind === "app"
                    ? `an app named ${selection.id}`
                    : `the departed instance ${selection.instanceId}`}
                .
              </p>
            </Callout>
          ) : selection.kind === "overview" && !shownPlan ? (
            <NothingSelected />
          ) : null}
          {shownPlan ? (
            <div ref={planRef} className={styles.reveal}>
              <PlanPanel
                plan={shownPlan}
                plans={allPlans}
                specRevision={snapshot.specRevision}
                calls={calls}
                onClose={location.planId === shownPlan.id ? () => go({ planId: null }) : null}
              />
            </div>
          ) : null}
          <RecentPlans plans={recentPlans(allPlans)} inView={shownPlan?.id ?? null} onSelect={showPlan} />
        </div>

        <div className={styles.rest}>
          {selectedUnit ? <LogPanel key={selectedUnit.id} ctx={ctx} unit={selectedUnit} /> : null}
          <UnitsTable
            network={snapshot}
            units={shownUnits}
            filteredTo={filteredTo}
            selectedId={selection.kind === "unit" ? selection.id : null}
            onSelect={(u) => go({ selection: { kind: "unit", id: u.id } })}
          />
          <DepartedTable
            network={snapshot}
            shows={filter.showsUnit}
            selectedId={selection.kind === "departed" ? selection.instanceId : null}
            onSelect={(d) => go({ selection: { kind: "departed", instanceId: d.instanceId } })}
          />
          <MemoryPanel network={snapshot} />
        </div>
      </div>

      {selectedUnit ? (
        <UnitActionDialog
          key={`${selectedUnit.id}/${unitAction ?? ""}`}
          action={unitAction}
          unit={selectedUnit}
          network={snapshot}
          plans={allPlans}
          calls={calls}
          onClose={() => setUnitAction(null)}
          onPlanned={showPlan}
        />
      ) : null}
    </div>
  );
}

/** The page's shape while the network is read for the first time. */
function NetworkLoading() {
  return (
    <div className={styles.screen} aria-busy="true">
      <PageHeader
        title="Network"
        description={DESCRIPTION}
        meta={
          <>
            <Skeleton width={360} />
            <span role="status">
              <VisuallyHidden>Loading the network…</VisuallyHidden>
            </span>
          </>
        }
      />
      <div className={styles.layout}>
        <div className={styles.picture}>
          <Card title="Topology" flush>
            <div className={styles.canvasLoading}>
              <Skeleton circle width={64} />
              <div className={styles.canvasLoadingRow}>
                <Skeleton circle width={48} />
                <Skeleton circle width={48} />
                <Skeleton circle width={48} />
              </div>
            </div>
          </Card>
        </div>
        <div className={styles.side}>
          <Card>
            <Skeleton lines={4} />
          </Card>
        </div>
        <div className={styles.rest}>
          <Card title="Units" flush>
            <Table<UnitSnapshot> caption="Units of the network" hideCaption loading columns={UNIT_COLUMNS_LOADING} rows={[]} rowKey={(u) => u.id} />
          </Card>
        </div>
      </div>
    </div>
  );
}

function NetworkFacts({ network }: { network: NetworkSnapshot }) {
  const applied = network.appliedSpecRevision;
  return (
    <KeyValue
      layout="inline"
      items={[
        { label: "Name", value: network.name },
        {
          label: "Instance",
          value: network.instanceId === null ? "not created yet" : <Id value={network.instanceId} copy={false} head={14} tail={4} />,
        },
        {
          label: "Spec revision",
          value: <Id value={network.specRevision} copy={false} head={12} tail={0} />,
        },
        {
          label: "Applied",
          title: applied ?? "No spec has been applied to the network yet.",
          value: applied === null ? "never" : applied === network.specRevision ? "same" : <Id value={applied} copy={false} head={12} tail={0} />,
        },
        { label: "Observed", value: <span className={styles.tabular}>{clockTime(Date.parse(network.observedAt))}</span> },
      ]}
    />
  );
}

function latestDeparted(network: NetworkSnapshot, id: string): DepartedSnapshot | null {
  const instances = network.departed.filter((d) => d.id === id).sort((a, b) => b.removedAt.localeCompare(a.removedAt));
  return instances[0] ?? null;
}

function SpecAhead({ onPlan }: { onPlan: () => void }) {
  return (
    <Callout
      tone="attention"
      title="The spec is ahead of the network"
      role="status"
      actions={
        <Button size="sm" onClick={onPlan}>
          Make a plan from the spec
        </Button>
      }
    >
      <p>
        sandtable.json differs from the spec last applied to the network, and no plan is waiting or running for it. A plan from the spec shows what would
        change.
      </p>
    </Callout>
  );
}

function HostList({ hosts }: { hosts: readonly HostSnapshot[] }) {
  return (
    <ul className={styles.hosts} aria-label="Shared processes">
      {hosts.map((host) => (
        <li key={host.name} className={styles.host} title={`Runs ${host.units.join(", ") || "no units"}`}>
          <code className={styles.hostName}>{host.name}</code>
          <StatusBadge status={host.status} size="sm" />
        </li>
      ))}
    </ul>
  );
}

function Legend() {
  return (
    <ul className={styles.legend} aria-label="Legend">
      <li>
        <span className={styles.legendLine} aria-hidden="true" /> connected
      </li>
      <li>
        <span className={`${styles.legendLine} ${styles.down}`} aria-hidden="true" /> disconnected
      </li>
      <li>
        <span className={`${styles.legendLine} ${styles.pending}`} aria-hidden="true" /> pending
      </li>
      <li className={styles.legendHint}>Select a node to see its endpoints, token, logs, and actions.</li>
    </ul>
  );
}

const UNIT_COLUMNS_LOADING: Column<UnitSnapshot>[] = [
  { id: "unit", header: "Unit", cell: () => null },
  { id: "status", header: "Status", cell: () => null },
  { id: "intent", header: "Intent", cell: () => null },
  { id: "hosts", header: "Runs in", cell: () => null, dropWhenNarrow: true },
  { id: "ports", header: "Ports", cell: () => null, numeric: true },
];

function UnitsTable({
  network,
  units,
  filteredTo,
  selectedId,
  onSelect,
}: {
  network: NetworkSnapshot;
  // The units the app filter keeps: every unit without one.
  units: readonly UnitSnapshot[];
  // The selected apps' titles, or null with no filter.
  filteredTo: string | null;
  selectedId: string | null;
  onSelect: (unit: UnitSnapshot) => void;
}) {
  const open = openEndpoints(units);
  const columns: Column<UnitSnapshot>[] = [
    {
      id: "unit",
      header: "Unit",
      cell: (u) => (
        <span className={styles.unitCell}>
          <span className={styles.unitId}>{u.id}</span>
          <span className={styles.muted}>{kindLabel(u)}</span>
        </span>
      ),
    },
    { id: "status", header: "Status", cell: (u) => <StatusBadge status={u.status} detail={unitDetail(u, network.layout)} activity={u.activity} size="sm" /> },
    {
      id: "intent",
      header: "Intent",
      cell: (u) => {
        const intent = intentWord(u, network.layout);
        return (
          <span className={styles.nowrap} title={intent.meaning}>
            {intent.word}
          </span>
        );
      },
    },
    {
      id: "hosts",
      header: "Runs in",
      // The unit's panel names its processes too, so this column gives way first when the table is narrow.
      dropWhenNarrow: true,
      cell: (u) => (u.hosts.length > 0 ? <span className={styles.hostsCell}>{u.hosts.join(", ")}</span> : <span className={styles.muted}>nothing</span>),
    },
    { id: "ports", header: "Ports", cell: (u) => <span className={styles.mono}>{portRange(u)}</span>, numeric: true },
  ];
  return (
    <Card
      title={<CountTitle title="Units" count={units.length} />}
      description={
        filteredTo !== null
          ? `The validators that run ${filteredTo}: ${units.length} of the network's ${network.units.length} units.`
          : network.layout === "shared"
            ? "Every Canton node runs in one shared process and every Splice app in another, so adding, parking, or removing a validator restarts both."
            : `${network.units.length} units in the ${network.layout} layout.`
      }
      actions={
        <ul className={styles.badgeRow} aria-label="Units by status">
          {statusCounts(units).map(({ status, count }) => (
            <li key={status}>
              <StatusBadge status={status} detail={String(count)} size="sm" />
            </li>
          ))}
        </ul>
      }
      flush
      footer={
        open.length > 0 ? (
          <div className={styles.note}>
            <Badge tone="warn" size="sm" glyph="triangle">
              no auth
            </Badge>
            <p>{describeOpenEndpoints(units)}</p>
          </div>
        ) : null
      }
    >
      <Table
        caption="Units of the network"
        hideCaption
        columns={columns}
        rows={units}
        rowKey={(u) => u.id}
        selectedKey={selectedId}
        onRowSelect={onSelect}
        empty={filteredTo !== null ? `None of the validators that run ${filteredTo} has been created yet.` : "The network has no units yet."}
      />
    </Card>
  );
}

function CountTitle({ title, count }: { title: string; count: number }) {
  return (
    <>
      {title} <span className={styles.count}>{count}</span>
    </>
  );
}

function DepartedTable({
  network,
  shows,
  selectedId,
  onSelect,
}: {
  network: NetworkSnapshot;
  // Whether the app filter keeps a unit id.
  shows: (unitId: string) => boolean;
  selectedId: string | null;
  onSelect: (departed: DepartedSnapshot) => void;
}) {
  const rows = departedOnly(network).filter((departed) => shows(departed.id));
  if (rows.length === 0) return null;
  const columns: Column<DepartedSnapshot>[] = [
    {
      id: "unit",
      header: "Unit",
      cell: (d) => (
        <span className={styles.unitCell}>
          <span className={styles.unitId}>{d.id}</span>
          {isReplaced(network, d) ? <span className={styles.muted}>old instance</span> : null}
        </span>
      ),
    },
    { id: "instance", header: "Instance", cell: (d) => <Id value={d.instanceId} what={`the instance id of ${d.id}`} head={14} tail={6} /> },
    { id: "removed", header: "Removed", cell: (d) => dateTime(d.removedAt), numeric: true },
  ];
  return (
    <Card
      title={<CountTitle title="Departed" count={rows.length} />}
      description="Removed validators. Their licenses, topology transactions, and party hostings stay on the synchronizer, so they are still listed here."
      flush
    >
      <Table
        caption="Departed validators"
        hideCaption
        columns={columns}
        rows={rows}
        rowKey={(d) => d.instanceId}
        selectedKey={selectedId}
        onRowSelect={onSelect}
      />
    </Card>
  );
}

/** What the right column holds while nothing is selected and no plan is in view. */
function NothingSelected() {
  return (
    <Card>
      <EmptyState
        compact
        icon="network"
        title="Nothing selected"
        description="Select a node in the picture or a unit in the table to see its status, endpoints, token, logs, and actions."
      />
    </Card>
  );
}

function MemoryPanel({ network }: { network: NetworkSnapshot }) {
  return (
    <Card title="Memory" description="Memory the shared processes use now, and an estimate for the network as it runs, compared with what Docker has.">
      <div className={styles.memoryGrid}>
        <section className={styles.stack} aria-labelledby="network-memory-now">
          <h3 id="network-memory-now" className={styles.sectionTitle}>
            In use
          </h3>
          <NetworkMemory memory={network.memory} />
          <ul className={styles.memoryHosts} aria-label="Memory per shared process">
            {network.hosts.map((host) => (
              <li key={host.name}>
                <div className={styles.memoryRow}>
                  <code className={styles.hostName}>{host.name}</code>
                  {host.memoryMiB === null ? (
                    <Badge tone="unknown" size="sm" glyph="question" title="The memory of this process cannot be read right now.">
                      unknown
                    </Badge>
                  ) : (
                    <span className={styles.figure}>{describeHostMemory(host.memoryMiB, host.limitMiB)}</span>
                  )}
                </div>
                {host.memoryMiB !== null && host.limitMiB !== null ? (
                  <Meter
                    label={`Memory of ${host.name}`}
                    value={host.memoryMiB}
                    max={host.limitMiB}
                    valueText={describeHostMemory(host.memoryMiB, host.limitMiB)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </section>
        <section className={styles.stack} aria-labelledby="network-memory-estimate">
          <h3 id="network-memory-estimate" className={styles.sectionTitle}>
            Estimate for the network as it runs
          </h3>
          <MemoryEstimate report={estimateReport(network, runningValidators(network))} />
        </section>
      </div>
    </Card>
  );
}

function NetworkMemory({ memory }: { memory: MemoryUse | null }) {
  if (memory === null) {
    // A missing reading is unknown, never zero.
    return (
      <div className={styles.note}>
        <Badge tone="unknown" size="sm" glyph="question">
          unknown
        </Badge>
        <p className={styles.muted}>Memory use cannot be read right now, for example while a shared process restarts.</p>
      </div>
    );
  }
  return (
    <div className={styles.meterBlock}>
      <span className={styles.figure}>{describeMemoryUse(memory)}</span>
      <Meter
        label="Memory the network uses"
        value={memory.usedMiB}
        max={memory.dockerMiB}
        valueText={`${formatMiB(memory.usedMiB)} of ${formatMiB(memory.dockerMiB)}`}
      />
    </div>
  );
}

/**
 * Scrolls the element into view when `key` changes to something, unless its top is already on
 * screen. Clicking a row far down the page, or a plan in the list, shows what it opened.
 */
function useReveal(ref: RefObject<HTMLElement | null>, key: string | null) {
  useEffect(() => {
    const element = ref.current;
    if (key === null || element === null) return;
    const top = element.getBoundingClientRect().top;
    if (top >= 0 && top < window.innerHeight * 0.6) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }, [ref, key]);
}

/** Tells the person when a plan finishes, fails, or is cancelled, and reads env again when units may have changed. */
function usePlanNotifications(ctx: ScreenProps["ctx"], plans: readonly Plan[] | undefined) {
  const toast = useToast();
  const previous = useRef<readonly Plan[] | null>(null);
  useEffect(() => {
    if (!plans) return;
    if (previous.current !== null) {
      for (const { plan, from } of planTransitions(previous.current, plans)) {
        if (from !== "running") continue;
        if (plan.state === "done") toast.show({ tone: "ok", title: "Plan applied", body: `“${plan.title}” is done.` });
        if (plan.state === "failed") toast.show({ tone: "danger", title: "Plan failed", body: `“${plan.title}” stopped at a failed step.` });
        if (plan.state === "cancelled") toast.show({ tone: "warn", title: "Plan cancelled", body: `“${plan.title}” ran no further steps.` });
        // Units may have been added or removed, and with them their endpoints and tokens.
        ctx.cache.invalidate(NETWORK_QUERY_KEYS.env);
      }
    }
    previous.current = plans;
  }, [plans, toast, ctx]);
}
