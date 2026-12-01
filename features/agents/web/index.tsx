// What the web app mounts: the agents feature's nav item and its screen, loaded the first time
// /agents is opened. The shell loads this file eagerly, so it imports types only.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const agentsModule: WebModule<ComponentType<ScreenProps>> = {
  // The same name as AGENTS_FEATURE in shared/routes.ts, written out to keep this file light.
  name: "agents",
  nav: { label: "Agents", path: "/agents", order: 60, section: "main" },
  screen: () => import("./AgentsScreen.tsx").then((m) => m.AgentsScreen),
};

export default agentsModule;
