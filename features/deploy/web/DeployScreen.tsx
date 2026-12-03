// The deploy screen: DARs, parties, users, command submission, and watch mode, one tab each, under
// /deploy.

import { useMemo, useState } from "react";
import { coreRoutes, type AppFilter, type QueryResult, type ScreenProps } from "@sandtable/model";
import { Button, Callout, PageHeader, Tabs } from "@sandtable/ui";
import { darsOfApps, partiesOfApps, usersOfApps } from "../shared/apps.ts";
import { deployRoutes } from "../shared/routes.ts";
import { validatorChoices } from "../shared/view.ts";
import { QUERY_KEYS, errorMessage, useDeployEvents } from "./common.tsx";
import { DarsTab } from "./DarsTab.tsx";
import { PartiesTab } from "./PartiesTab.tsx";
import { SubmitTab } from "./SubmitTab.tsx";
import { UsersTab } from "./UsersTab.tsx";
import { WatchTab } from "./WatchTab.tsx";
import styles from "./Deploy.module.css";

const TABS = [
  { path: "/dars", label: "DARs" },
  { path: "/parties", label: "Parties" },
  { path: "/users", label: "Users" },
  { path: "/submit", label: "Submit" },
  { path: "/watch", label: "Watch" },
] as const;

type TabPath = (typeof TABS)[number]["path"];

function tabOf(rest: string): TabPath {
  return TABS.find((tab) => rest === tab.path || rest.startsWith(`${tab.path}/`))?.path ?? "/dars";
}

export function DeployScreen({ ctx, route }: ScreenProps) {
  useDeployEvents(ctx);
  const tab = tabOf(route.rest);
  // The dialog the header's primary action opens: upload, allocate, or create, by tab.
  const [creating, setCreating] = useState(false);
  const network = ctx.useQuery(QUERY_KEYS.network, (signal) => ctx.api.call(coreRoutes.network, { signal }));
  // Each list is read where it is shown. The header's refresh button reads the current tab's again.
  // Under the app filter (PLAN.md v6, phase A8), each list keeps what the selected apps keep, and the
  // forms offer their validators. The cache keeps the whole answers.
  const filter = ctx.useAppFilter();
  const dars = useFiltered(
    ctx.useQuery(QUERY_KEYS.dars, (signal) => ctx.api.call(deployRoutes.dars, { signal }), { enabled: tab === "/dars" || tab === "/submit" }),
    filter,
    darsOfApps,
  );
  const parties = useFiltered(
    ctx.useQuery(QUERY_KEYS.parties, (signal) => ctx.api.call(deployRoutes.parties, { signal }), {
      enabled: tab === "/parties" || tab === "/submit",
    }),
    filter,
    partiesOfApps,
  );
  const users = useFiltered(
    ctx.useQuery(QUERY_KEYS.users, (signal) => ctx.api.call(deployRoutes.users, { signal }), { enabled: tab === "/users" }),
    filter,
    usersOfApps,
  );
  const watch = ctx.useQuery(QUERY_KEYS.watch, (signal) => ctx.api.call(deployRoutes.watch, { signal }), { enabled: tab === "/watch" });
  const validators = validatorChoices(network.data).filter((choice) => filter.showsUnit(choice.id));
  const list = tab === "/dars" ? dars : tab === "/parties" ? parties : tab === "/users" ? users : tab === "/watch" ? watch : null;
  // The tabs whose header button opens a form: upload, allocate, or create.
  const creates = tab === "/dars" || tab === "/parties" || tab === "/users";

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Deploy"
        description="Upload DARs, allocate parties, create users, submit commands, and rebuild your Daml as you edit it."
        meta={list !== null && list.updatedAt !== null ? <span>Read at {new Date(list.updatedAt).toLocaleTimeString()}</span> : undefined}
        actions={
          list !== null ? (
            <>
              {list !== null ? (
                <Button icon="refresh" busy={list.fetching} onClick={list.refetch}>
                  Refresh
                </Button>
              ) : null}
              {creates ? (
                <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                  {tab === "/dars" ? "Upload DAR" : tab === "/parties" ? "Allocate party" : "Create user"}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
        tabs={
          <Tabs
            label="Deploy sections"
            current={tab}
            onSelect={(path) => {
              setCreating(false);
              ctx.navigate(`${route.base}${path}`);
            }}
            items={TABS.map((item) => ({ id: item.path, label: item.label, href: `${route.base}${item.path}` }))}
          />
        }
      />
      {network.status === "error" && network.data === undefined ? (
        <Callout tone="unknown" title="The validators are unknown" role="status">
          {errorMessage(network.error)}. The lists below still read from each validator.
        </Callout>
      ) : null}
      {tab === "/dars" ? <DarsTab ctx={ctx} validators={validators} dars={dars} uploading={creating} onUpload={setCreating} /> : null}
      {tab === "/parties" ? <PartiesTab ctx={ctx} validators={validators} parties={parties} allocating={creating} onAllocate={setCreating} /> : null}
      {tab === "/users" ? <UsersTab ctx={ctx} validators={validators} users={users} creating={creating} onCreate={setCreating} /> : null}
      {tab === "/submit" ? <SubmitTab ctx={ctx} validators={validators} parties={parties} dars={dars} /> : null}
      {tab === "/watch" ? <WatchTab ctx={ctx} watch={watch} /> : null}
    </div>
  );
}

function useFiltered<T>(query: QueryResult<T>, filter: AppFilter, keep: (data: T, filter: AppFilter) => T): QueryResult<T> {
  return useMemo(
    () => (query.data === undefined || filter.selected.length === 0 ? query : { ...query, data: keep(query.data, filter) }),
    [query, filter, keep],
  );
}
