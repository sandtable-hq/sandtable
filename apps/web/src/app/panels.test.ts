import assert from "node:assert/strict";
import { test } from "node:test";
import type { PanelDef } from "@sandtable/model";
import {
  FALLBACK_PANEL_ICON,
  loadOpenPanel,
  PANEL_OVERLAY_QUERY,
  PANEL_STORAGE_KEY,
  panelIcon,
  panelModules,
  saveOpenPanel,
  shownPanels,
  toggledPanel,
  visiblePanel,
} from "./panels.ts";

function memory(): { items: Map<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

const guide: PanelDef<string> = { label: "Guide", icon: "book", load: async () => "the guide" };

test("the open panel is remembered for the tab, and blocked storage forgets it quietly", () => {
  const storage = memory();
  assert.equal(loadOpenPanel(storage), null);
  saveOpenPanel(storage, "apps");
  assert.equal(storage.items.get(PANEL_STORAGE_KEY), "apps");
  assert.equal(loadOpenPanel(storage), "apps");
  saveOpenPanel(storage, null);
  assert.equal(loadOpenPanel(storage), null);
  assert.equal(storage.items.has(PANEL_STORAGE_KEY), false);

  const blocked = {
    getItem(): string | null {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
    removeItem() {
      throw new Error("blocked");
    },
  };
  assert.equal(loadOpenPanel(blocked), null);
  assert.doesNotThrow(() => saveOpenPanel(blocked, "apps"));
  assert.equal(loadOpenPanel(null), null);
});

test("only modules with a panel have one, in their order", () => {
  const modules = [
    { name: "network", nav: { label: "Network" } },
    { name: "apps", nav: { label: "Apps" }, panel: guide },
  ];
  assert.deepEqual(
    panelModules(modules).map((m) => m.name),
    ["apps"],
  );
});

test("a toggle opens its panel, closes it when open, and replaces another", () => {
  assert.equal(toggledPanel(null, "apps"), "apps");
  assert.equal(toggledPanel("apps", "apps"), null);
  assert.equal(toggledPanel("other", "apps"), "apps");
});

test("a panel keeps its toggle unless it is known to have nothing to show", () => {
  const modules = [{ name: "apps" }, { name: "notes" }, { name: "later" }];
  assert.deepEqual(
    shownPanels(modules, { apps: true, notes: false }).map((m) => m.name),
    ["apps", "later"],
  );
  const shown = shownPanels(modules, { notes: false });
  assert.equal(visiblePanel(shown, "apps")?.name, "apps");
  assert.equal(visiblePanel(shown, "notes"), null, "an open panel with nothing to show is not drawn");
  assert.equal(visiblePanel(shown, null), null);
});

test("a toggle's icon is the kit's, or a neutral one", () => {
  assert.equal(panelIcon({ icon: "book" }), "book");
  assert.equal(panelIcon({ icon: "no-such-icon" }), FALLBACK_PANEL_ICON);
});

test("the panel lies over the main area below the width where it fits beside it", () => {
  assert.equal(PANEL_OVERLAY_QUERY, "(max-width: 1199px)");
});
