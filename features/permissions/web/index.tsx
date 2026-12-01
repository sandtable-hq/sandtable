// What the web app mounts: the permissions feature's nav item and its screen, loaded the first time
// /permissions is opened. The shell loads this file eagerly, so it imports types only.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

const permissionsModule: WebModule<ComponentType<ScreenProps>> = {
  // The same name as PERMISSIONS_FEATURE in shared/routes.ts, written out to keep this file light.
  name: "permissions",
  nav: { label: "Permissions", path: "/permissions", order: 50, section: "main" },
  screen: () => import("./PermissionsScreen.tsx").then((m) => m.PermissionsScreen),
};

export default permissionsModule;
