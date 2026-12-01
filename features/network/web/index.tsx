// The network feature's web module. The shell mounts every features/<name>/web/index that
// default-exports a WebModule, and loads the screen the first time /network opens.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const networkModule: WebModule<ComponentType<ScreenProps>> = {
  name: "network",
  nav: { label: "Network", path: "/network", order: 10, section: "main" },
  screen: () => import("./NetworkScreen.tsx").then((m) => m.NetworkScreen),
};

export default networkModule;
