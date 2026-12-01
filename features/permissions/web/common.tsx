// Pieces every permissions tab uses: cache keys, refreshing from the event stream, the unknown and
// stale callouts, the "in spec" mark, loading shapes, and search parameters in the address. The
// sentence that says what an action does is the kit's Statement.

import { useEffect } from "react";
import { Badge, Button, Callout, Skeleton, VisuallyHidden } from "@sandtable/ui";
import type { QueryResult, ScreenRoute, WebContext } from "@sandtable/model";
import { PERMISSIONS_TOPICS } from "../shared/routes.ts";
import styles from "./Permissions.module.css";

export const QUERY_KEYS = {
  users: "permissions/users",
  parties: "permissions/parties",
} as const;

// Topics of other features whose changes alter users or parties: a user created or a party allocated
// on the deploy screen or with its CLI commands. Named by string, since features do not import each other.
const DEPLOY_USERS_TOPIC = "deploy/users";
const DEPLOY_PARTIES_TOPIC = "deploy/parties";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Refetches users and parties whenever something changes them, from this screen, another tab, or the
// CLI. Network snapshots arrive on every status change, so they do not make the screen read every node
// again; the page header has a button that does.
export function usePermissionsEvents(ctx: WebContext): void {
  useEffect(() => {
    const refresh = () => {
      ctx.cache.invalidate(QUERY_KEYS.users);
      ctx.cache.invalidate(QUERY_KEYS.parties);
    };
    const offs = [
      ctx.events.subscribe(PERMISSIONS_TOPICS.users, refresh),
      ctx.events.subscribe(DEPLOY_USERS_TOPIC, refresh),
      ctx.events.subscribe(DEPLOY_PARTIES_TOPIC, refresh),
    ];
    return () => offs.forEach((off) => off());
  }, [ctx]);
}

// A read that failed: shown as unknown with the reason, never as an empty list.
export function UnknownCallout({ title, reason, onRetry }: { title: string; reason: string; onRetry?: (() => void) | undefined }) {
  return (
    <Callout
      tone="unknown"
      title={title}
      role="status"
      actions={
        onRetry ? (
          <Button size="sm" icon="refresh" onClick={onRetry}>
            Try again
          </Button>
        ) : undefined
      }
    >
      <p className={styles.reason}>{reason}</p>
    </Callout>
  );
}

// Shown above a list whose last refresh failed: what is on screen is older, and from when.
export function StaleCallout<T>({ query, what }: { query: QueryResult<T>; what: string }) {
  if (query.status !== "error" || query.data === undefined) return null;
  const when = query.updatedAt === null ? "an unknown time" : new Date(query.updatedAt).toLocaleTimeString();
  return (
    <Callout tone="warn" title={`${what} may be out of date`} role="status">
      <p className={styles.reason}>
        The last refresh failed: {errorMessage(query.error)}. What is shown was read at {when}.
      </p>
    </Callout>
  );
}

// Cards of a list that is loading: the page's shape, with the region marked busy.
export function LoadingCards({ what, count = 2 }: { what: string; count?: number }) {
  return (
    <div className={styles.stack} aria-busy="true">
      <VisuallyHidden>
        <span role="status">{what}…</span>
      </VisuallyHidden>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={styles.skeletonCard}>
          <Skeleton width="30%" height={16} />
          <Skeleton lines={3} />
        </div>
      ))}
    </div>
  );
}

// Waiting for the daemon inside a dialog: a status line for assistive technology and lines of skeleton.
export function Working({ what }: { what: string }) {
  return (
    <div className={styles.stack} aria-busy="true">
      <VisuallyHidden>
        <span role="status">{what}</span>
      </VisuallyHidden>
      <Skeleton lines={3} />
    </div>
  );
}

// The spec column of a user: in the spec, or not, with the one action that adds it.
export function SpecMark({ inSpec, adoptable, reason, onAdd }: { inSpec: boolean; adoptable: boolean; reason: string | null; onAdd: () => void }) {
  if (inSpec)
    return (
      <span className={styles.nowrap}>
        <Badge tone="ok" size="sm">
          in spec
        </Badge>
        {adoptable ? (
          <Button size="sm" variant="ghost" icon="plus" title="The node has rights or a primary party that the spec's entry does not list" onClick={onAdd}>
            Add the rest to spec
          </Button>
        ) : null}
      </span>
    );
  return (
    <span className={styles.nowrap}>
      <Badge tone="attention" size="sm" title="Made through Sandtable. The spec does not declare it, so a network made from the spec would not have it">
        not in spec
      </Badge>
      {adoptable ? (
        <Button size="sm" variant="ghost" icon="plus" onClick={onAdd}>
          Add to spec
        </Button>
      ) : reason ? (
        <span className={styles.muted} title={reason}>
          cannot be added
        </span>
      ) : null}
    </span>
  );
}

export interface Search {
  get(name: string): string;
  set(name: string, value: string): void;
}

// Search parameters in the address, so a view can be linked to and survives a reload.
export function useSearch(ctx: WebContext, route: ScreenRoute): Search {
  const params = new URLSearchParams(route.search);
  return {
    get: (name) => params.get(name) ?? "",
    set: (name, value) => {
      const next = new URLSearchParams(route.search);
      if (value === "") next.delete(name);
      else next.set(name, value);
      const query = next.toString();
      const path = route.rest === "/" ? route.base : `${route.base}${route.rest}`;
      ctx.navigate(query === "" ? path : `${path}?${query}`, { replace: true });
    },
  };
}
