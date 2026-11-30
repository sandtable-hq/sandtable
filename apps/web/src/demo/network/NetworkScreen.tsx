// PROVISIONAL: see module.ts. The network vertical owns the real screen.

import { useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  Callout,
  ConfirmDialog,
  consequences,
  NetworkView,
  Panel,
  PlanView,
  presentStatus,
  StatusBadge,
  Table,
  useToast,
  type Column,
} from "@canton-workbench/ui";
import { matchPath } from "../../router/match.ts";
import {
  CORE_QUERY_KEYS,
  coreRoutes,
  type HostSnapshot,
  type NetworkSnapshot,
  type Plan,
  type ScreenProps,
  type UnitSnapshot,
  type WebContext,
} from "../../provisional-contracts.ts";
import { activePlan, approvalFor, buildGraph, intentLabel, pendingPlan, planTransitions, portRange, restartingHosts, unitDetail } from "./view-model.ts";
import styles from "./NetworkScreen.module.css";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function time(ms: number | null): string {
  return ms === null ? "an unknown time" : new Date(ms).toLocaleTimeString();
}

export function NetworkScreen({ ctx, route }: ScreenProps) {
  const network = ctx.useQuery(CORE_QUERY_KEYS.network, (signal) => ctx.api.call(coreRoutes.network, { signal }));
  const plans = ctx.useQuery(CORE_QUERY_KEYS.plans, (signal) => ctx.api.call(coreRoutes.plans, { signal }));
  const selectedId = matchPath("/units/:id", route.rest)?.params.id ?? null;
  usePlanNotifications(plans.data);

  if (!network.data) {
    if (network.status === "error") {
      // A failed read is unknown, never absent: no empty network is drawn.
      return (
        <Callout tone="unknown" glyph="question" title="Network status unknown" role="alert">
          <p>{message(network.error)}</p>
          <Button size="sm" onClick={network.refetch}>
            Try again
          </Button>
        </Callout>
      );
    }
    return <p role="status">Loading the network…</p>;
  }

  const snapshot = network.data;
  const allPlans = plans.data ?? [];
  const graph = buildGraph(snapshot, allPlans);
  const plan = activePlan(allPlans) ?? pendingPlan(allPlans);
  const restarting = restartingHosts(activePlan(allPlans));
  const selected = snapshot.units.find((u) => u.id === selectedId) ?? null;
  const select = (id: string | null) => {
    ctx.navigate(id === null || id === selectedId ? route.base : `${route.base}/units/${encodeURIComponent(id)}`);
  };

  return (
    <div className={styles.screen}>
      <div className={styles.head}>
        <h1 className={styles.title}>Network</h1>
        <dl className={styles.facts}>
          <div>
            <dt>name</dt>
            <dd>{snapshot.name}</dd>
          </div>
          <div>
            <dt>instance</dt>
            <dd>{snapshot.instanceId}</dd>
          </div>
          <div>
            <dt>spec revision</dt>
            <dd>{snapshot.specRevision}</dd>
          </div>
          <div>
            <dt>observed</dt>
            <dd>{time(Date.parse(snapshot.observedAt))}</dd>
          </div>
        </dl>
      </div>

      {network.status === "error" ? (
        <Callout tone="warn" title={`Showing the last known state, from ${time(network.updatedAt)}`} role="status">
          The daemon could not be reached: {message(network.error)}
        </Callout>
      ) : null}
      {plans.status === "error" && !plans.data ? (
        <Callout tone="unknown" glyph="question" title="Plans unknown" role="status">
          {message(plans.error)}
        </Callout>
      ) : null}
      {restarting.length > 0 && plan ? (
        <Callout tone="busy" glyph="spinner" title={`Restarting the shared processes ${restarting.join(" and ")}`} role="status">
          Every node in them is away until it is ready again. “{plan.title}” continues after that.
        </Callout>
      ) : null}

      <div className={styles.layout}>
        <div className={styles.column}>
          <Panel title="Topology" flush actions={<HostList hosts={snapshot.hosts} />}>
            <div className={styles.canvas}>
              <NetworkView
                label={`Network ${snapshot.name}: the SV and its validators`}
                nodes={graph.nodes}
                edges={graph.edges}
                selectedId={selectedId}
                onSelect={select}
              />
            </div>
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
              <li>Select a node for its endpoints.</li>
            </ul>
          </Panel>
          <UnitsTable network={snapshot} selectedId={selectedId} onSelect={(u) => select(u.id)} />
        </div>
        <div className={styles.column}>
          {plan ? <PlanPanel ctx={ctx} plan={plan} /> : null}
          {selected ? <UnitDetails unit={selected} network={snapshot} onClose={() => select(null)} /> : <Overview network={snapshot} />}
        </div>
      </div>
    </div>
  );
}

