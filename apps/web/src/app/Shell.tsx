import { useSyncExternalStore, type ReactNode } from "react";
import { Badge, SegmentedControl } from "@canton-workbench/ui";
import { useQuery } from "../data/useQuery.ts";
import { Link } from "../router/Router.tsx";
import { CORE_QUERY_KEYS, coreRoutes, type StreamState, type WebModule } from "../provisional-contracts.ts";
import type { Services } from "./services.ts";
import type { ThemePreference } from "./theme.ts";
import styles from "./Shell.module.css";

interface ShellProps {
  services: Services;
  modules: readonly WebModule[];
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  mock: boolean;
  children: ReactNode;
}

const STREAM_BADGE: Record<StreamState, { tone: "ok" | "busy" | "warn" | "danger" | "neutral"; label: string; title: string }> = {
  open: { tone: "ok", label: "live", title: "Receiving live updates from the daemon." },
  connecting: { tone: "busy", label: "connecting", title: "Opening the event stream." },
  reconnecting: { tone: "warn", label: "reconnecting", title: "The event stream dropped. What is shown may be out of date." },
  unauthorized: { tone: "danger", label: "token rejected", title: "The daemon did not accept this tab's session token." },
  closed: { tone: "neutral", label: "offline", title: "No event stream." },
};

/** Top bar, navigation, and the main area a screen renders into. */
export function Shell({ services, modules, theme, onThemeChange, mock, children }: ShellProps) {
  const hub = services.events.hub;
  const stream = useSyncExternalStore(hub.subscribeState, hub.getState);
  const network = useQuery(services.cache, CORE_QUERY_KEYS.network, (signal) => services.api.call(coreRoutes.network, { signal }));
  const badge = STREAM_BADGE[stream];
  const main = modules.filter((m) => m.nav.section === "main");
  const development = modules.filter((m) => m.nav.section === "development");

  return (
    <div className={styles.shell}>
      <a className={styles.skip} href="#main">
        Skip to content
      </a>
      <header className={styles.top}>
        <Link className={styles.brand} to="/">
          <svg className={styles.mark} viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="4" fill="currentColor" />
            <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
          </svg>
          Canton Workbench
        </Link>
        {network.data ? (
          <div className={styles.network}>
            <span>
              Network <strong>{network.data.name}</strong>
            </span>
            <Badge tone="neutral" size="sm" title="The layout decides which processes run the nodes.">
              {network.data.layout} layout
            </Badge>
          </div>
        ) : null}
        <div className={styles.spacer} />
        <div className={styles.tools}>
          <Badge
            tone={badge.tone}
            title={badge.title}
            glyph={stream === "open" ? "dot" : stream === "connecting" || stream === "reconnecting" ? "spinner" : "ring"}
          >
            {badge.label}
          </Badge>
          <SegmentedControl<ThemePreference>
            label="Theme"
            value={theme}
            onChange={onThemeChange}
            options={[
              { value: "system", label: "Auto" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </div>
      </header>
      {mock ? (
        <div className={styles.banner} role="note">
          Mock data. No daemon is connected: the network below is made up, and reloading the page starts it over.
        </div>
      ) : null}
      <nav className={styles.nav} aria-label="Main">
        <div className={styles.navWrap}>
          <NavSection heading="Workbench" modules={main} />
          {development.length > 0 ? <NavSection heading="Development" modules={development} /> : null}
        </div>
      </nav>
      <main id="main" className={styles.main} tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}

function NavSection({ heading, modules }: { heading: string; modules: readonly WebModule[] }) {
  return (
    <div className={styles.navSection}>
      <h2 className={styles.navHeading}>{heading}</h2>
      <ul className={styles.navList}>
        {modules.map((m) => (
          <li key={m.name}>
            <Link className={styles.navLink} to={m.nav.path} matchPrefix>
              {m.nav.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
