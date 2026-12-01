// A gallery of the UI kit, mounted only by the dev server. Handy for checking
// components in light and dark without a network.

import type { ShellModule } from "../app/screen.ts";

export const kitModule: ShellModule = {
  name: "ui-kit",
  nav: { label: "UI kit", path: "/kit", order: 100, section: "development" },
  screen: () => import("./KitScreen.tsx").then((m) => m.KitScreen),
};
