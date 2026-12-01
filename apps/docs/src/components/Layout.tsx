import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Icon, IconButton, SegmentedControl } from "@sandtable/ui";
import { pageHref } from "../links.ts";
import type { Page, Site } from "../site.ts";
import type { ThemePreference } from "../theme.ts";
import { Mark } from "./Mark.tsx";
import { Toc } from "./Toc.tsx";
import styles from "./Layout.module.css";

interface LayoutProps {
  site: Site;
  page: Page | null;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  onSearch: () => void;
  children: ReactNode;
}

function isApple(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/** The top bar, the sections on the left, the page, and its headings on the right. */
export function Layout({ site, page, theme, onThemeChange, onSearch, children }: LayoutProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const main = useRef<HTMLElement | null>(null);
  const firstLink = useRef<HTMLAnchorElement | null>(null);
  const shortcut = isApple() ? "⌘K" : "Ctrl K";

  // The menu on a narrow screen closes when a page opens, and on Escape.
  useEffect(() => setMenuOpen(false), [page]);
  useEffect(() => {
    if (!menuOpen) return;
    // preventScroll: the menu is still sliding in, and focusing it would scroll the page sideways.
    firstLink.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const tocHeadings = page?.doc.headings.filter((heading) => heading.level === 2 || heading.level === 3) ?? [];

  return (
    <div className={styles.root}>
      <a
        className={styles.skip}
        href={page === null ? "#/" : pageHref(page.id)}
        onClick={(event) => {
          event.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to content
      </a>
      <header className={styles.topbar}>
        <div className={styles.topbarInner}>
          <IconButton
            className={styles.menuButton}
            icon={menuOpen ? "x" : "menu"}
            label={menuOpen ? "Close the menu" : "Open the menu"}
            aria-expanded={menuOpen}
            aria-controls={menuId}
            onClick={() => setMenuOpen(!menuOpen)}
          />
          <a className={styles.brand} href={site.order[0] === undefined ? "#/" : pageHref(site.order[0].id)}>
            <Mark size={26} />
            <span className={styles.brandName}>Sandtable</span>
            <span className={styles.brandTag}>Docs</span>
          </a>
          <button type="button" className={styles.searchButton} onClick={onSearch} aria-label={`Search the docs (${shortcut})`}>
            <Icon name="search" size={16} />
            <span className={styles.searchLabel}>Search the docs</span>
            <kbd className={styles.kbd} aria-hidden="true">
              {shortcut}
            </kbd>
          </button>
          <SegmentedControl<ThemePreference>
            className={styles.theme}
            label="Theme"
            size="sm"
            iconOnly
            value={theme}
            onChange={onThemeChange}
            options={[
              { value: "system", label: "Match the system", icon: "monitor" },
              { value: "light", label: "Light", icon: "sun" },
              { value: "dark", label: "Dark", icon: "moon" },
            ]}
          />
        </div>
      </header>
      <div className={styles.body}>
        <nav id={menuId} className={styles.sidebar} data-open={menuOpen || undefined} aria-label="Documentation">
          {site.sections.map((section, sectionIndex) => (
            <SidebarSection
              key={section.title}
              title={section.title}
              pages={section.pages}
              current={page?.id ?? null}
              firstLink={sectionIndex === 0 ? firstLink : null}
            />
          ))}
        </nav>
        {menuOpen ? <div className={styles.scrim} aria-hidden="true" onClick={() => setMenuOpen(false)} /> : null}
        <main ref={main} id="docs-main" className={styles.main} tabIndex={-1}>
          {children}
        </main>
        <aside className={styles.aside}>{page !== null && tocHeadings.length > 1 ? <Toc page={page} headings={tocHeadings} /> : null}</aside>
      </div>
    </div>
  );
}

interface SidebarSectionProps {
  title: string;
  pages: Page[];
  current: string | null;
  firstLink: RefObject<HTMLAnchorElement | null> | null;
}

function SidebarSection({ title, pages, current, firstLink }: SidebarSectionProps) {
  const headingId = useId();
  return (
    <div className={styles.navSection}>
      <h2 id={headingId} className={styles.navHeading}>
        {title}
      </h2>
      <ul className={styles.navList} aria-labelledby={headingId}>
        {pages.map((item, index) => (
          <li key={item.id}>
            <a ref={index === 0 ? firstLink : null} className={styles.navLink} href={pageHref(item.id)} aria-current={item.id === current ? "page" : undefined}>
              {item.title}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
