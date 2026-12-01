// The session token. The daemon prints or opens a URL that carries it in the fragment, as
// "#token=<token>", never in the query string (PLAN.md section 12), so it is not sent to any server
// and does not appear in logs. The shell reads it once, keeps it for this tab in session storage
// (never local storage), and removes it from the address bar (packages/model README, question 4).

import { TOKEN_FRAGMENT_PARAM } from "@sandtable/model";

const PARAM = TOKEN_FRAGMENT_PARAM;

/** The token in a fragment such as "#token=abc". */
export function readTokenFromFragment(hash: string): string | null {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  if (fragment === "") return null;
  const token = new URLSearchParams(fragment).get(PARAM);
  return token === null || token.trim() === "" ? null : token.trim();
}

/** The fragment with the token taken out: "" when nothing else is left. */
export function fragmentWithoutToken(hash: string): string {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(fragment);
  params.delete(PARAM);
  const rest = params.toString();
  return rest === "" ? "" : `#${rest}`;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface TokenStore {
  get(): string | null;
  set(token: string): void;
  clear(): void;
}

/** A token kept in session storage: per tab, gone when the tab closes. Storage that throws is ignored. */
export function sessionTokenStore(storage: StorageLike | null, key = "sandtable.session-token"): TokenStore {
  let memory: string | null = null;
  return {
    get() {
      if (memory !== null) return memory;
      try {
        memory = storage?.getItem(key) ?? null;
      } catch {
        memory = null;
      }
      return memory;
    },
    set(token) {
      memory = token;
      try {
        storage?.setItem(key, token);
      } catch {
        // Private windows and blocked storage: the token lives in memory for this page.
      }
    },
    clear() {
      memory = null;
      try {
        storage?.removeItem(key);
      } catch {
        // Nothing to clear.
      }
    },
  };
}

/** The query string with any token taken out: "" when nothing else is left. */
export function searchWithoutToken(search: string): string {
  const query = search.startsWith("?") ? search.slice(1) : search;
  if (query === "") return "";
  const params = new URLSearchParams(query);
  if (!params.has(PARAM)) return search;
  params.delete(PARAM);
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
}

/** A token held in memory for this page only. Nothing is written to any storage. */
export function memoryTokenStore(token: string): TokenStore {
  const store = sessionTokenStore(null);
  store.set(token);
  return store;
}

/**
 * Takes the token from the fragment if there is one, stores it, and removes it
 * from the address bar. Otherwise returns the stored token, if any.
 *
 * A token in the query string is never used: it has already been sent to a
 * server. It is removed from the address bar too, so it does not stay in the
 * history or in a bookmark.
 */
export function acquireToken(
  location: { hash: string; pathname: string; search: string },
  store: TokenStore,
  replaceUrl: (url: string) => void,
): string | null {
  const fromFragment = readTokenFromFragment(location.hash);
  const search = searchWithoutToken(location.search);
  const hash = fromFragment === null ? location.hash : fragmentWithoutToken(location.hash);
  if (fromFragment !== null || search !== location.search) replaceUrl(`${location.pathname}${search}${hash}`);
  if (fromFragment !== null) {
    store.set(fromFragment);
    return fromFragment;
  }
  return store.get();
}