function HostList({ hosts }: { hosts: readonly HostSnapshot[] }) {
  return (
    <ul className={styles.hosts} aria-label="Shared processes">
      {hosts.map((host) => (
        <li key={host.name} className={styles.host} title={`Runs ${host.units.join(", ") || "no units"}`}>
          <span className={styles.hostName}>{host.name}</span>
          <StatusBadge status={host.status} size="sm" />
        </li>
      ))}
    </ul>
  );
}

function UnitsTable({ network, selectedId, onSelect }: { network: NetworkSnapshot; selectedId: string | null; onSelect: (unit: UnitSnapshot) => void }) {
  const columns: Column<UnitSnapshot>[] = [
    {
      id: "unit",
      header: "Unit",
      cell: (u) => (
        <>
          <span className={styles.mono}>{u.id}</span> <span className={styles.muted}>{u.kind}</span>
        </>
      ),
    },
    { id: "status", header: "Status", cell: (u) => <StatusBadge status={u.status} detail={unitDetail(u, network.layout)} /> },
    { id: "intent", header: "Intent", cell: (u) => intentLabel(u, network.layout) },
    { id: "hosts", header: "Runs in", cell: (u) => (u.hosts.length > 0 ? u.hosts.join(", ") : "nothing") },
    { id: "ports", header: "Ports", cell: (u) => <span className={styles.mono}>{portRange(u)}</span>, align: "end" },
  ];
  return (
    <Panel title="Units" flush>
      <Table
        caption="Units of the network"
        hideCaption
        columns={columns}
        rows={network.units}
        rowKey={(u) => u.id}
        selectedKey={selectedId}
        onRowSelect={onSelect}
      />
    </Panel>
  );
}

