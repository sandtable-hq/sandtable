// The session token. The daemon prints or opens a URL that carries it in the
// fragment, never in the query string (PLAN.md section 12), so it is not sent
// to any server and does not appear in logs. The shell reads it once, keeps it
// for this tab in session storage, and removes it from the address bar.

const PARAM = "token";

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
export function sessionTokenStore(storage: StorageLike | null, key = "workbench.session-token"): TokenStore {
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

/**
 * Takes the token from the fragment if there is one, stores it, and removes it
 * from the address bar. Otherwise returns the stored token, if any.
 */
export function acquireToken(
  location: { hash: string; pathname: string; search: string },
  store: TokenStore,
  replaceUrl: (url: string) => void,
): string | null {
  const fromFragment = readTokenFromFragment(location.hash);
  if (fromFragment !== null) {
    store.set(fromFragment);
    replaceUrl(`${location.pathname}${location.search}${fragmentWithoutToken(location.hash)}`);
    return fromFragment;
  }
  return store.get();
}
