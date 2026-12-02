// The permissions screen under /permissions: users and rights per validator, who can act or read as
// each party, and a panel that asks the node what a user is allowed and refused.

import { useMemo, useState } from "react";
import type { AppFilter, QueryResult, ScreenProps } from "@sandtable/model";
import { partiesOfApps, usersOfApps } from "../shared/apps.ts";
import { Button, PageHeader, Tabs } from "@sandtable/ui";
import { permissionsRoutes } from "../shared/routes.ts";
import { QUERY_KEYS, usePermissionsEvents } from "./common.tsx";
import { PartiesTab } from "./PartiesTab.tsx";
import { TryTab } from "./TryTab.tsx";
import { UsersTab } from "./UsersTab.tsx";
import styles from "./Permissions.module.css";

const TABS = [
  { path: "/users", label: "Users and rights" },
  { path: "/parties", label: "Parties" },
  { path: "/try", label: "Try as user" },
] as const;

type TabPath = (typeof TABS)[number]["path"];

function tabOf(rest: string): TabPath {
  return TABS.find((tab) => rest === tab.path || rest.startsWith(`${tab.path}/`))?.path ?? "/users";
}

export function PermissionsScreen({ ctx, route }: ScreenProps) {
  usePermissionsEvents(ctx);
  // Every tab reads the users, so the list is loaded once here and shared through the cache.
  const filter = ctx.useAppFilter();
  const users = useFiltered(
    ctx.useQuery(QUERY_KEYS.users, (signal) => ctx.api.call(permissionsRoutes.users, { signal })),
    filter,
    usersOfApps,
  );
  const parties = useFiltered(
    ctx.useQuery(QUERY_KEYS.parties, (signal) => ctx.api.call(permissionsRoutes.parties, { signal }), {
      enabled: tabOf(route.rest) === "/parties",
    }),
    filter,
    partiesOfApps,
  );
  const tab = tabOf(route.rest);
  const [creating, setCreating] = useState(false);
  const list = tab === "/users" ? users : tab === "/parties" ? parties : null;

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Permissions"
        description="Ledger users, their rights on each validator, and what each user may do."
        meta={list !== null && list.updatedAt !== null ? <span>Read at {new Date(list.updatedAt).toLocaleTimeString()}</span> : undefined}
        actions={
          list !== null ? (
            <>
              <Button icon="refresh" busy={list.fetching} onClick={list.refetch}>
                Read again
              </Button>
              {tab === "/users" ? (
                <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                  Create user
                </Button>
              ) : null}
            </>
          ) : undefined
        }
        tabs={
          <Tabs
            label="Permissions sections"
            current={tab}
            onSelect={(path) => {
              setCreating(false);
              ctx.navigate(`${route.base}${path}`);
            }}
            items={TABS.map((item) => ({ id: item.path, label: item.label, href: `${route.base}${item.path}` }))}
          />
        }
      />
      {tab === "/users" ? <UsersTab ctx={ctx} route={route} users={users} creating={creating} onCreate={setCreating} /> : null}
      {tab === "/parties" ? <PartiesTab ctx={ctx} route={route} query={parties} /> : null}
      {tab === "/try" ? <TryTab ctx={ctx} route={route} users={users} /> : null}
    </div>
  );
}

// Under the app filter (PLAN.md v6, phase A8), each tab sees what the selected apps keep: the users
// of their validators and the users their specs declare, and the parties their specs declare or their
// validators host. The cache keeps the whole answer.
function useFiltered<T>(query: QueryResult<T>, filter: AppFilter, keep: (data: T, filter: AppFilter) => T): QueryResult<T> {
  return useMemo(
    () => (query.data === undefined || filter.selected.length === 0 ? query : { ...query, data: keep(query.data, filter) }),
    [query, filter, keep],
  );
}
