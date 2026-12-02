// What the web app mounts: the wallet feature's nav item and its screen, loaded the first time
// /wallet is opened. The shell loads this file eagerly, so it imports types only.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const walletModule: WebModule<ComponentType<ScreenProps>> = {
  // The same name as WALLET_FEATURE in shared/routes.ts, written out to keep this file light.
  name: "wallet",
  // Right after Apps: a wallet for the dApps you test.
  nav: { label: "Wallet", path: "/wallet", order: 17, section: "main" },
  screen: () => import("./WalletScreen.tsx").then((m) => m.WalletScreen),
};

export default walletModule;
