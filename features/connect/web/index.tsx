// What the web app mounts: the connect feature's nav item and its screen, loaded the first time
// /connect is opened. The shell loads this file eagerly, so it imports types only.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const connectModule: WebModule<ComponentType<ScreenProps>> = {
  name: "connect",
  // Right after Network: what an application needs to reach the nodes that screen shows.
  nav: { label: "Connect", path: "/connect", order: 52, section: "main" },
  screen: () => import("./ConnectScreen.tsx").then((m) => m.ConnectScreen),
};

export default connectModule;
