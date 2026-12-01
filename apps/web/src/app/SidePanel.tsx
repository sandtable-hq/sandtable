import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { WebContext } from "@sandtable/model";
import { IconButton, Skeleton, VisuallyHidden } from "@sandtable/ui";
import { useQuery } from "../data/useQuery.ts";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { loadOpenPanel, PANEL_OVERLAY_QUERY, panelModules, saveOpenPanel, shownPanels, toggledPanel, visiblePanel, type PanelModule } from "./panels.ts";
import { ScreenError } from "./ScreenStates.tsx";
import type { Panel, ShellModule } from "./screen.ts";
import type { Services } from "./services.ts";
import styles from "./Shell.module.css";

export type ShellPanelModule = ShellModule & PanelModule<Panel>;

function sessionStorageOrNull(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function subscribeMedia(query: string): (listener: () => void) => () => void {
  return (listener) => {
    const list = window.matchMedia(query);
    list.addEventListener("change", listener);
    return () => list.removeEventListener("change", listener);
  };
}

/** Whether the panel lies over the main area: true below the width where it fits beside it. */
export function useOverlay(): boolean {
  return useSyncExternalStore(
    subscribeMedia(PANEL_OVERLAY_QUERY),
    () => window.matchMedia(PANEL_OVERLAY_QUERY).matches,
    () => false,
  );
}

// Whether each panel has something to show, asked at the start and after each event on its topics.
function useAvailability(services: Services, modules: readonly ShellPanelModule[]): Record<string, boolean | undefined> {
  const [available, setAvailable] = useState<Record<string, boolean | undefined>>({});
  useEffect(() => {
    const controller = new AbortController();
    const unsubscribes: (() => void)[] = [];
    for (const module of modules) {
      const check = module.panel.available;
      if (check === undefined) continue;
      const ask = (): void => {
        check(services.api, controller.signal).then(
          (value) => {
            if (!controller.signal.aborted) setAvailable((previous) => (previous[module.name] === value ? previous : { ...previous, [module.name]: value }));
          },
          () => {
            // A check that fails keeps the toggle: the panel says itself what it cannot read.
            if (!controller.signal.aborted) setAvailable((previous) => ({ ...previous, [module.name]: undefined }));
          },
        );
      };
      ask();
      for (const topic of module.panel.refreshOn ?? []) unsubscribes.push(services.events.hub.subscribe(topic, ask));
    }
    return () => {
      controller.abort();
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [services, modules]);
  return available;
}

export interface PanelState {
  // The modules whose panel has a toggle now.
  shown: ShellPanelModule[];
  // The one drawn now, if any.
  visible: ShellPanelModule | null;
  open: string | null;
  toggle(name: string): void;
  close(): void;
}

/** The panels the modules offer, which one is open, remembered for the tab. */
export function usePanels(services: Services, modules: readonly ShellModule[]): PanelState {
  const [withPanel] = useState(() => panelModules<Panel, ShellModule>(modules));
  const available = useAvailability(services, withPanel);
  const [open, setOpen] = useState<string | null>(() => loadOpenPanel(sessionStorageOrNull()));
  useEffect(() => saveOpenPanel(sessionStorageOrNull(), open), [open]);
  const shown = shownPanels(withPanel, available);
  const toggle = useCallback((name: string) => setOpen((current) => toggledPanel(current, name)), []);
  const close = useCallback(() => setOpen(null), []);
  return { shown, visible: visiblePanel(shown, open), open, toggle, close };
}

interface SidePanelProps {
  services: Services;
  ctx: WebContext;
  module: ShellPanelModule;
  id: string;
  overlay: boolean;
  onClose: () => void;
}

/** The open panel: its title and close button, and the module's panel, loaded the first time. */
export function SidePanel({ services, ctx, module, id, overlay, onClose }: SidePanelProps) {
  const loaded = useQuery<Panel>(services.cache, `shell/panels/${module.name}`, () => module.panel.load());
  const headingId = `${id}-title`;
  const heading = useRef<HTMLHeadingElement>(null);

  // Over the main area, Escape closes it and focus moves into it when it opens.
  useEffect(() => {
    if (!overlay) return;
    heading.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [overlay, onClose]);

  // A panel that lay over the main area gives focus back to its toggle when it closes.
  const overlaid = useRef(overlay);
  useEffect(() => {
    overlaid.current = overlay;
  }, [overlay]);
  useEffect(
    () => () => {
      if (!overlaid.current) return;
      const toggles = document.querySelectorAll<HTMLElement>(`[data-panel-toggle="${module.name}"]`);
      [...toggles].find((toggle) => toggle.offsetParent !== null)?.focus();
    },
    [module.name],
  );

  const Loaded = loaded.data;
  return (
    <aside id={id} className={styles.sidePanel} data-overlay={overlay || undefined} aria-labelledby={headingId}>
      <div className={styles.sidePanelHead}>
        <h2 id={headingId} ref={heading} className={styles.sidePanelTitle} tabIndex={-1}>
          {module.panel.label}
        </h2>
        <IconButton icon="x" size="sm" label={`Close the ${module.panel.label.toLowerCase()}`} onClick={onClose} />
      </div>
      <div className={styles.sidePanelBody}>
        {Loaded ? (
          <ErrorBoundary label={module.panel.label}>
            <Loaded ctx={ctx} overlay={overlay} close={onClose} />
          </ErrorBoundary>
        ) : loaded.status === "error" ? (
          <ScreenError
            title={`${module.panel.label} could not be loaded`}
            message={loaded.error instanceof Error ? loaded.error.message : String(loaded.error)}
            onRetry={loaded.refetch}
          />
        ) : (
          <div className={styles.sidePanelLoading} role="status" aria-busy="true">
            <VisuallyHidden>Loading the {module.panel.label.toLowerCase()}…</VisuallyHidden>
            <Skeleton width="70%" height="1.25rem" />
            <Skeleton />
            <Skeleton width="85%" />
          </div>
        )}
      </div>
    </aside>
  );
}