function PlanPanel({ ctx, plan }: { ctx: WebContext; plan: Plan }) {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"approve" | "cancel" | null>(null);
  const waiting = plan.state === "awaiting-approval";
  const lines = consequences(plan.steps, plan.restart);

  async function approve() {
    setBusy("approve");
    try {
      await ctx.api.call(coreRoutes.approvePlan, { params: { id: plan.id }, body: approvalFor(plan) });
      ctx.cache.invalidate(CORE_QUERY_KEYS.plans);
      setConfirming(false);
      toast.show({ title: "Plan approved", body: `“${plan.title}” is running.` });
    } catch (error) {
      toast.show({ tone: "danger", title: "The plan was not approved", body: message(error) });
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    setBusy("cancel");
    try {
      await ctx.api.call(coreRoutes.cancelPlan, { params: { id: plan.id } });
      ctx.cache.invalidate(CORE_QUERY_KEYS.plans);
      toast.show({ title: "Plan discarded", body: `“${plan.title}” will not run.` });
    } catch (error) {
      toast.show({ tone: "danger", title: "The plan was not discarded", body: message(error) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel title={waiting ? "Pending plan" : "Running plan"}>
      <PlanView
        title={plan.title}
        steps={plan.steps}
        restart={plan.restart}
        memory={waiting ? plan.memory : null}
        meta={
          <>
            <span className={styles.mono}>{plan.id}</span> for spec revision <span className={styles.mono}>{plan.specRevision}</span>
          </>
        }
        actions={
          waiting ? (
            <>
              <Button onClick={discard} busy={busy === "cancel"} disabled={busy !== null}>
                Discard
              </Button>
              <Button variant="warn" onClick={() => setConfirming(true)} disabled={busy !== null}>
                Review and approve
              </Button>
            </>
          ) : null
        }
      />
      <ConfirmDialog
        open={confirming}
        title={`Approve “${plan.title}”?`}
        consequences={lines}
        confirmLabel="Approve and run"
        tone={plan.steps.some((s) => s.class === "destructive") ? "danger" : "warn"}
        busy={busy === "approve"}
        onConfirm={approve}
        onCancel={() => setConfirming(false)}
      >
        <p className={styles.muted}>
          The approval covers {approvalFor(plan).steps.length === 1 ? "one step" : `${approvalFor(plan).steps.length} steps`} for spec revision{" "}
          <span className={styles.mono}>{plan.specRevision}</span>. If the spec changes first, the plan is made again.
        </p>
      </ConfirmDialog>
    </Panel>
  );
}

function UnitDetails({ unit, network, onClose }: { unit: UnitSnapshot; network: NetworkSnapshot; onClose: () => void }) {
  const toast = useToast();
  const status = presentStatus(unit.status);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.show({ tone: "ok", title: "Copied", body: text, timeoutMs: 2500 });
    } catch {
      toast.show({ tone: "warn", title: "Could not copy", body: "The browser did not allow clipboard access." });
    }
  }

  return (
    <Panel
      title="Node"
      actions={
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className={styles.details}>
        <div className={styles.detailsHead}>
          <h3>{unit.id}</h3>
          <StatusBadge status={unit.status} detail={unitDetail(unit, network.layout)} />
        </div>
        <p className={styles.meaning}>{unit.statusDetail ?? status.meaning}</p>
        <dl className={styles.facts2}>
          <dt>Kind</dt>
          <dd>{unit.kind === "sv" ? "SV" : unit.kind}</dd>
          <dt>Intent</dt>
          <dd>{intentLabel(unit, network.layout)}</dd>
          <dt>Runs in</dt>
          <dd>{unit.hosts.length > 0 ? unit.hosts.join(", ") : "nothing: left out of the running configuration"}</dd>
          <dt>Ports</dt>
          <dd className={styles.mono}>{portRange(unit)}</dd>
          <dt>Instance</dt>
          <dd className={styles.mono}>{unit.instanceId ?? "not created yet"}</dd>
        </dl>
        <h4 className={styles.sectionTitle}>Endpoints</h4>
        {unit.endpoints.length === 0 ? (
          <p className={styles.empty}>None yet.</p>
        ) : (
          <ul className={styles.endpoints}>
            {unit.endpoints.map((endpoint) => (
              <li key={endpoint.name} className={styles.endpoint}>
                <span className={styles.endpointName}>
                  {endpoint.name}
                  {endpoint.auth === "none" ? (
                    <Badge tone="warn" size="sm" title="Anyone on this machine can call it. It listens on 127.0.0.1 only.">
                      no auth
                    </Badge>
                  ) : (
                    <Badge tone="neutral" size="sm" title="Every request needs a token.">
                      token
                    </Badge>
                  )}
                </span>
                <code>{endpoint.address}</code>
                <Button size="sm" onClick={() => copy(endpoint.address)} aria-label={`Copy the ${endpoint.name} address`}>
                  Copy
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

function Overview({ network }: { network: NetworkSnapshot }) {
  const counts = new Map<string, number>();
  for (const unit of network.units) counts.set(unit.status, (counts.get(unit.status) ?? 0) + 1);
  return (
    <Panel title="Overview">
      <div className={styles.details}>
        <p className={styles.meaning}>
          {network.units.length} units in the {network.layout} layout.
          {network.layout === "shared"
            ? " Every Canton node runs in one shared process and every Splice app in another, so adding, parking, or removing a validator restarts both."
            : null}
        </p>
        <div className={styles.detailsHead}>
          {[...counts].map(([status, count]) => (
            <StatusBadge key={status} status={status as UnitSnapshot["status"]} detail={String(count)} />
          ))}
        </div>
        <p className={styles.empty}>Select a node in the picture or the table to see its endpoints.</p>
      </div>
    </Panel>
  );
}

/** Tells the user when a plan finishes, fails, or is cancelled elsewhere. */
function usePlanNotifications(plans: readonly Plan[] | undefined) {
  const toast = useToast();
  const previous = useRef<readonly Plan[] | null>(null);
  useEffect(() => {
    if (!plans) return;
    if (previous.current !== null) {
      for (const { plan, from } of planTransitions(previous.current, plans)) {
        if (from !== "running") continue;
        if (plan.state === "done") toast.show({ tone: "ok", title: "Plan applied", body: `“${plan.title}” is done.` });
        if (plan.state === "failed") {
          toast.show({ tone: "danger", title: "Plan failed", body: `“${plan.title}” stopped at a failed step.` });
        }
      }
    }
    previous.current = plans;
  }, [plans, toast]);
}
