// Side panels: what modules offer beside every screen, which one is open, and where it is drawn.
// Pure apart from the storage it is given, so it is tested without a browser.

import type { NavItem, PanelDef } from "@sandtable/model";
import { isIconName, type IconName } from "@sandtable/ui/icons";

/** Remembered for the tab, so a reload keeps the panel open. */
export const PANEL_STORAGE_KEY = "sandtable.panel";

/**
 * Below this width the panel lies over the main area instead of beside it: the sidebar, a screen at
 * a useful width, and the panel do not fit next to each other. Shell.module.css uses the same width.
 */
export const PANEL_BESIDE_MIN_WIDTH = 1200;
export const PANEL_OVERLAY_QUERY = `(max-width: ${PANEL_BESIDE_MIN_WIDTH - 1}px)`;

export const FALLBACK_PANEL_ICON: IconName = "info";

export interface PanelStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The module whose panel was open in this tab, or null. Blocked storage counts as none. */
export function loadOpenPanel(storage: PanelStorage | null): string | null {
  try {
    const value = storage?.getItem(PANEL_STORAGE_KEY);
    return value === undefined || value === null || value === "" ? null : value;
  } catch {
    return null;
  }
}

export function saveOpenPanel(storage: PanelStorage | null, name: string | null): void {
  try {
    if (name === null) storage?.removeItem(PANEL_STORAGE_KEY);
    else storage?.setItem(PANEL_STORAGE_KEY, name);
  } catch {
    // Blocked storage: the choice lasts for this page.
  }
}

/** A module that offers a panel, as the shell needs it. */
export interface PanelModule<Panel> {
  name: string;
  nav: Pick<NavItem, "label">;
  panel: PanelDef<Panel>;
}

/** The modules that offer a panel, in the order the shell arranged them. */
export function panelModules<Panel, M extends { name: string; nav: Pick<NavItem, "label">; panel?: PanelDef<Panel> | undefined }>(
  modules: readonly M[],
): (M & PanelModule<Panel>)[] {
  return modules.filter((m): m is M & PanelModule<Panel> => m.panel !== undefined);
}

/** What a toggle does: open its panel, or close it when it is the one open. One panel is open at a time. */
export function toggledPanel(open: string | null, name: string): string | null {
  return open === name ? null : name;
}

/**
 * Which panels have a toggle: those whose availability is not known to be false. A check that failed,
 * or has not answered yet, keeps the toggle, so the panel can say itself what it cannot read.
 */
export function shownPanels<M extends { name: string }>(modules: readonly M[], available: Readonly<Record<string, boolean | undefined>>): M[] {
  return modules.filter((m) => available[m.name] !== false);
}

/** The panel drawn now: the open one, while it still has a toggle. */
export function visiblePanel<M extends { name: string }>(shown: readonly M[], open: string | null): M | null {
  return open === null ? null : (shown.find((m) => m.name === open) ?? null);
}

/** The icon a panel's toggle shows. */
export function panelIcon(panel: Pick<PanelDef<unknown>, "icon">): IconName {
  return isIconName(panel.icon) ? panel.icon : FALLBACK_PANEL_ICON;
}
