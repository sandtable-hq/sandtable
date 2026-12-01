// What the web app mounts: the apps feature's nav item and its screen, loaded the first time /apps is
// opened. The shell loads this file eagerly, so it imports types only.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const appsModule: WebModule<ComponentType<ScreenProps>> = {
  // The same name as APPS_FEATURE in shared/routes.ts, written out to keep this file light.
  name: "apps",
  // Right after Connect: the example's own UIs, connected for you.
  nav: { label: "Apps", path: "/apps", order: 16, section: "main" },
  screen: () => import("./AppsScreen.tsx").then((m) => m.AppsScreen),
};

export default appsModule;
