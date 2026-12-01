// What the daemon loads: the permissions feature's ServerModule, as the default export.

import { createPermissionsModule } from "./module.ts";

export { createPermissionsModule } from "./module.ts";
export { PermissionsError } from "./errors.ts";

export default createPermissionsModule();
