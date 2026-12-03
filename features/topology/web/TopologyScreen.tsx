// The topology screen: party hosting at /topology and /topology/parties, the vetting matrix at
// /topology/vetting, and from M3 synchronizer members at /topology/members and the transaction
// timeline at /topology/transactions. Each view is loaded the first time it is opened. Snapshots
// published on the topology/snapshot and topology/admin topics, by a refresh from another tab or
// the CLI, replace what is cached.

import { lazy, Suspense, useEffect } from "react";
import type { ScreenProps } from "@sandtable/model";
import { Button, KeyValue, PageHeader, Tabs, type TabItem } from "@sandtable/ui";
import { isAdminTopology, isTopologySnapshot, TOPOLOGY_TOPICS } from "../shared/index.ts";
import { RefreshError, useAdminRefresh, useRefresh, useViewQuery, ViewLoading } from "./parts.tsx";
import { isAdminView, time, TOPOLOGY_KEYS, viewOf, type View } from "./views.ts";
import styles from "./Topology.module.css";

const PartiesView = lazy(() => import("./PartiesView.tsx").then((m) => ({ default: m.PartiesView })));
const VettingView = lazy(() => import("./VettingView.tsx").then((m) => ({ default: m.VettingView })));
const MembersView = lazy(() => import("./MembersView.tsx").then((m) => ({ default: m.MembersView })));
const TimelineView = lazy(() => import("./TimelineView.tsx").then((m) => ({ default: m.TimelineView })));

const LABELS: Record<View, string> = {
  parties: "Party hosting",
  vetting: "Package vetting",
  members: "Members",
  transactions: "Transactions",
};

export function TopologyScreen({ ctx, route }: ScreenProps) {
  const { events, cache } = ctx;
  useEffect(
    () =>
      events.subscribe(TOPOLOGY_TOPICS.snapshot, (data) => {
        if (!isTopologySnapshot(data)) return;
        cache.set(TOPOLOGY_KEYS.parties, data.parties);
        cache.set(TOPOLOGY_KEYS.vetting, data.vetting);
      }),
    [events, cache],
  );
  useEffect(
    () =>
      events.subscribe(TOPOLOGY_TOPICS.admin, (data) => {
        if (!isAdminTopology(data)) return;
        cache.set(TOPOLOGY_KEYS.members, data.members);
        cache.set(TOPOLOGY_KEYS.transactions, data.timeline);
      }),
    [events, cache],
  );

  const view = viewOf(route.rest);
  const admin = isAdminView(view);
  const ledgerRefresh = useRefresh(ctx);
  const adminRefresh = useAdminRefresh(ctx);
  const refresh = admin ? adminRefresh : ledgerRefresh;
  // The view reads the same entry; the header shows when it was read.
  const query = useViewQuery(ctx, view);
  const readAt = query.data?.readAt ?? null;

  const tabs: TabItem<View>[] = (["parties", "vetting", "members", "transactions"] as const).map((id) => ({
    id,
    label: LABELS[id],
    href: `${route.base}/${id}`,
  }));

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Topology"
        description="Party hosting, package vetting, and synchronizer topology. Everything here is read-only."
        meta={
          <KeyValue
            layout="inline"
            items={[
              ...(admin
                ? [
                    { label: "Read from", value: "the Admin API of each participant, and of the SV's sequencer and mediator" },
                    { label: "Auth", value: "none, since the Admin API is only reachable from this machine" },
                  ]
                : [
                    { label: "Read from", value: "each participant's Ledger API" },
                    { label: "As", value: "Sandtable's admin user" },
                  ]),
              ...(readAt !== null ? [{ label: "Read at", value: <span className={styles.tabular}>{time(readAt)}</span> }] : []),
            ]}
          />
        }
        actions={
          <Button icon="refresh" onClick={refresh.run} busy={refresh.busy}>
            Read again
          </Button>
        }
        tabs={<Tabs<View> label="Topology views" items={tabs} current={view} onSelect={(id) => ctx.navigate(`${route.base}/${id}`)} />}
      />
      <RefreshError refresh={refresh} />
      <Suspense fallback={<ViewLoading what={LABELS[view].toLowerCase()} side={view !== "vetting"} />}>
        {view === "vetting" ? (
          <VettingView ctx={ctx} route={route} />
        ) : view === "members" ? (
          <MembersView ctx={ctx} route={route} />
        ) : view === "transactions" ? (
          <TimelineView ctx={ctx} route={route} />
        ) : (
          <PartiesView ctx={ctx} route={route} />
        )}
      </Suspense>
    </div>
  );
}
