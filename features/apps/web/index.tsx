// What the web app mounts: the apps feature's nav item and its screen, loaded the first time /apps is
// opened, and the guide panel beside every screen when the spec names a guide. The shell loads this
// file eagerly, so it imports types and the routes only.

import type { ComponentType } from "react";
import type { PanelProps, ScreenProps, WebModule } from "@sandtable/model";
import { appRoutes, APPS_TOPICS } from "../shared/routes.ts";

const appsModule: WebModule<ComponentType<ScreenProps>, ComponentType<PanelProps>> = {
  // The same name as APPS_FEATURE in shared/routes.ts, written out to keep this file light.
  name: "apps",
  // Right after Connect: the example's own UIs, connected for you.
  nav: { label: "Apps", path: "/apps", order: 16, section: "main" },
  screen: () => import("./AppsScreen.tsx").then((m) => m.AppsScreen),
  panel: {
    label: "Guide",
    icon: "book",
    // There is a guide when the spec names one. A daemon without this feature answers 404: no guide.
    available: async (api, signal) => {
      try {
        return (await api.call(appRoutes.list, { signal })).guide !== null;
      } catch (error) {
        if ((error as { status?: unknown }).status === 404) return false;
        throw error;
      }
    },
    refreshOn: [APPS_TOPICS.apps],
    load: () => import("./GuidePanel.tsx").then((m) => m.GuidePanel),
  },
};

export default appsModule;
