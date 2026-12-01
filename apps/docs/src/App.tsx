import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { Article } from "./components/Article.tsx";
import { Layout } from "./components/Layout.tsx";
import { NotFound } from "./components/NotFound.tsx";
import { SearchDialog } from "./components/Search.tsx";
import { pageHref, parseHash } from "./links.ts";
import { buildIndex } from "./search.ts";
import type { Site } from "./site.ts";
import { applyThemePreference, loadThemePreference, saveThemePreference, type ThemePreference } from "./theme.ts";

function subscribeToHash(listener: () => void): () => void {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

function localStorageOrNull(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// Scrolls a heading into view, or the top of the page. Headings keep clear of the sticky top bar
// with scroll-margin-top in the article's CSS.
function scrollTo(anchor: string | null): void {
  const target = anchor === null ? null : document.getElementById(anchor);
  if (target !== null) target.scrollIntoView({ block: "start" });
  else window.scrollTo({ top: 0 });
}

export function App({ site }: { site: Site }) {
  const hash = useSyncExternalStore(
    subscribeToHash,
    () => window.location.hash,
    () => "",
  );
  const route = parseHash(hash);
  const first = site.order[0] ?? null;
  const page = route.page === null ? first : (site.byId.get(route.page) ?? null);
  const index = useMemo(() => buildIndex(site.order), [site]);

  const [theme, setTheme] = useState<ThemePreference>(() => loadThemePreference(localStorageOrNull()));
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    applyThemePreference(document.documentElement, theme);
    saveThemePreference(localStorageOrNull(), theme);
  }, [theme]);

  useEffect(() => {
    document.title = page === null ? "Page not found · Sandtable docs" : `${page.title} · Sandtable docs`;
  }, [page]);

  // On a new page, scroll to its heading or its top, and move focus to its title so a screen reader
  // announces it. Not on the first load, where focus stays where the browser put it.
  const shown = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  useLayoutEffect(() => {
    const id = page?.id ?? null;
    const newPage = shown.current !== id;
    const firstLoad = shown.current === null;
    shown.current = id;
    scrollTo(route.anchor);
    if (newPage && !firstLoad && route.anchor === null) heading.current?.focus({ preventScroll: true });
  }, [page, route.anchor]);

  // A link to the place already in the address bar fires no hashchange, so scroll to it here.
  const onClick = useCallback((event: MouseEvent) => {
    const link = (event.target as Element).closest("a");
    const href = link?.getAttribute("href");
    if (href === undefined || href === null || !href.startsWith("#/")) return;
    if (href === window.location.hash) scrollTo(parseHash(href).anchor);
  }, []);

  // Cmd-K or Ctrl-K opens search anywhere; so does / outside a text field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName));
      const command = (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k";
      const slash = event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (command || slash) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div onClick={onClick}>
      <Layout site={site} page={page} theme={theme} onThemeChange={setTheme} onSearch={() => setSearchOpen(true)}>
        {page === null ? (
          <NotFound requested={route.page ?? ""} home={first === null ? "#/" : pageHref(first.id)} headingRef={heading} />
        ) : (
          <Article site={site} page={page} headingRef={heading} />
        )}
      </Layout>
      <SearchDialog open={searchOpen} index={index} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
