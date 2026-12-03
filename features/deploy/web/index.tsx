// What the web app mounts: the deploy feature's nav item and its screen, loaded the first time
// /deploy is opened. The shell loads this file eagerly, so it imports types only: everything else,
// zod and the model included, arrives with the screen.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const deployModule: WebModule<ComponentType<ScreenProps>> = {
  // The same name as DEPLOY_FEATURE in shared/routes.ts, written out to keep this file light.
  name: "deploy",
  // Below Permissions (50), above Connect (52).
  nav: { label: "Deploy", path: "/deploy", order: 51, section: "main" },
  screen: () => import("./DeployScreen.tsx").then((m) => m.DeployScreen),
};

export default deployModule;
