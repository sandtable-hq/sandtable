// A gallery of the UI kit, mounted only by the dev server. Handy for checking
// components in light and dark without a network.

import type { WebModule } from "../provisional-contracts.ts";

export const kitModule: WebModule = {
  name: "ui-kit",
  nav: { label: "UI kit", path: "/kit", order: 100, section: "development" },
  screen: () => import("./KitScreen.tsx").then((m) => m.KitScreen),
};
