// The topology feature's web module: one nav item, and a screen loaded the first time it is opened.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const topology: WebModule<ComponentType<ScreenProps>> = {
  name: "topology",
  nav: { label: "Topology", path: "/topology", order: 40, section: "main" },
  screen: () => import("./TopologyScreen.tsx").then((m) => m.TopologyScreen),
};

export default topology;
