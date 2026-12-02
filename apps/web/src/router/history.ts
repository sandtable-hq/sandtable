// A router over the browser's history API. Pure apart from the browser it is
// given, so it is tested with a fake one.

import { keepApps } from "@sandtable/model";
import { normalizePath } from "./match.ts";

export interface LocationSnapshot {
  pathname: string;
  search: string;
}

/** The parts of `window` the router uses. */
export interface BrowserLike {
  location: { pathname: string; search: string; hash: string; origin: string };
  history: {
    pushState(data: unknown, unused: string, url?: string | null): void;
    replaceState(data: unknown, unused: string, url?: string | null): void;
  };
  addEventListener(type: "popstate", listener: () => void): void;
  removeEventListener(type: "popstate", listener: () => void): void;
}

export interface NavigateOptions {
  replace?: boolean;
  /**
   * Whether the app filter, `?app=`, comes along to a target that names no app (model apps.ts).
   * True unless the filter itself is being changed.
   */
  keepApps?: boolean;
}

export interface HistoryRouter {
  /** The same object until the location changes, as useSyncExternalStore needs. */
  getSnapshot(): LocationSnapshot;
  subscribe(listener: () => void): () => void;
  /**
   * Goes to a same-origin path. A relative path resolves against the current one. The app filter
   * is kept unless `keepApps` is false.
   */
  navigate(to: string, options?: NavigateOptions): void;
}

export function createHistoryRouter(browser: BrowserLike): HistoryRouter {
  const listeners = new Set<() => void>();
  let snapshot = read();

  function read(): LocationSnapshot {
    return { pathname: normalizePath(browser.location.pathname), search: browser.location.search };
  }

  function refresh(): void {
    const next = read();
    if (next.pathname === snapshot.pathname && next.search === snapshot.search) return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  }

  const onPopState = () => refresh();

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      if (listeners.size === 0) browser.addEventListener("popstate", onPopState);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) browser.removeEventListener("popstate", onPopState);
      };
    },
    navigate(to, options = {}) {
      const { origin } = browser.location;
      const url = new URL(options.keepApps === false ? to : keepApps(to, snapshot.search), `${origin}${snapshot.pathname}`);
      if (url.origin !== origin) throw new Error(`Refusing to navigate to another origin: ${to}`);
      const target = `${normalizePath(url.pathname)}${url.search}`;
      const current = `${snapshot.pathname}${snapshot.search}`;
      if (target === current && !options.replace) return;
      if (options.replace) browser.history.replaceState(null, "", target);
      else browser.history.pushState(null, "", target);
      refresh();
    },
  };
}

export interface ClickLike {
  button: number;
  defaultPrevented: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface AnchorLike {
  href: string;
  target: string;
  hasAttribute(name: string): boolean;
}

/**
 * Whether a click on a link should be handled by the router instead of the
 * browser: a plain left click on a same-origin link that opens in place.
 */
export function shouldHandleClick(event: ClickLike, anchor: AnchorLike, origin: string): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (anchor.target !== "" && anchor.target !== "_self") return false;
  if (anchor.hasAttribute("download")) return false;
  try {
    return new URL(anchor.href).origin === origin;
  } catch {
    return false;
  }
}
