// The workflows feature's web module: one nav item, under Ledger, and a screen loaded the first time
// it is opened.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const workflows: WebModule<ComponentType<ScreenProps>> = {
  name: "workflows",
  nav: { label: "Workflows", path: "/workflows", order: 20, section: "main" },
  screen: () => import("./WorkflowsScreen.tsx").then((m) => m.WorkflowsScreen),
};

export default workflows;
