// The ledger feature's web module: a nav item and a screen loaded the first time /ledger opens.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const ledger: WebModule<ComponentType<ScreenProps>> = {
  name: "ledger",
  nav: { label: "Ledger", path: "/ledger", order: 30, section: "main" },
  screen: () => import("./LedgerScreen.tsx").then((m) => m.LedgerScreen),
};

export default ledger;
