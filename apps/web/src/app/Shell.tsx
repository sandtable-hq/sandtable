import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import type { AppFilter, NetworkSnapshot, QueryResult, StreamState } from "@sandtable/model";
import { Badge, Button, formatMiB, Icon, IconButton, Meter, SegmentedControl, Skeleton, type GlyphShape, type Tone } from "@sandtable/ui";
import { setApps, toggledApps, useShellAppFilter } from "./app-filter.ts";
import { useQuery } from "../data/useQuery.ts";
import { Link, useLocation } from "../router/Router.tsx";
import { CORE_QUERY_KEYS, loadNetwork } from "./core-sync.ts";
import { Mark } from "./Mark.tsx";
import { navIcon } from "./nav-icons.ts";
import type { ShellModule } from "./screen.ts";
import type { Services } from "./services.ts";
import type { ThemePreference } from "./theme.ts";
import styles from "./Shell.module.css";

interface ShellProps {
  services: Services;
  modules: readonly ShellModule[];
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  mock: boolean;
  children: ReactNode;
}

const STREAM_BADGE: Record<StreamState, { tone: Tone; glyph: GlyphShape; label: string; title: string }> = {
  open: { tone: "ok", glyph: "dot", label: "Live", title: "Receiving live updates from the daemon." },
  connecting: { tone: "busy", glyph: "spinner", label: "Connecting", title: "Opening the event stream." },
  reconnecting: { tone: "warn", glyph: "spinner", label: "Reconnecting", title: "The event stream dropped. What is shown may be out of date." },
  unauthorized: { tone: "danger", glyph: "cross", label: "Token rejected", title: "The daemon did not accept this tab's session token." },
  closed: { tone: "neutral", glyph: "ring", label: "Offline", title: "No event stream. What is shown may be out of date." },
};

/**
 * Sidebar, banners, and the main area a screen renders into. Under 900 pixels the sidebar folds into
 * a top bar with a menu.
 */
