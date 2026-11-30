// PROVISIONAL: a stand-in for features/network/web, which the network vertical
// owns (PLAN.md section 19, workstream G). It shows how a feature panel mounts
// through a WebModule, and gives the shell a real screen to render against the
// mock. The shell stops mounting it as soon as a module named "network" exists
// under features/.

import type { WebModule } from "../../provisional-contracts.ts";

export const networkDemoModule: WebModule = {
  name: "network",
  nav: { label: "Network", path: "/network", order: 10, section: "main" },
  screen: () => import("./NetworkScreen.tsx").then((m) => m.NetworkScreen),
};
