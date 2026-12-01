// What the daemon loads: the apps feature's ServerModule, as the default export.

import { createAppsModule } from "./module.ts";

export { createAppsModule } from "./module.ts";
export { AppsService, type AppsOptions } from "./apps.ts";
export { createGateway, type Gateway, type GatewaySource } from "./gateway.ts";
export { TRUST_FILE } from "./trust.ts";
export { MARKS_FILE } from "./marks.ts";
export { CallLog } from "./calls.ts";
export { GuideService } from "./guide.ts";

export default createAppsModule();