export function Shell({ services, modules, theme, onThemeChange, mock, children }: ShellProps) {
  const hub = services.events.hub;
  const stream = useSyncExternalStore(hub.subscribeState, hub.getState);
  const network = useQuery(services.cache, CORE_QUERY_KEYS.network, (signal) => loadNetwork(services.api, signal));
  const filter = useShellAppFilter(services);
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const panelId = useId();
  const main = modules.filter((m) => m.nav.section === "main");
  const development = modules.filter((m) => m.nav.section === "development");
  const badge = STREAM_BADGE[stream];

  // A narrow screen's menu closes when the person goes somewhere, and on Escape.
  useEffect(() => setMenuOpen(false), [location.pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  return (
    <div className={styles.shell}>
      <a className={styles.skip} href="#main">
        Skip to content
      </a>
      <aside className={styles.sidebar} aria-label="Sandtable">
        <div className={styles.brandRow}>
          <Link className={styles.brand} to="/">
            <Mark size={24} />
            <span>Sandtable</span>
          </Link>
          {menuOpen ? null : (
            <span className={styles.compactStatus}>
              <Badge tone={badge.tone} glyph={badge.glyph} size="sm" title={badge.title}>
                {badge.label}
              </Badge>
            </span>
          )}
          <IconButton
            className={styles.menuButton}
            icon={menuOpen ? "x" : "menu"}
            label={menuOpen ? "Close the menu" : "Open the menu"}
            aria-expanded={menuOpen}
            aria-controls={panelId}
            onClick={() => setMenuOpen(!menuOpen)}
          />
        </div>
        <div id={panelId} className={styles.panel} data-open={menuOpen || undefined}>
          <nav className={styles.nav} aria-label="Main">
            <NavSection heading="Workspace" modules={main} />
            {development.length > 0 ? <NavSection heading="Development" modules={development} /> : null}
            <AppsSection filter={filter} onToggle={(id) => setApps(services, toggledApps(filter, id))} />
          </nav>
          <div className={styles.foot}>
            <NetworkSummary network={network} stream={stream} />
            <div className={styles.themeRow}>
              <span className={styles.footLabel} aria-hidden="true">
                Theme
              </span>
              <SegmentedControl<ThemePreference>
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
          </div>
        </div>
      </aside>
      {menuOpen ? <div className={styles.scrim} aria-hidden="true" onClick={() => setMenuOpen(false)} /> : null}
      <div className={styles.content}>
        {stream === "unauthorized" ? (
          <div className={`${styles.banner} ${styles.bannerDanger}`} role="alert">
            <Icon name="alert" className={styles.bannerIcon} />
            <p>
              The daemon refused this tab. Its session token is not accepted, or this page's origin is not allowed. Open the address the daemon printed when it
              started, which ends in <code>#token=…</code>. In development, start the daemon with <code>--dev-origin</code> set to this page's origin.
            </p>
          </div>
        ) : null}
        {mock ? (
          <div className={styles.banner} role="note">
            <Badge tone="attention" size="sm" glyph="diamond">
              Mock data
            </Badge>
            <p>No daemon is connected. The network shown is made up, and reloading the page starts it over.</p>
          </div>
        ) : null}
        <FilterBar filter={filter} onClear={() => setApps(services, [])} onDrop={(id) => setApps(services, toggledApps(filter, id))} />
        <main id="main" className={styles.main} tabIndex={-1}>
          <div className={styles.page}>{children}</div>
        </main>
      </div>
    </div>
  );
}

function NavSection({ heading, modules }: { heading: string; modules: readonly ShellModule[] }) {
  const headingId = useId();
  return (
    <div className={styles.navSection}>
      <h2 id={headingId} className={styles.navHeading}>
        {heading}
      </h2>
      <ul className={styles.navList} aria-labelledby={headingId}>
        {modules.map((m) => (
          <li key={m.name}>
            <Link className={styles.navLink} to={m.nav.path} matchPrefix>
              <Icon name={navIcon(m)} className={styles.navIcon} />
              <span>{m.nav.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The apps the network is composed of, each a toggle of the app filter (PLAN.md v6, phase A8). The
 * filter is in the address, `?app=`, so every screen applies it and a link keeps it.
 */
function AppsSection({ filter, onToggle }: { filter: AppFilter; onToggle: (id: string) => void }) {
  const headingId = useId();
  if (filter.apps.length === 0) return null;
  return (
    <div className={styles.navSection}>
      <h2 id={headingId} className={styles.navHeading}>
        Apps
      </h2>
      <ul className={styles.navList} aria-labelledby={headingId}>
        {filter.apps.map((app) => {
          const on = filter.selected.includes(app.id);
          return (
            <li key={app.id}>
              <button
                type="button"
                className={styles.appToggle}
                aria-pressed={on}
                title={on ? `Stop showing only ${app.title}` : `Show only ${app.title}${filter.selected.length > 0 ? ", with the apps already chosen" : ""}`}
                onClick={() => onToggle(app.id)}
              >
                <span className={styles.appCheck} aria-hidden="true">
                  {on ? <Icon name="check" size={12} /> : null}
                </span>
                <span className={styles.appTitle}>{app.title}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function listedTitles(titles: readonly string[]): ReactNode {
  return titles.map((title, index) => (
    <span key={title}>
      {index === 0 ? "" : index === titles.length - 1 ? " and " : ", "}
      <strong>{title}</strong>
    </span>
  ));
}

/** Says, over every screen, that the filter is on and what it keeps, with a way to show everything again. */
function FilterBar({ filter, onClear, onDrop }: { filter: AppFilter; onClear: () => void; onDrop: (id: string) => void }) {
  if (filter.selected.length === 0 && filter.unknown.length === 0) return null;
  return (
    <div className={`${styles.banner} ${styles.filterBar}`} role="status" aria-label="App filter">
      <Icon name="filter" className={styles.filterIcon} />
      {filter.selected.length > 0 ? (
        <p>
          Showing only {listedTitles(filter.selected.map(filter.titleOf))}: {filter.selected.length === 1 ? "its" : "their"} validators, parties, users, and
          DARs, and the transactions they are in.
        </p>
      ) : null}
      {filter.unknown.map((id) => (
        <p key={id} className={styles.filterUnknown}>
          This network has no app <code>{id}</code>.{" "}
          <button type="button" className={styles.inlineButton} onClick={() => onDrop(id)}>
            Remove it from the filter
          </button>
        </p>
      ))}
      <Button className={styles.filterClear} variant="ghost" size="sm" icon="x" onClick={onClear}>
        Show everything
      </Button>
    </div>
  );
}

/** The network's name, layout, live state, and memory. A failed read says unknown: it never shows an empty network. */
function NetworkSummary({ network, stream }: { network: QueryResult<NetworkSnapshot>; stream: StreamState }) {
  const badge = STREAM_BADGE[stream];
  const data = network.data;
  return (
    <section className={styles.network} aria-label="Network">
      <div className={styles.networkHead}>
        <span className={styles.footLabel}>Network</span>
        <Badge tone={badge.tone} glyph={badge.glyph} size="sm" title={badge.title}>
          {badge.label}
        </Badge>
      </div>
      {data ? (
        <>
          <p className={styles.networkName} title={data.instanceId ?? undefined}>
            {data.name}
            <span className={styles.networkLayout}>{data.layout} layout</span>
          </p>
          {data.memory ? (
            <div className={styles.memory}>
              <div className={styles.memoryText}>
                <span>Memory</span>
                <span className={styles.memoryValue}>
                  {formatMiB(data.memory.usedMiB)} of {formatMiB(data.memory.dockerMiB)}
                </span>
              </div>
              <Meter
                label="Memory the network uses"
                value={data.memory.usedMiB}
                max={data.memory.dockerMiB}
                valueText={`${formatMiB(data.memory.usedMiB)} of ${formatMiB(data.memory.dockerMiB)}`}
              />
            </div>
          ) : (
            <div className={styles.memoryText}>
              <span>Memory</span>
              <Badge tone="unknown" glyph="question" size="sm" title="Memory use cannot be read right now, for example while a shared process restarts.">
                unknown
              </Badge>
            </div>
          )}
          {network.status === "error" ? <p className={styles.networkStale}>Last known state. The daemon could not be reached.</p> : null}
        </>
      ) : network.status === "error" ? (
        <div className={styles.memoryText}>
          <span>Could not be read</span>
          <Badge tone="unknown" glyph="question" size="sm" title="The daemon could not be reached, so the network's state is unknown.">
            unknown
          </Badge>
        </div>
      ) : (
        <div className={styles.networkLoading} role="status" aria-label="Loading the network">
          <Skeleton width="60%" />
          <Skeleton height={6} />
        </div>
      )}
    </section>
  );
}
