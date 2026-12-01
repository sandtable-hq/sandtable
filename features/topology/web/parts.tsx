// Pieces the topology views share: the view queries, the refresh actions, URL search parameters,
// the callouts for a request that failed, and the shapes shown while a view loads.

import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Button, Callout, Card, Skeleton, VisuallyHidden } from "@sandtable/ui";
import type { QueryResult, ScreenRoute, WebContext } from "@sandtable/model";
import { topologyRoutes } from "../shared/index.ts";
import { loadView, message, time, TOPOLOGY_KEYS, type View, type ViewData } from "./views.ts";
import styles from "./Topology.module.css";

/** The view's query, as the view and the screen's header both read it. */
export function useViewQuery<V extends View>(ctx: WebContext, view: V): QueryResult<ViewData[V]> {
  return ctx.useQuery<ViewData[V]>(TOPOLOGY_KEYS[view], (signal) => loadView(ctx.api, view, signal));
}

export interface Refresh {
  busy: boolean;
  error: string | null;
  run: () => void;
}

// Reads hosting and vetting from the nodes again, and puts both into the cache.
export function useRefresh(ctx: WebContext): Refresh {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(() => {
    setBusy(true);
    setError(null);
    ctx.api
      .call(topologyRoutes.refresh, {})
      .then((snapshot) => {
        ctx.cache.set(TOPOLOGY_KEYS.parties, snapshot.parties);
        ctx.cache.set(TOPOLOGY_KEYS.vetting, snapshot.vetting);
      })
      .catch((reason: unknown) => setError(message(reason)))
      .finally(() => setBusy(false));
  }, [ctx]);
  return { busy, error, run };
}

// Reads members and transactions from every node's Admin API again, and puts both into the cache.
export function useAdminRefresh(ctx: WebContext): Refresh {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(() => {
    setBusy(true);
    setError(null);
    ctx.api
      .call(topologyRoutes.adminRefresh, {})
      .then((topology) => {
        ctx.cache.set(TOPOLOGY_KEYS.members, topology.members);
        ctx.cache.set(TOPOLOGY_KEYS.transactions, topology.timeline);
      })
      .catch((reason: unknown) => setError(message(reason)))
      .finally(() => setBusy(false));
  }, [ctx]);
  return { busy, error, run };
}

export function RefreshError({ refresh }: { refresh: Refresh }) {
  if (refresh.error === null) return null;
  return (
    <Callout tone="warn" title="The nodes were not read again" role="status">
      {refresh.error}
    </Callout>
  );
}

/** The shape of a view while it is read for the first time: a toolbar, rows, and a side card. */
export function ViewLoading({ what, side = true }: { what: string; side?: boolean }) {
  return (
    <div className={styles.view} aria-busy="true">
      <span role="status">
        <VisuallyHidden>Reading {what}…</VisuallyHidden>
      </span>
      <div className={side ? styles.layout : styles.view}>
        <Card flush>
          <div className={styles.toolbar}>
            <Skeleton width={220} height={32} />
            <Skeleton width={160} height={32} />
          </div>
          <div className={styles.loadingRows}>
            {[72, 54, 66, 48, 60, 70].map((width, index) => (
              <Skeleton key={index} width={`${width}%`} />
            ))}
          </div>
        </Card>
        {side ? (
          <Card>
            <Skeleton lines={5} />
          </Card>
        ) : null}
      </div>
    </div>
  );
}

// What to show instead of a view, or above it, when its request failed. Without data the view is
// unknown; with data from before, it says how old that is.
export function QueryState<T>({
  query,
  what,
  side = true,
  children,
}: {
  query: QueryResult<T>;
  what: string;
  side?: boolean;
  children: (data: T) => ReactNode;
}) {
  if (query.data === undefined) {
    if (query.status === "error") {
      return (
        <Callout
          tone="unknown"
          glyph="question"
          title={`${what} unknown`}
          role="alert"
          actions={
            <Button size="sm" icon="refresh" onClick={query.refetch}>
              Try again
            </Button>
          }
        >
          <p>{message(query.error)}</p>
        </Callout>
      );
    }
    return <ViewLoading what={what.toLowerCase()} side={side} />;
  }
  return (
    <>
      {query.status === "error" ? (
        <Callout tone="warn" title={`Showing what was read at ${time(query.updatedAt)}`} role="status">
          The daemon could not be asked again: {message(query.error)}
        </Callout>
      ) : null}
      {children(query.data)}
    </>
  );
}

// Filters live in the URL, so a view can be linked to.
export interface Search {
  get(name: string): string;
  set(name: string, value: string): void;
}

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

/**
 * Keeps a click on a button inside a selectable row, such as an id's copy button, from also
 * selecting the row. A click anywhere else in the row still selects it.
 */
export function stopButtonClick(event: MouseEvent): void {
  if (event.target instanceof Element && event.target.closest("button")) event.stopPropagation();
}

/**
 * A ref for the panel of the selected row. When the selection changes to something and the panel's
 * top is not on screen, as when the views are one column and the panel is under the list, the
 * panel is scrolled into view.
 */
export function useReveal(key: string | null): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (key === null || element === null) return;
    const top = element.getBoundingClientRect().top;
    if (top >= 0 && top < window.innerHeight * 0.6) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }, [key]);
  return ref;
}
