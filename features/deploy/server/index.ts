// What the daemon loads: the deploy feature's ServerModule, as the default export.

import { createDeployModule } from "./module.ts";

export { createDeployModule } from "./module.ts";
export type { DeployOptions, DeployPaths } from "./context.ts";
export type { DarStore } from "./dar-store.ts";
export type { DarTypesOptions } from "./dar-types.ts";
export { DeployError } from "./errors.ts";
export type { WatchOptions } from "./watch.ts";
export type { BuildInput, BuildResult, BuildRunner, DpmLocation } from "./watch-runner.ts";

export default createDeployModule();
