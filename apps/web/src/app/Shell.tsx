import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import type { NetworkSnapshot, QueryResult, StreamState, WebContext } from "@sandtable/model";
import { Badge, formatMiB, Icon, IconButton, Meter, SegmentedControl, Skeleton, type GlyphShape, type Tone } from "@sandtable/ui";
import { useQuery } from "../data/useQuery.ts";
import { Link, useLocation } from "../router/Router.tsx";
import { CORE_QUERY_KEYS, loadNetwork } from "./core-sync.ts";
import { Mark } from "./Mark.tsx";
import { navIcon } from "./nav-icons.ts";
import { panelIcon } from "./panels.ts";
import type { ShellModule } from "./screen.ts";
import { SidePanel, useOverlay, usePanels, type PanelState } from "./SidePanel.tsx";
import type { Services } from "./services.ts";
import type { ThemePreference } from "./theme.ts";
import styles from "./Shell.module.css";

interface ShellProps {
  services: Services;
  ctx: WebContext;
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
 * Sidebar, banners, the main area a screen renders into, and a module's side panel. Under 900 pixels
 * the sidebar folds into a top bar with a menu. The side panel lies beside the main area from 1200
 * pixels, and over it below.
 */
export function Shell({ services, ctx, modules, theme, onThemeChange, mock, children }: ShellProps) {
  const hub = services.events.hub;
  const stream = useSyncExternalStore(hub.subscribeState, hub.getState);
  const network = useQuery(services.cache, CORE_QUERY_KEYS.network, (signal) => loadNetwork(services.api, signal));
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const panelId = useId();
  const sidePanelId = useId();
  const panels = usePanels(services, modules);
  const overlay = useOverlay();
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
    <div className={styles.shell} data-panel={panels.visible === null ? undefined : true}>
      <a className={styles.skip} href="#main">
        Skip to content
      </a>
      <aside className={styles.sidebar} aria-label="Sandtable">
        <div className={styles.brandRow}>
          <Link className={styles.brand} to="/">
            <Mark size={24} />
            <span>Sandtable</span>
          </Link>
          {panels.shown.length > 0 ? <PanelToggles panels={panels} controls={sidePanelId} compact /> : null}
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
          </nav>
          {panels.shown.length > 0 ? (
            <div className={styles.panelToggles}>
              <PanelToggles panels={panels} controls={sidePanelId} compact={false} />
            </div>
          ) : null}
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
        <main id="main" className={styles.main} tabIndex={-1}>
          <div className={styles.page}>{children}</div>
        </main>
      </div>
      {panels.visible !== null ? (
        <SidePanel key={panels.visible.name} services={services} ctx={ctx} module={panels.visible} id={sidePanelId} overlay={overlay} onClose={panels.close} />
      ) : null}
    </div>
  );
}

/**
 * A toggle for each panel: in the sidebar on wide screens, and as an icon in the top bar on narrow
 * ones, where the sidebar is a menu.
 */
function PanelToggles({ panels, controls, compact }: { panels: PanelState; controls: string; compact: boolean }) {
  return (
    <>
      {panels.shown.map((m) => {
        const open = panels.open === m.name;
        const label = `${open ? "Close" : "Open"} the ${m.panel.label.toLowerCase()}`;
        return compact ? (
          <IconButton
            key={m.name}
            className={styles.compactToggle}
            icon={panelIcon(m.panel)}
            label={label}
            aria-expanded={open}
            aria-controls={open ? controls : undefined}
            data-open={open || undefined}
            data-panel-toggle={m.name}
            onClick={() => panels.toggle(m.name)}
          />
        ) : (
          <button
            key={m.name}
            type="button"
            className={styles.panelToggle}
            aria-expanded={open}
            aria-controls={open ? controls : undefined}
            title={label}
            data-panel-toggle={m.name}
            onClick={() => panels.toggle(m.name)}
          >
            <Icon name={panelIcon(m.panel)} className={styles.navIcon} />
            <span>{m.panel.label}</span>
            <span className={styles.panelToggleState}>{open ? "Open" : null}</span>
          </button>
        );
      })}
    </>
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
