// The traffic feature's web module: one nav item, and a screen loaded the first time it is opened.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const traffic: WebModule<ComponentType<ScreenProps>> = {
  name: "traffic",
  nav: { label: "Traffic", path: "/traffic", order: 45, section: "main" },
  screen: () => import("./TrafficScreen.tsx").then((m) => m.TrafficScreen),
};

export default traffic;
